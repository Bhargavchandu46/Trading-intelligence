import {randomBytes} from 'node:crypto';
import {writeFileSync} from 'node:fs';
const password=randomBytes(24).toString('hex');
const file=new URL('../.env.local',import.meta.url);
try{
  writeFileSync(file,'POSTGRES_PASSWORD='+password+'\nDATABASE_URL=postgresql://nifty_local:'+password+'@127.0.0.1:55432/nifty_intelligence\n',{flag:'wx',mode:0o600});
  console.log('Created ignored .env.local. Keep it private and retain it for future database access.');
}catch(e){if(e.code==='EEXIST')console.log('.env.local already exists; unchanged.');else throw e}
