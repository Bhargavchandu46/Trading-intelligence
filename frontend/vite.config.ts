import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { createAuth } from './server/auth.mjs';
import { createStore } from './server/db.mjs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

// Development-only, fixed report allowlist. Never expose this server publicly.
const reports = fileURLToPath(new URL('../reports/', import.meta.url));
const names = {
  history: 'nifty-historical-multisession.json',
  technical: 'nifty-technical.json',
  options: 'nifty-options-backtest.json',
  risk: 'nifty-risk-replay.json',
  filters: 'nifty-strategy-filters.json',
  // Private paper state must not be served to newly registered users.
};
export default defineConfig({
  plugins: [react(), {
    name: 'local-report-api',
    configureServer(server) {
      const store=createStore(process.env.DATABASE_URL);
      server.httpServer?.once('close',()=>{void store.close()});
      server.middlewares.use(createAuth({store}).middleware);
      server.middlewares.use('/api/overview', async (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        if (req.method !== 'GET') { res.statusCode = 405; res.end('{}'); return; }
        const warnings: string[] = [];
        const read = (key: keyof typeof names) => {
          try {
            const x = JSON.parse(readFileSync(resolve(reports, names[key]), 'utf8').replace(/^\uFEFF/, ''));
            if (!x || typeof x !== 'object' || Array.isArray(x)) throw Error();
            return x;
          } catch { warnings.push(names[key] + ': unavailable or invalid'); return null; }
        };
        const h = read('history'), t = read('technical'), o = read('options'), r = read('risk'), f = read('filters');
        const aligned = !!(h && t && h.tradingDate === t.tradingDate && h.sessionEndExclusive === t.sessionEndExclusive);
        if (!aligned) warnings.push('Historical and technical reports are missing or not aligned.');
        const start = Date.parse((t?.tradingDate ?? '') + 'T09:15:00+05:30') / 1000;
        const end = Date.parse(t?.sessionEndExclusive ?? '') / 1000;
        const candles = aligned && Array.isArray(h?.candles?.['5minute']) ? h.candles['5minute'].filter((c: any) => c.timestamp >= start && c.timestamp < end && [c.timestamp,c.open,c.high,c.low,c.close].every(Number.isFinite) && c.low <= Math.min(c.open,c.close) && c.high >= Math.max(c.open,c.close)).sort((a:any,b:any)=>a.timestamp-b.timestamp).map((c:any)=>({timestamp:c.timestamp,open:c.open,high:c.high,low:c.low,close:c.close})) : [];
        const m = (x:any) => x ? {trades:x.trades,netINR:x.netINR,winRate:x.winRate,profitFactor:x.profitFactor,maxClosedTradeDrawdownINR:x.maxClosedTradeDrawdownINR} : null;
        let paper=null;
        try{paper=await store.paper((req as typeof req & {niUser:{id:string}}).niUser.id)}catch{warnings.push('Personal account unavailable');}
        res.end(JSON.stringify({mode:'LOCAL_ONLY',warnings,market:{date:t?.tradingDate,through:t?.sessionEndExclusive,close:t?.analysis?.['5minute']?.close,trend:t?.overallTrend,rsi:t?.analysis?.['5minute']?.rsi14,ema9:t?.analysis?.['5minute']?.ema9,ema21:t?.analysis?.['5minute']?.ema21,candles},options:m(o?.metrics),risk:m(r?.filtered),filters:Array.isArray(f?.results)?f.results.map((x:any)=>({name:x.name,status:x.status,metrics:m(x.metrics)})):[],paper}));
      });
    }
  }],
  server:{host:'127.0.0.1',port:5173,strictPort:true,fs:{strict:true,allow:[fileURLToPath(new URL('.',import.meta.url))],deny:['.env','.env.*','*.{crt,pem,key}','**/.git/**','**/reports/**','**/private-data/**','**/server/**']}}
});
