import pg from 'pg';
import {readFileSync} from 'node:fs';
if(!process.env.DATABASE_URL)throw Error('DATABASE_URL missing');
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:5000});
try{await pool.query(readFileSync(new URL('./schema.sql',import.meta.url),'utf8'));console.log('PASS: C4 database schema ready.')}
finally{await pool.end()}
