const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const assert = require('node:assert/strict');
const DIR = path.join(__dirname, 'reports');
const FILE = path.join(DIR, 'nifty-history-archive.json');
const CODE = 'NIDX_40000001';
const OFFSET = 330 * 60000;
const DAY = 86400000;
// Scheduled weekday holidays in NSE circular CMTR/71775 (12 Dec 2025).
// Special sessions and subsequent exchange amendments are not modeled.
const HOLIDAYS = new Set([
    '2026-01-26', '2026-03-03', '2026-03-26', '2026-03-31',
    '2026-04-03', '2026-04-14', '2026-05-01', '2026-05-28',
    '2026-06-26', '2026-09-14', '2026-10-02', '2026-10-20',
    '2026-11-10', '2026-11-24', '2026-12-25'
]);
const iso = ms => new Date(ms).toISOString().slice(0,10);
function bounds(date) {
    return [Date.parse(`${date}T09:15:00+05:30`), Date.parse(`${date}T15:30:00+05:30`)];
}
function datesFor(days, now=Date.now()) {
    const today = Date.parse(iso(now+OFFSET)+'T00:00:00Z');
    return Array.from({length:days},(_,i)=>today-(days-i)*DAY)
        .filter(ms=>![0,6].includes(new Date(ms).getUTCDay())).map(iso);
}
function valid(date, candles) {
    const [start] = bounds(date);
    return Array.isArray(candles) && candles.length===75 && candles.every((c,i)=>
        c.timestamp===start/1000+i*300 && [c.open,c.high,c.low,c.close,c.volume].every(Number.isFinite) &&
        c.low>0 && c.low<=Math.min(c.open,c.close) && c.high>=Math.max(c.open,c.close) && c.volume>=0);
}
function save(archive) {
    archive.updatedAt = new Date().toISOString();
    const tmp = FILE+'.tmp';
    fs.writeFileSync(tmp,JSON.stringify(archive,null,2));
    fs.renameSync(tmp,FILE);
}
async function requestDay(date, token) {
    const [start,end] = bounds(date);
    const url = new URL('https://api.indstocks.com/market/historical/5minute');
    url.search = new URLSearchParams({'scrip-codes':CODE,start_time:String(start),end_time:String(end)}).toString();
    for(let attempt=0;attempt<=3;attempt++) {
        await delay(2000);
        const res = await fetch(url,{headers:{Authorization:token,Accept:'application/json'},signal:AbortSignal.timeout(20000)});
        if(res.status===429 && attempt<3) {
            const header=res.headers.get('retry-after');
            const n=header===null?NaN:Number(header);
            const advised=Number.isFinite(n)?n*1000:Date.parse(header)-Date.now();
            const wait=Math.max(5000*2**attempt,Number.isFinite(advised)?advised:0);
            await res.body?.cancel();
            if(wait>60000) throw new Error('Rate limit cooldown exceeds 60 seconds');
            console.log(`HTTP 429: retry in ${wait/1000}s`);
            await delay(wait); continue;
        }
        if(!res.ok) {await res.body?.cancel(); throw new Error(`HTTP ${res.status} for ${date}`);}
        const body=await res.json();
        if(body.success!==true) throw new Error(`API unsuccessful: ${date}`);
        const error=body.errors?.[CODE];
        if(error && error.error_code!=='DATA_NOT_AVAILABLE') throw new Error(`Instrument error: ${date}`);
        const raw=body.data?.[CODE]?.candles;
        if(error && raw?.length) throw new Error(`Conflicting data and instrument error: ${date}`);
        if(error?.error_code==='DATA_NOT_AVAILABLE') return [];
        if(!Array.isArray(raw)) {
            const keys = Object.keys(body.data ?? {}).join(', ') || '(none)';
            throw new Error(`Missing candle array: ${date}; data keys: ${keys}. Check provider availability; not treated as a holiday.`);
        }
        return raw.filter(c=>c.ts*1000>=start&&c.ts*1000<end).sort((a,b)=>a.ts-b.ts).map(c=>({
            timestamp:c.ts,time:new Date(c.ts*1000).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',hour12:false}),
            open:c.o,high:c.h,low:c.l,close:c.c,volume:c.v
        }));
    }
}
async function main() {
    const days=Number(process.argv[2]||90);
    if(!Number.isInteger(days)||days<7||days>365) throw new Error('Specify 7 to 365 calendar days');
    const token=process.env.INDSTOCKS_TOKEN;
    if(!token) throw new Error('INDSTOCKS_TOKEN missing');
    fs.mkdirSync(DIR,{recursive:true});
    const archive=fs.existsSync(FILE)?JSON.parse(fs.readFileSync(FILE,'utf8')):{instrument:'NIFTY 50',scripCode:CODE,interval:'5minute',sessions:{}};
    assert(archive.instrument==='NIFTY 50'&&archive.scripCode===CODE&&archive.interval==='5minute'&&archive.sessions&&typeof archive.sessions==='object'&&!Array.isArray(archive.sessions),'Invalid archive format');
    const weekdays=datesFor(days);
    const dates=weekdays.filter(d=>!HOLIDAYS.has(d));
    const holidays=weekdays.filter(d=>HOLIDAYS.has(d));
    if (weekdays.some(d=>!d.startsWith('2026-'))) {
        console.warn('Calendar only contains scheduled 2026 holidays; verify other years separately.');
    }
    archive.lastRequest={days,dates,holidays,startedAt:new Date().toISOString(),status:'IN_PROGRESS',unavailable:[]};
    for(const date of holidays) console.log(`EXCHANGE HOLIDAY: ${date} (skipped)`);
    // Seed with complete, validated sessions from the existing rolling report.
    const rolling=path.join(DIR,'nifty-historical-multisession.json');
    if(fs.existsSync(rolling)) {
        const report=JSON.parse(fs.readFileSync(rolling,'utf8'));
        if(report.instrument==='NIFTY 50') for(const date of report.sessions||[]) {
            if(!dates.includes(date)||valid(date,archive.sessions[date])) continue;
            if(date===report.tradingDate&&report.sessionComplete===false) continue;
            const [start,end]=bounds(date);
            const candles=(report.candles?.['5minute']||[]).filter(c=>c.timestamp*1000>=start&&c.timestamp*1000<end).sort((a,b)=>a.timestamp-b.timestamp);
            if(valid(date,candles)) archive.sessions[date]=candles;
        }
    }
    save(archive);
    for(const date of dates) {
        if(valid(date,archive.sessions[date])) {console.log(`CACHE HIT: ${date}`);continue;}
        let candles;
        try {
            candles=await requestDay(date,token);
        } catch(error) {
            archive.lastRequest.status='FAILED';
            archive.lastRequest.failedDate=date;
            archive.lastRequest.failedAt=new Date().toISOString();
            save(archive);
            throw error;
        }
        if(!valid(date,candles)) {
            const reason=candles.length?'INCOMPLETE_OR_INVALID':'NO_DATA';
            archive.lastRequest.unavailable.push({date,reason,candleCount:candles.length});
            console.warn(`${date}: ${reason} (${candles.length} candles)`);
        } else {
            archive.sessions[date]=candles;
            console.log(`${date}: saved 75 candles`);
        }
        save(archive);
    }
    archive.lastRequest.status='FINISHED';
    archive.lastRequest.finishedAt=new Date().toISOString();
    save(archive);
    const available=dates.filter(d=>valid(d,archive.sessions[d]));
    console.table([{requestedWeekdays:weekdays.length,knownHolidays:holidays.length,expectedRegularSessions:dates.length,completeSessions:available.length,candles:75*available.length,unavailableDates:dates.length-available.length,firstSession:available[0],lastSession:available.at(-1)}]);
    console.log('Archive saved:',FILE);
    if(!available.length) process.exitCode=1;
}
if(require.main===module) main().catch(e=>{console.error('Archive stopped:',String(e.message).replaceAll(process.env.INDSTOCKS_TOKEN||'\0','[REDACTED]'));process.exitCode=1;});
module.exports={datesFor,valid,HOLIDAYS};
