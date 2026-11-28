const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

// Hypothetical index-point model, not an executable options strategy.
const CONFIG = {
    fastEMA: 9,
    slowEMA: 21,
    rsiPeriod: 14,
    atrPeriod: 14,
    longRSI: 55,
    shortRSI: 45,
    stopATR: 1.5,
    targetATR: 3,
    slippagePerSide: 1,
    roundTripCostPoints: 1,
    warmupSessions: 1
};
const STEP = 300;
const round = n => n === null ? null : Number(n.toFixed(4));

function ema(values, period) {
    const result = Array(values.length).fill(null);
    if (values.length < period) return result;
    let value = values.slice(0, period).reduce((a,b) => a+b,0)/period;
    result[period-1] = value;
    const alpha = 2/(period+1);
    for (let i=period; i<values.length; i++) {
        value += alpha*(values[i]-value);
        result[i] = value;
    }
    return result;
}

function wilder(values, period, start=0) {
    const result = Array(values.length).fill(null);
    if (values.length < start+period) return result;
    let value = values.slice(start,start+period).reduce((a,b)=>a+b,0)/period;
    result[start+period-1] = value;
    for (let i=start+period; i<values.length; i++) {
        value = (value*(period-1)+values[i])/period;
        result[i] = value;
    }
    return result;
}

function indicators(candles, cfg) {
    const closes = candles.map(c=>c.close);
    const gains = closes.map((c,i)=>i ? Math.max(0,c-closes[i-1]) : 0);
    const losses = closes.map((c,i)=>i ? Math.max(0,closes[i-1]-c) : 0);
    const avgGain = wilder(gains,cfg.rsiPeriod,1);
    const avgLoss = wilder(losses,cfg.rsiPeriod,1);
    const rsi = avgGain.map((g,i)=>g===null ? null :
        avgLoss[i]===0 ? (g===0 ? 50 : 100) : 100-100/(1+g/avgLoss[i]));
    const tr = candles.map((c,i)=>i ? Math.max(c.high-c.low,
        Math.abs(c.high-closes[i-1]),Math.abs(c.low-closes[i-1])) : c.high-c.low);
    return {fast:ema(closes,cfg.fastEMA),slow:ema(closes,cfg.slowEMA),
        rsi,atr:wilder(tr,cfg.atrPeriod)};
}

function loadSessions(report) {
    assert.equal(report.instrument,'NIFTY 50');
    assert(Array.isArray(report.sessions),'Missing sessions');
    const raw = report.candles?.['5minute'];
    assert(Array.isArray(raw),'Missing 5-minute candles');
    assert.equal(new Set(raw.map(c=>c.timestamp)).size,raw.length,'Duplicate timestamps');
    const sessions = [];
    const skipped = [];
    for (const date of [...new Set(report.sessions)].sort()) {
        const start = Date.parse(`${date}T09:15:00+05:30`)/1000;
        const end = Date.parse(`${date}T15:30:00+05:30`)/1000;
        assert(Number.isFinite(start) && Number.isFinite(end),'Invalid session date');
        if (date===report.tradingDate && report.sessionComplete===false) {
            skipped.push({date,reason:'PARTIAL SESSION'}); continue;
        }
        const candles = raw.filter(c=>c.timestamp>=start && c.timestamp<end)
            .sort((a,b)=>a.timestamp-b.timestamp);
        assert.equal(candles.length,75,`Incomplete session ${date}`);
        candles.forEach((c,i)=>{
            assert.equal(c.timestamp,start+i*STEP,`Invalid timestamp ${date}`);
            assert([c.open,c.high,c.low,c.close].every(Number.isFinite),'Invalid OHLC');
            assert(c.low>0 && c.low<=Math.min(c.open,c.close) &&
                c.high>=Math.max(c.open,c.close),'Invalid price range');
        });
        sessions.push({date,candles});
    }
    return {sessions,skipped};
}

// Stop orders can fill worse on an adverse gap. Favorable target gaps
// are conservatively filled at the target. Intrabar ambiguity: stop first.
function exitFor(p,c,lastBar) {
    if (p.side==='LONG') {
        if (c.open<=p.stop) return {price:c.open,reason:'STOP GAP'};
        if (c.open>=p.target) return {price:p.target,reason:'TARGET GAP'};
        if (c.low<=p.stop) return {price:p.stop,reason:'STOP'};
        if (c.high>=p.target) return {price:p.target,reason:'TARGET'};
    } else {
        if (c.open>=p.stop) return {price:c.open,reason:'STOP GAP'};
        if (c.open<=p.target) return {price:p.target,reason:'TARGET GAP'};
        if (c.high>=p.stop) return {price:p.stop,reason:'STOP'};
        if (c.low<=p.target) return {price:p.target,reason:'TARGET'};
    }
    return lastBar ? {price:c.close,reason:'SESSION CLOSE'} : null;
}

function simulate(sessions,cfg) {
    assert(Number.isInteger(cfg.fastEMA)&&cfg.fastEMA>0&&Number.isInteger(cfg.slowEMA)&&cfg.slowEMA>cfg.fastEMA);
    assert([cfg.rsiPeriod,cfg.atrPeriod,cfg.warmupSessions].every(n=>Number.isInteger(n)&&n>=1));
    assert(cfg.shortRSI>=0&&cfg.longRSI<=100&&cfg.shortRSI<cfg.longRSI);
    assert([cfg.stopATR,cfg.targetATR].every(n=>Number.isFinite(n)&&n>0));
    assert([cfg.slippagePerSide,cfg.roundTripCostPoints].every(n=>Number.isFinite(n)&&n>=0));
    assert(sessions.length>cfg.warmupSessions,'Not enough complete sessions');
    const candles = sessions.flatMap((s,sessionIndex)=>s.candles.map((c,bar)=>({...c,date:s.date,sessionIndex,bar})));
    const {fast,slow,rsi,atr} = indicators(candles,cfg);
    const trades=[];
    const costs=2*cfg.slippagePerSide+cfg.roundTripCostPoints;
    let pending=null, position=null;
    for (let i=1;i<candles.length;i++) {
        const c=candles[i];
        if (c.sessionIndex<cfg.warmupSessions) continue;
        const lastBar=c.bar===74;
        if (pending) {
            assert.equal(pending.date,c.date,'Overnight pending entry');
            const sign=pending.side==='LONG'?1:-1;
            position={...pending,entry:c.open,entryTimestamp:c.timestamp,
                stop:c.open-sign*cfg.stopATR*pending.atr,
                target:c.open+sign*cfg.targetATR*pending.atr};
            pending=null;
        }
        if (position) {
            const exit=exitFor(position,c,lastBar);
            if (exit) {
                const gross=(exit.price-position.entry)*(position.side==='LONG'?1:-1);
                trades.push({...position,exit:exit.price,exitBarTimestamp:c.timestamp,
                    exitReason:exit.reason,grossPoints:gross,costPoints:costs,
                    netPoints:gross-costs});
                position=null;
            }
        }
        if (lastBar || position) continue;
        if (![fast[i-1],slow[i-1],fast[i],slow[i],rsi[i],atr[i]].every(Number.isFinite) || atr[i]<=0) continue;
        const long=fast[i-1]<=slow[i-1]&&fast[i]>slow[i]&&rsi[i]>cfg.longRSI;
        const short=fast[i-1]>=slow[i-1]&&fast[i]<slow[i]&&rsi[i]<cfg.shortRSI;
        if (long||short) pending={side:long?'LONG':'SHORT',date:c.date,
            signalTimestamp:c.timestamp+STEP,atr:atr[i],signalRSI:rsi[i]};
    }
    assert(!position&&!pending,'Unclosed position or order');
    return trades;
}

function summarize(trades) {
    let equity=0,peak=0,drawdown=0,positive=0,negative=0,wins=0,losses=0;
    const equityCurve=[];
    for (const t of trades) {
        equity+=t.netPoints;
        peak=Math.max(peak,equity);
        drawdown=Math.max(drawdown,peak-equity);
        if(t.netPoints>0){wins++;positive+=t.netPoints;}
        if(t.netPoints<0){losses++;negative-=t.netPoints;}
        equityCurve.push({trade:equityCurve.length+1,netPoints:round(equity)});
    }
    const n=trades.length;
    return {totalTrades:n,wins,losses,breakeven:n-wins-losses,
        winRatePercent:n?round(100*wins/n):null,
        netPoints:round(equity),grossPoints:round(trades.reduce((s,t)=>s+t.grossPoints,0)),
        totalCostPoints:round(trades.reduce((s,t)=>s+t.costPoints,0)),
        profitFactor:negative>0?round(positive/negative):null,
        profitFactorStatus:negative>0?'CALCULATED':positive>0?'NO LOSING TRADES':'UNDEFINED',
        averageNetPoints:n?round(equity/n):null,
        maxClosedTradeDrawdownPoints:round(drawdown),equityCurve};
}

function main() {
    const dir=path.join(__dirname,'reports');
    const source=JSON.parse(fs.readFileSync(path.join(dir,'nifty-historical-multisession.json'),'utf8'));
    const {sessions,skipped}=loadSessions(source);
    const trades=simulate(sessions,CONFIG);
    const {equityCurve,...metrics}=summarize(trades);
    const report={instrument:'NIFTY 50 INDEX (hypothetical)',strategy:'EMA CROSSOVER + RSI',
        generatedAt:new Date().toISOString(),sourceRetrievedAt:source.retrievedAt??null,
        config:CONFIG,warmupDates:sessions.slice(0,CONFIG.warmupSessions).map(s=>s.date),
        testedDates:sessions.slice(CONFIG.warmupSessions).map(s=>s.date),skippedSessions:skipped,
        sourceSkippedDates:source.skippedDates??[],metrics,equityCurve,trades,
        limitations:['Index points only; no executable contract or real rupee P&L.',
            'Fixed hypothetical costs; no bid/ask, liquidity or actual fills.',
            'Drawdown measured at closed trades, not intrabar.',
            'No out-of-sample validation; small historical window.']};
    const output=path.join(dir,'nifty-backtest.json');
    fs.writeFileSync(output,JSON.stringify(report,null,2));
    console.log('\n===== NIFTY BACKTEST =====');
    console.log('Warmup dates:',report.warmupDates);
    console.log('Tested dates:',report.testedDates);
    console.table([metrics]);
    console.table(trades.map(t=>({date:t.date,side:t.side,entry:round(t.entry),exit:round(t.exit),reason:t.exitReason,netPoints:round(t.netPoints)})));
    console.log('Backtest report saved:',output);
}

if(require.main===module){
    try{main();}catch(e){console.error('Backtest failed:',e.message);process.exitCode=1;}
}
module.exports={CONFIG,indicators,loadSessions,exitFor,simulate,summarize};
