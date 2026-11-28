const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { run: runAlerts } = require('./nifty-alerts');
const ROOT = __dirname;
const OFFSET = 330 * 60000;
const FIRST = 9*60+31, LAST = 15*60+31, STOP = 15*60+41;
const validDate = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0,10)===v;
function calendar() {
    const c=JSON.parse(fs.readFileSync(path.join(ROOT,'nifty-calendar.json'),'utf8'));
    if (!validDate(c.validFrom)||!validDate(c.validThrough)||c.validFrom>c.validThrough||!Array.isArray(c.holidays)||!c.holidays.every(validDate)) throw Error('Invalid nifty-calendar.json');
    return {...c,holidays:[...c.holidays,...(process.env.NIFTY_HOLIDAYS||'').split(',').map(x=>x.trim()).filter(Boolean)]};
}
function getSchedule(now = new Date(), c = calendar()) {
    const ist = new Date(now.getTime()+OFFSET);
    const date=ist.toISOString().slice(0,10), day=ist.getUTCDay(), minute=ist.getUTCHours()*60+ist.getUTCMinutes();
    if (date<c.validFrom||date>c.validThrough) return {date,state:'CALENDAR UPDATE REQUIRED'};
    if (day===0||day===6) return {date,state:'WEEKEND'};
    if (c.holidays.includes(date)) return {date,state:'EXCHANGE HOLIDAY'};
    if (minute<FIRST) return {date,state:'WAITING FOR FIRST CANDLE'};
    if (minute>=STOP) return {date,state:'MARKET CLOSED'};
    const slot=Math.min(LAST,FIRST+Math.floor((minute-FIRST)/15)*15);
    const cutoff=new Date(Date.parse(`${date}T00:00:00+05:30`)+(slot-1)*60000).toISOString();
    return {date,state:'ELIGIBLE',slot:`${date} ${Math.floor(slot/60)}:${String(slot%60).padStart(2,'0')} IST`,cutoff};
}
function research() {
    return new Promise((resolve,reject)=>{
        const child=spawn('npm run nifty:research',[],{cwd:ROOT,shell:true,stdio:'inherit'});
        child.once('error',reject);
        child.once('close',(code,signal)=>code===0?resolve():reject(Error(`Research failed: ${signal||code}`)));
    });
}
async function main() {
    const c=calendar();
    if (process.argv.includes('--dry-run')) {
        const samples=['2026-11-28T11:00:00+05:30','2026-11-30T09:30:00+05:30','2026-11-30T09:31:00+05:30','2026-11-30T15:31:00+05:30','2026-11-30T15:41:00+05:30','2026-12-25T11:00:00+05:30','2027-01-04T11:00:00+05:30'];
        console.table(samples.map(input=>({input,...getSchedule(new Date(input),c)}))); return;
    }
    if (!process.env.INDSTOCKS_TOKEN) throw Error('INDSTOCKS_TOKEN missing');
    if (process.argv.includes('--once')) { await research(); runAlerts(path.join(ROOT,'reports'),{preview:true}); return; }
    let running=false,lastSlot=null,lastStatus=null;
    async function tick() {
        if(running)return;
        try {
            const s=getSchedule(); // reload calendar on each tick
            const status=`${s.date}: ${s.state}`;
            if(status!==lastStatus){ console.log(status); lastStatus=status; }
            if(s.state!=='ELIGIBLE'||s.slot===lastSlot)return;
            lastSlot=s.slot; running=true;
            console.log('Starting research:',s.slot);
            await research();
            console.log('Research complete:',s.slot);
            runAlerts(path.join(ROOT,'reports'),{expectedCutoff:s.cutoff});
        } catch(e) { console.error('Monitor:',e.message); }
        finally { running=false; }
    }
    console.log('Nifty monitor | IST | regular sessions only | Ctrl+C to stop');
    await tick(); setInterval(tick,10000);
}
if(require.main===module) main().catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={getSchedule};
