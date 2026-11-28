const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {setTimeout: delay} = require('node:timers/promises');
const {CONFIG, indicators, loadSessions} = require('./nifty-backtest.js');
const {valid} = require('./nifty-history-archive.js');
const {validateCandles} = require('./nifty-expired-options.js');
const DIR = path.join(__dirname, 'reports');
const FILE = path.join(DIR, 'nifty-options-archive.json');
const TOKEN = process.env.INDSTOCKS_TOKEN;
const COMMON = {underlying:'NIFTY',segment:'DERIVATIVE'};
const RULES = {stopPercent:20,targetPercent:40,slippagePerSide:0.5,roundTripCostINR:50,lots:1};
const check = (ok,msg) => {if(!ok) throw new Error(msg);};
const read = file => JSON.parse(fs.readFileSync(file,'utf8'));
function save(file,obj){const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(obj,null,2));fs.renameSync(tmp,file);}
function shift(date, days){return new Date(Date.parse(date+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);}
function bounds(date){return [Date.parse(date+'T09:15:00+05:30'),Date.parse(date+'T15:30:00+05:30')];}
const round = n => Number(n.toFixed(2));
async function api(endpoint,params){
    const url = new URL(endpoint,'https://api.indstocks.com');
    url.search = new URLSearchParams(params).toString();
    for(let i=0;i<=3;i++){
        await delay(2000);
        const res=await fetch(url,{headers:{Authorization:TOKEN,Accept:'application/json'},signal:AbortSignal.timeout(20000),redirect:'error'});
        if(res.status===429 && i<3){
            const h=res.headers.get('retry-after');
            const server=h===null?0:Number.isFinite(Number(h))?Number(h)*1000:Date.parse(h)-Date.now();
            const wait=Math.max(5000*2**i,Number.isFinite(server)?server:0);
            await res.body?.cancel();check(wait<=60000,'Rate-limit cooldown exceeds 60 seconds');
            console.log('HTTP 429: retry in',wait/1000,'seconds');await delay(wait);continue;
        }
        if(!res.ok){await res.body?.cancel();throw new Error(`HTTP ${res.status}: ${endpoint}`);}
        return res.json();
    }
}
function signalsFor(sessions){
    const all=sessions.flatMap((s,sessionIndex)=>s.candles.map((c,bar)=>({...c,date:s.date,sessionIndex,bar})));
    const {fast,slow,rsi}=indicators(all,CONFIG);
    const signals=[];
    for(let i=1;i<all.length;i++){
        const c=all[i];
        if(c.sessionIndex<CONFIG.warmupSessions || c.bar===74) continue;
        if(![fast[i-1],slow[i-1],fast[i],slow[i],rsi[i]].every(Number.isFinite)) continue;
        const bull=fast[i-1]<=slow[i-1]&&fast[i]>slow[i]&&rsi[i]>CONFIG.longRSI;
        const bear=fast[i-1]>=slow[i-1]&&fast[i]<slow[i]&&rsi[i]<CONFIG.shortRSI;
        if(bull||bear) signals.push({date:c.date,signalBar:c.timestamp,entryTimestamp:c.timestamp+300,referencePrice:c.close,type:bull?'CE':'PE',rsi:rsi[i]});
    }
    return signals;
}
// Verified scope: NIFTY index options expiring in November 2026 only.
// NSE/FAOP/70616 (2025-10-03); NSE contract quotes for Nov 2026.
// Do not extrapolate the lot size to other expiry periods without verification.
const LOT_REFERENCE = {
    expiryFrom: '2026-11-01', expiryTo: '2026-11-30', lotSize: 65,
    circular: 'NSE/FAOP/70616',
    source: 'https://nsearchives.nseindia.com/content/circulars/FAOP70616.pdf',
    corroboration: 'https://www.nseindia.com/get-quote/derivatives/NIFTY/NIFTY-50?identifier=OPTIDXNIFTY09-11-2026PE23600.00'
};
function normalizeContract(contract) {
    check(contract && typeof contract.symbol === 'string' &&
        /^NIFTY\d{2}[A-Z]{3}\d+?(CE|PE)$/.test(contract.symbol) &&
        ['CE','PE'].includes(contract.type) && contract.symbol.endsWith(contract.type),
        'Invalid NIFTY option contract identity');
    check(typeof contract.expiry === 'string' &&
        /^2026-11-(0[1-9]|[12]\d|30)$/.test(contract.expiry),
        `No verified lot-size rule for expiry ${contract.expiry}; update the exchange reference first`);
    const raw = contract.brokerReportedLotSize ?? contract.lotSize;
    check(Number.isSafeInteger(raw) && raw > 0, 'Invalid broker-reported lot size');
    return {...contract, brokerReportedLotSize: raw, lotSize: LOT_REFERENCE.lotSize,
        lotSizeStatus: raw === LOT_REFERENCE.lotSize ? 'MATCH' : 'BROKER_MISMATCH_CORRECTED',
        lotSizeSource: LOT_REFERENCE.circular};
}
function pickContract(contracts,expiry,signal){
    const choices=contracts.filter(c=>c.expiry===expiry&&c.instrument_type==='OPTIDX'&&c.option_type===signal.type&&Number.isFinite(c.strike_price)&&c.strike_price>0&&Number.isInteger(c.lot_size)&&c.lot_size>0&&typeof c.trading_symbol==='string'&&c.trading_symbol.length);
    choices.sort((a,b)=>Math.abs(a.strike_price-signal.referencePrice)-Math.abs(b.strike_price-signal.referencePrice)||a.strike_price-b.strike_price);
    if(!choices.length)return null;
    const c=choices[0];check(choices.filter(x=>x.strike_price===c.strike_price).length===1,'Ambiguous contract at selected strike');
    return normalizeContract({symbol:c.trading_symbol,strike:c.strike_price,expiry:c.expiry,type:c.option_type,lotSize:c.lot_size});
}
function validated(date,record){
    const [start,end]=bounds(date);
    return validateCandles([...record.candles,...(record.closingBoundaryCandle?[record.closingBoundaryCandle]:[])],start,end);
}
async function collect(count){
    check(TOKEN,'INDSTOCKS_TOKEN missing');check(Number.isInteger(count)&&count>=1&&count<=20,'Specify 1 to 20 sessions');
    fs.mkdirSync(DIR,{recursive:true});
    const sourcePath=path.join(DIR,'nifty-history-archive.json');
    const bytes=fs.readFileSync(sourcePath),source=JSON.parse(bytes);
    check(source.instrument==='NIFTY 50'&&source.lastRequest?.status==='FINISHED','Finish the Nifty index archive first');
    const dates=source.lastRequest.dates.filter(d=>valid(d,source.sessions[d])).sort();
    const {sessions}=loadSessions({instrument:'NIFTY 50',sessions:dates,candles:{'5minute':dates.flatMap(d=>source.sessions[d])}});
    const signals=signalsFor(sessions);
    const today=new Date(Date.now()+330*60000).toISOString().slice(0,10),from=shift(today,-30),to=shift(today,-1);
    const exp=await api('/market/instruments/expired/expiries',{...COMMON,expiry_from:from,expiry_to:to});
    check(exp.status==='success'&&Array.isArray(exp.data),'Invalid expiry response');
    const expiries=[...new Set(exp.data.filter(d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&d>=from&&d<=to))].sort();
    check(expiries.length,'No expired dates returned');
    const nearest=date=>expiries.find(d=>d>=date&&d<=shift(date,7));
    const eligible=dates.slice(CONFIG.warmupSessions).filter(d=>d>=from&&nearest(d));
    const selected=eligible.slice(-count);check(selected.length,'No eligible historical sessions in the expired window');
    const archive=fs.existsSync(FILE)?read(FILE):{version:1,instrument:'NIFTY OPTIONS',cache:{}};
    check(archive.version===1&&archive.instrument==='NIFTY OPTIONS'&&archive.cache,'Invalid options archive');
    archive.run={status:'IN_PROGRESS',requestedSessions:count,dates:selected,sourceSHA256:crypto.createHash('sha256').update(bytes).digest('hex'),sourceUnavailable:source.lastRequest.dates.filter(d=>!dates.includes(d)),excludedDates:dates.slice(CONFIG.warmupSessions).filter(d=>!eligible.includes(d)),startedAt:new Date().toISOString(),days:[]};
    save(FILE,archive);
    const masters=new Map();
    for(const date of selected){
        const expiry=nearest(date), daySignals=signals.filter(s=>s.date===date);
        const day={date,expiry,signals:[]};
        if(daySignals.length){
            if(!masters.has(expiry)){
                const result=await api('/market/instruments/expired/contracts',{...COMMON,expiry,instrument_type:'OPTIDX'});
                check(result.status==='success'&&Array.isArray(result.data),'Invalid contracts response');masters.set(expiry,result.data);
            }
            for(const signal of daySignals)day.signals.push({...signal,contract:pickContract(masters.get(expiry),expiry,signal)});
            const symbols=[...new Set(day.signals.filter(s=>s.contract).map(s=>s.contract.symbol))];
            const missing=symbols.filter(symbol=>{
                try{return validated(date,archive.cache[date]?.[symbol]).coverage!=='COMPLETE';}catch{return true;}
            });
            archive.cache[date]??={};
            const [start,end]=bounds(date);
            // Small batches; same API format as the validated CE/PE probe.
            for(let i=0;i<missing.length;i+=5){
                const batch=missing.slice(i,i+5);
                const res=await api('/market/historical/expired/5minute',{'trading-symbols':batch.join(','),segment:'NFO',start_time:start,end_time:end});
                check(res.success===true,'Expired historical API unsuccessful');
                for(const symbol of batch){
                    const error=res.errors?.[symbol],raw=res.data?.[symbol]?.candles;
                    check(!error||error.error_code==='DATA_NOT_AVAILABLE',`Provider error: ${symbol}`);
                    check(!error||!raw?.length,`Conflicting provider data: ${symbol}`);
                    check(error||Array.isArray(raw),`Missing candle array: ${symbol}`);
                    archive.cache[date][symbol]=validateCandles(raw??[],start,end);
                    console.log(date,symbol,archive.cache[date][symbol].coverage);
                }
                save(FILE,archive);
            }
        }
        archive.run.days.push(day);save(FILE,archive);console.log(date,'signals:',day.signals.length);
    }
    archive.run.status='FINISHED';archive.run.finishedAt=new Date().toISOString();save(FILE,archive);
    console.log('Archive saved:',FILE);console.log('Sessions:',selected.length,'Signals:',archive.run.days.reduce((n,d)=>n+d.signals.length,0));
}
function simulateOne(signal,record,rules=RULES){
    signal={...signal,contract:normalizeContract(signal.contract)};
    const cs=validated(signal.date,record);
    if(cs.coverage!=='COMPLETE')return {reason:'INCOMPLETE PREMIUM DATA'};
    const candles=cs.candles,i=candles.findIndex(c=>c.ts===signal.entryTimestamp);
    if(i<1||candles[i-1].ts!==signal.signalBar||candles[i-1].v<=0||candles[i-1].c<=0)return {reason:'NO PRIOR TRADED PREMIUM'};
    if(candles[i].v<=0||candles[i].o<=0)return {reason:'ENTRY FILL UNVERIFIABLE'};
    const entry=candles[i].o,stop=entry*(1-rules.stopPercent/100),target=entry*(1+rules.targetPercent/100);
    for(let j=i;j<candles.length;j++){
        const c=candles[j];
        if(c.v<=0)return {reason:'ZERO VOLUME DURING HOLDING PERIOD'};
        let exit,reason;
        if(c.o<=stop){exit=c.o;reason='STOP GAP';}
        else if(c.o>=target){exit=target;reason='TARGET GAP';}
        else if(c.l<=stop){exit=stop;reason='STOP';}
        else if(c.h>=target){exit=target;reason='TARGET';}
        else if(j===candles.length-1){exit=c.c;reason='SESSION CLOSE';}
        else continue;
        const quantity=signal.contract.lotSize*rules.lots;
        const entryFill=entry+rules.slippagePerSide,exitFill=Math.max(0,exit-rules.slippagePerSide);
        const gross=(exit-entry)*quantity,net=(exitFill-entryFill)*quantity-rules.roundTripCostINR;
        return {trade:{...signal,entryPremium:entry,exitPremium:exit,entryFill,exitFill,stop,target,exitBarTimestamp:c.ts,exitReason:reason,quantity,grossINR:round(gross),netINR:round(net)}};
    }
    return {reason:'NO EXIT'};
}
function simulateArchive(archive,rules=RULES){
    check(archive.run?.status==='FINISHED','Complete the options archive first');
    const trades=[],excluded=[],overlap=[],dayResults=[];
    const lotSizeAudit=[];
    // Validate even overlapping signals before simulation; unsupported dates fail closed.
    const days=archive.run.days.map(day=>({...day,signals:day.signals.map(signal=>{
        if(!signal.contract) return signal;
        const contract=normalizeContract(signal.contract);
        if(contract.lotSizeStatus!=='MATCH') lotSizeAudit.push({date:signal.date,entryTimestamp:signal.entryTimestamp,symbol:contract.symbol,expiry:contract.expiry,brokerReportedLotSize:contract.brokerReportedLotSize,verifiedLotSize:contract.lotSize});
        return {...signal,contract};
    })}));
    for(const day of days){
        let lastExit=-Infinity,blocked=false;let count=0;
        for(const signal of day.signals){
            if(blocked){excluded.push({...signal,reason:'SESSION BLOCKED AFTER UNVERIFIABLE TRADE'});continue;}
            if(signal.entryTimestamp<=lastExit){overlap.push(signal);continue;}
            const record=signal.contract&&archive.cache[day.date]?.[signal.contract.symbol];
            let result;
            try{result=record?simulateOne(signal,record,rules):{reason:'CONTRACT OR DATA UNAVAILABLE'};}catch{result={reason:'INVALID PREMIUM DATA'};}
            if(!result.trade){excluded.push({...signal,reason:result.reason});blocked=true;continue;}
            trades.push(result.trade);lastExit=result.trade.exitBarTimestamp;count++;
        }
        dayResults.push({date:day.date,signals:day.signals.length,trades:count,coverage:blocked?'PARTIAL':'EVALUATED'});
    }
    let equity=0,peak=0,drawdown=0,wins=0,losses=0,gain=0,loss=0;
    for(const t of trades){equity+=t.netINR;peak=Math.max(peak,equity);drawdown=Math.max(drawdown,peak-equity);if(t.netINR>0){wins++;gain+=t.netINR;}if(t.netINR<0){losses++;loss-=t.netINR;}}
    const metrics={trades:trades.length,wins,losses,winRate:trades.length?round(100*wins/trades.length):null,netINR:round(equity),profitFactor:loss>0?round(gain/loss):null,maxClosedTradeDrawdownINR:round(drawdown),unverifiableSignals:excluded.length,overlappingSignals:overlap.length};
    return {instrument:'NIFTY OPTIONS (simulation only)',generatedAt:new Date().toISOString(),rules,sourceRun:archive.run,lotSizeReference:LOT_REFERENCE,lotSizeAudit,metrics,dayResults,trades,excluded,overlap,limitations:['Market lot verified for November 2026 expiries only; broker discrepancies retained for audit.','Expired master is retrospective; historical listing completeness is not proven.','Nearest expired date within 7 days is a proxy; dates with no eligible expired contract excluded.','Missing/zero-volume data may bias results; remaining signals for an affected day are excluded.','OHLC fill model, no bid/ask or actual execution; fixed costs and slippage are illustrative.','No capital constraint or margin model; closed-trade drawdown only.','Small exploratory sample; not an out-of-sample options strategy test.']};
}
async function main(){
    if(process.argv[2]==='archive')return collect(Number(process.argv[3]??10));
    if(process.argv[2]!=='backtest')throw new Error('Usage: node nifty-options-backtest.js archive 10 OR backtest');
    const result=simulateArchive(read(FILE));
    save(path.join(DIR,'nifty-options-backtest.json'),result);
    console.log('Lot-size mismatches across all signals:',result.lotSizeAudit.length);console.table(result.lotSizeAudit);console.table([result.metrics]);console.table(result.dayResults);console.log('Report: reports/nifty-options-backtest.json');
    if(result.excluded.length)console.warn('PARTIAL: unverifiable signals excluded; do not treat P&L as complete strategy performance.');
}
if(require.main===module)main().catch(e=>{console.error(TOKEN?String(e.message).replaceAll(TOKEN,'[REDACTED]'):e.message);process.exitCode=1;});
module.exports={signalsFor,pickContract,simulateOne,simulateArchive,normalizeContract,LOT_REFERENCE};
