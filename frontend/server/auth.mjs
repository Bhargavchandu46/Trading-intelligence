import { randomBytes, randomUUID, createHash, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
const derive = promisify(scrypt);
const COOKIE = 'ni_session';
const TTL = 8 * 60 * 60 * 1000;
const ORIGIN = 'http://127.0.0.1:5173';
const hash = value => createHash('sha256').update(value).digest('hex');
const random = () => randomBytes(32).toString('hex');
const keyFor = req => {
  const value = (req.headers.cookie || '').split(';').map(x=>x.trim()).find(x=>x.startsWith(COOKIE+'='))?.slice(COOKIE.length+1);
  return /^[a-f0-9]{64}$/.test(value || '') ? hash(value) : null;
};
const publicUser = u => ({id:u.id,email:u.email});
function json(res,status,value,headers={}){
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers});
  res.end(JSON.stringify(value));
}
function cookie(token, age){
  // Loopback HTTP only. Production must use HTTPS and Secure cookies.
  return COOKIE+'='+token+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+age;
}
async function body(req){
  if ((req.headers['content-type']||'').split(';')[0].trim() !== 'application/json') throw Error('BAD_BODY');
  const chunks=[];let size=0;
  for await(const c of req){size+=c.length;if(size>4096)throw Error('BAD_BODY');chunks.push(c);}
  const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(!data || typeof data!=='object'||Array.isArray(data))throw Error('BAD_BODY');
  return data;
}
export function createAuth({origin=ORIGIN,now=Date.now,store=null}={}){
  // Memory fallback is for isolated unit tests only; Vite supplies a database store.
  const users=new Map(), sessions=new Map(), attempts=new Map();
  const dummySalt=random();
  let dummy;
  let inFlight=0;
  function cleanup(){
    const t=now();
    for(const [k,s] of sessions)if(s.expires<=t)sessions.delete(k);
    for(const [k,a] of attempts)if(a.until<=t)attempts.delete(k);
  }
  async function current(req){
    if(store)return store.current(keyFor(req),now());
    const k=keyFor(req),s=k?sessions.get(k):null;
    if(!s||s.expires<=now())return null;
    return users.get(s.email)||null;
  }
  function limited(key,max){
    const t=now(), a=attempts.get(key)||{count:0,until:t+15*60*1000};
    a.count++;attempts.set(key,a);return a.count>max;
  }
  async function start(req,res,u){
    if(store){const token=random();await store.start(u,hash(token),keyFor(req),now()+TTL);return json(res,200,{user:publicUser(u)},{'Set-Cookie':cookie(token,TTL/1000)});}
    const old=keyFor(req);if(old)sessions.delete(old);
    // Only one active session per account in this preview.
    for(const [k,s] of sessions)if(s.email===u.email)sessions.delete(k);
    const token=random();sessions.set(hash(token),{email:u.email,expires:now()+TTL});
    return json(res,200,{user:publicUser(u)},{'Set-Cookie':cookie(token,TTL/1000)});
  }
  async function handle(req,res,next){
    let path;try{path=new URL(req.url,origin).pathname}catch{return json(res,400,{error:'Invalid URL'})}
    if(!path.startsWith('/api/'))return next();
    if(req.headers.host!==new URL(origin).host)return json(res,403,{error:'Invalid host'});
    cleanup();
    if(path==='/api/overview'){
      if(req.method!=='GET')return json(res,405,{error:'Method not allowed'});
      const u=await current(req);
      if(!u)return json(res,401,{error:'Sign in required'});
      req.niUser=u;
      return next();
    }
    if(path==='/api/auth/me'){
      if(req.method!=='GET')return json(res,405,{error:'Method not allowed'});
      const u=await current(req);return json(res,u?200:401,u?{user:publicUser(u)}:{error:'Sign in required'});
    }
    if(!['/api/auth/register','/api/auth/login','/api/auth/logout'].includes(path))return json(res,404,{error:'Not found'});
    if(req.method!=='POST')return json(res,405,{error:'Method not allowed'});
    if(req.headers.origin!==origin)return json(res,403,{error:'Origin rejected'});
    if(path==='/api/auth/logout'){
      const k=keyFor(req);if(store)await store.revoke(k);else if(k)sessions.delete(k);
      return json(res,200,{ok:true},{'Set-Cookie':cookie('',0)});
    }
    if(limited('global',60)||inFlight>=2)return json(res,429,{error:'Too many attempts; try later'});
    inFlight++;
    try{
      let d;try{d=await body(req)}catch{return json(res,400,{error:'Invalid JSON request'})}
      const email=typeof d.email==='string'?d.email.trim().toLowerCase():'';
      const password=d.password;
      if(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||typeof password!=='string'||password.length<12||password.length>128)return json(res,400,{error:'Enter a valid email and a password of 12–128 characters'});
      if(limited('email:'+email,8))return json(res,429,{error:'Too many attempts; try later'});
      if(path==='/api/auth/register'){
        if(!store&&(users.has(email)||users.size>=100))return json(res,409,{error:'Registration unavailable'});
        const salt=random(), digest=await derive(password,salt,64);
        if(!store&&(users.has(email)||users.size>=100))return json(res,409,{error:'Registration unavailable'});
        const u={id:randomUUID(),email,salt,digest};
        if(store){if(!await store.register(u))return json(res,409,{error:'Registration unavailable'});}else users.set(email,u);return await start(req,res,u);
      }
      const u=store?await store.find(email):users.get(email);
      if(!dummy)dummy=await derive('not-a-real-user-password',dummySalt,64);
      const digest=await derive(password,u?.salt??dummySalt,64);
      if(!timingSafeEqual(digest,u?.digest??dummy)||!u)return json(res,401,{error:'Invalid email or password'});
      return await start(req,res,u);
    }catch{return json(res,500,{error:'Authentication unavailable'})}
    finally{inFlight--}
  }
  return {middleware(req,res,next){void handle(req,res,next).catch(()=>{if(!res.headersSent)json(res,500,{error:'Request failed'});else res.destroy()})}};
}
