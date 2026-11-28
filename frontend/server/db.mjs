import pg from 'pg';
const {Pool}=pg;
export function createStore(connectionString){
  if(!connectionString)throw Error('DATABASE_URL missing; configure .env.local and migrate database first');
  const pool=new Pool({connectionString,max:5,connectionTimeoutMillis:5000,statement_timeout:5000});
  pool.on('error',()=>console.error('Database pool connection lost'));
  async function tx(fn){
    const c=await pool.connect();
    try{await c.query('BEGIN');const value=await fn(c);await c.query('COMMIT');return value}
    catch(e){await c.query('ROLLBACK').catch(()=>{});throw e}finally{c.release()}
  }
  return {
    async register(u){
      return tx(async c=>{
        const r=await c.query('INSERT INTO ni_users(id,email,salt,digest) VALUES($1,$2,$3,$4) ON CONFLICT(email) DO NOTHING RETURNING id',[u.id,u.email,u.salt,u.digest]);
        if(!r.rowCount)return false;
        await c.query('INSERT INTO ni_paper_accounts(user_id) VALUES($1)',[u.id]);return true;
      });
    },
    async find(email){return (await pool.query('SELECT id,email,salt,digest FROM ni_users WHERE email=$1',[email])).rows[0]??null},
    async current(key,now){if(!key)return null;return (await pool.query('SELECT u.id,u.email FROM ni_sessions s JOIN ni_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>$2',[key,new Date(now)])).rows[0]??null},
    async start(user,key,old,expires){
      await tx(async c=>{
        await c.query('SELECT id FROM ni_users WHERE id=$1 FOR UPDATE',[user.id]);
        if(old)await c.query('DELETE FROM ni_sessions WHERE token_hash=$1',[old]);
        await c.query('INSERT INTO ni_sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3) ON CONFLICT(user_id) DO UPDATE SET token_hash=EXCLUDED.token_hash,expires_at=EXCLUDED.expires_at',[key,user.id,new Date(expires)]);
      });
    },
    async revoke(key){if(key)await pool.query('DELETE FROM ni_sessions WHERE token_hash=$1',[key])},
    async paper(userId){
      const p=(await pool.query('SELECT starting_paise,equity_paise FROM ni_paper_accounts WHERE user_id=$1',[userId])).rows[0];
      if(!p)return null;
      const capital=Number(p.starting_paise),equity=Number(p.equity_paise);
      if(!Number.isSafeInteger(capital)||!Number.isSafeInteger(equity))throw Error('Invalid account amounts');
      return {capital:capital/100,equity:equity/100,position:false,completed:0,lastTime:null};
    },
    close:()=>pool.end()
  };
}
