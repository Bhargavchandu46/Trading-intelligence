import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createAuth} from './auth.mjs';

test('registration, protected routes, login, logout and expiry', async()=>{
 let clock=Date.now();
 const auth=createAuth({now:()=>clock});
 const server=http.createServer((req,res)=>auth.middleware(req,res,()=>{res.writeHead(200,{'Content-Type':'application/json'});res.end('{"paper":null}');}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+server.address().port;
 // Recreate with matching origin for requests to the ephemeral port.
 const scoped=createAuth({origin:base,now:()=>clock});
 server.removeAllListeners('request');
 server.on('request',(req,res)=>scoped.middleware(req,res,()=>{res.writeHead(200,{'Content-Type':'application/json'});res.end('{"paper":null}');}));
 const call=(path,{data,cookie,origin=base,method=data?'POST':'GET'}={})=>fetch(base+path,{method,headers:{...(data?{'Content-Type':'application/json'}:{}),...(cookie?{Cookie:cookie}:{}),Origin:origin},body:data?JSON.stringify(data):undefined});
 const credentials={email:'qa@example.test',password:'unique-test-password-123'};
 try{
  assert.equal((await call('/api/overview')).status,401);
  assert.equal((await call('/api/auth/register',{data:credentials,origin:'https://invalid.example'})).status,403);
  assert.equal((await call('/api/auth/register',{data:{...credentials,password:'short'}})).status,400);
  const reg=await call('/api/auth/register',{data:credentials});
  assert.equal(reg.status,200);
  const header=reg.headers.get('set-cookie');
  assert.match(header,/HttpOnly/);assert.match(header,/SameSite=Strict/);
  const cookie=header.split(';')[0];
  const payload=await reg.json();assert.deepEqual(Object.keys(payload.user).sort(),['email','id']);
  assert.equal((await call('/api/overview',{cookie})).status,200);
  assert.equal((await call('/api/auth/register',{data:credentials})).status,409);
  assert.equal((await call('/api/auth/login',{data:{...credentials,password:'wrong-password-123'}})).status,401);
  assert.equal((await call('/api/auth/logout',{cookie,method:'POST'})).status,200);
  assert.equal((await call('/api/overview',{cookie})).status,401);
  const login=await call('/api/auth/login',{data:credentials});assert.equal(login.status,200);
  const next=login.headers.get('set-cookie').split(';')[0];
  clock+=8*60*60*1000+1;
  assert.equal((await call('/api/auth/me',{cookie:next})).status,401);
 }finally{await new Promise(resolve=>server.close(resolve))}
});
