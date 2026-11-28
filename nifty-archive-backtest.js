const fs=require('node:fs');
const path=require('node:path');
const {CONFIG,loadSessions,simulate,summarize}=require('./nifty-backtest.js');
const {valid}=require('./nifty-history-archive.js');
const dir=path.join(__dirname,'reports');
const archive=JSON.parse(fs.readFileSync(path.join(dir,'nifty-history-archive.json'),'utf8'));
if(archive.instrument!=='NIFTY 50'||archive.lastRequest?.status!=='FINISHED') throw new Error('Complete the archive download before backtesting');
const dates=archive.lastRequest.dates.filter(d=>valid(d,archive.sessions[d])).sort();
const unavailable=archive.lastRequest.dates.filter(d=>!dates.includes(d));
const {sessions}=loadSessions({instrument:'NIFTY 50',sessions:dates,tradingDate:dates.at(-1),sessionComplete:true,candles:{'5minute':dates.flatMap(d=>archive.sessions[d])}});
const eligible=dates.slice(CONFIG.warmupSessions);
if(eligible.length<2) throw new Error('Insufficient validated sessions');
const split=Math.max(1,Math.min(eligible.length-1,Math.floor(eligible.length*.7)));
const developmentDates=eligible.slice(0,split),holdoutDates=eligible.slice(split);
const dev=new Set(developmentDates),holdout=new Set(holdoutDates);
const strategies=[['FAST 5/13',{...CONFIG,fastEMA:5,slowEMA:13,longRSI:52,shortRSI:48}],['BASELINE 9/21',{...CONFIG}],['SLOW 12/26',{...CONFIG,fastEMA:12,slowEMA:26,longRSI:55,shortRSI:45}]];
const results=strategies.map(([name,config])=>{
    const trades=simulate(sessions,config);
    return {name,config,development:summarize(trades.filter(t=>dev.has(t.date))),holdout:summarize(trades.filter(t=>holdout.has(t.date))),overall:summarize(trades),trades};
});
for(const period of ['development','holdout','overall']) {
    console.log(`\n===== ${period.toUpperCase()} =====`);
    console.table(results.map(r=>({strategy:r.name,trades:r[period].totalTrades,winRate:r[period].winRatePercent,netPoints:r[period].netPoints,profitFactor:r[period].profitFactor,drawdown:r[period].maxClosedTradeDrawdownPoints})));
}
if(unavailable.length) console.warn('Unverified missing weekdays (may include holidays):',unavailable);
const output={instrument:'NIFTY 50 INDEX (hypothetical)',generatedAt:new Date().toISOString(),archiveUpdatedAt:archive.updatedAt,warmupDates:dates.slice(0,CONFIG.warmupSessions),developmentDates,holdoutDates,unavailable,results,limitations:['Missing weekdays may be holidays or provider gaps; indicators bridge missing sessions.','Hypothetical index points and costs, not executable futures or options P&L.','Holdout is exploratory and not an untouched test if repeatedly reviewed.']};
const file=path.join(dir,'nifty-archive-backtest.json');
fs.writeFileSync(file,JSON.stringify(output,null,2));
console.log('Archive backtest saved:',file);
