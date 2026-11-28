const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const REPORTS = path.join(__dirname, 'reports');
const BASE = 'https://api.indstocks.com';
const TOKEN = process.env.INDSTOCKS_TOKEN;
const STEP = 300;
const check = (ok, message) => { if (!ok) throw new Error(message); };

async function getJSON(endpoint, params) {
    const url = new URL(endpoint, BASE);
    url.search = new URLSearchParams(params).toString();
    for (let attempt = 0; attempt <= 3; attempt++) {
        await delay(2000);
        const response = await fetch(url, {
            headers: { Authorization: TOKEN, Accept: 'application/json' },
            signal: AbortSignal.timeout(20000), redirect: 'error'
        });
        if (response.status === 429 && attempt < 3) {
            const raw = response.headers.get('retry-after');
            const serverWait = raw === null ? 0 : Number.isFinite(Number(raw))
                ? Number(raw) * 1000 : Date.parse(raw) - Date.now();
            const wait = Math.max(5000 * 2 ** attempt,
                Number.isFinite(serverWait) ? serverWait : 0);
            await response.body?.cancel();
            check(wait <= 60000, 'Rate-limit cooldown exceeds 60 seconds');
            console.log(`Rate limited. Retrying in ${wait / 1000}s`);
            await delay(wait);
            continue;
        }
        if (!response.ok) {
            await response.body?.cancel();
            throw new Error(`HTTP ${response.status}: ${endpoint}`);
        }
        return await response.json();
    }
}

function shiftDate(date, days) {
    const value = new Date(`${date}T00:00:00Z`);
    value.setUTCDate(value.getUTCDate() + days);
    return value.toISOString().slice(0, 10);
}

// start/end are epoch milliseconds; returned candle ts is epoch seconds.
function validateCandles(raw, start, end) {
    check(Array.isArray(raw), 'Invalid candle array');
    const first = start / 1000, cutoff = end / 1000;
    const expectedCount = (cutoff - first) / STEP;
    check(Number.isInteger(expectedCount) && expectedCount > 0, 'Invalid session bounds');
    const candles = [], timestamps = new Set();
    let closingBoundaryCandle = null;
    for (const c of [...raw].sort((a, b) => a.ts - b.ts)) {
        check([c.ts, c.o, c.h, c.l, c.c, c.v].every(Number.isFinite), 'Invalid candle values');
        check(c.l >= 0 && c.h >= Math.max(c.o, c.c) &&
            c.l <= Math.min(c.o, c.c) && c.v >= 0, 'Invalid OHLCV candle');
        check(Number.isInteger(c.ts) && c.ts >= first && c.ts <= cutoff &&
            (c.ts - first) % STEP === 0, `Unexpected candle timestamp: ${c.ts}`);
        check(!timestamps.has(c.ts), `Duplicate candle timestamp: ${c.ts}`);
        timestamps.add(c.ts);
        // Provider returns an extra 15:30 timestamp. Keep it for audit only.
        if (c.ts === cutoff) { closingBoundaryCandle = c; continue; }
        candles.push(c);
    }
    const missingTimestamps = [];
    for (let ts = first; ts < cutoff; ts += STEP) {
        if (!timestamps.has(ts)) missingTimestamps.push(ts);
    }
    return {
        rawCandleCount: raw.length,
        excludedBoundaryCount: closingBoundaryCandle ? 1 : 0,
        closingBoundaryCandle,
        expectedCount,
        candleCount: candles.length,
        coverage: candles.length === expectedCount ? 'COMPLETE' : candles.length === 0 ? 'NO DATA' : 'PARTIAL',
        missingTimestamps,
        zeroVolumeCandles: candles.filter(c => c.v === 0).length,
        candles
    };
}

async function main() {
    check(TOKEN, 'INDSTOCKS_TOKEN is missing');
    console.log('===== EXPIRED NIFTY OPTIONS RESEARCH =====');
    const historical = JSON.parse(fs.readFileSync(path.join(REPORTS, 'nifty-historical-multisession.json'), 'utf8'));
    const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
    const common = { underlying: 'NIFTY', segment: 'DERIVATIVE' };
    const expiryResponse = await getJSON('/market/instruments/expired/expiries', {
        ...common, expiry_from: shiftDate(today, -30), expiry_to: shiftDate(today, -1)
    });
    check(expiryResponse.status === 'success' && Array.isArray(expiryResponse.data), 'Unable to retrieve expired expiries');
    const expiries = expiryResponse.data.filter(d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && d < today).sort((a,b) => b.localeCompare(a));
    console.log('Expired expiries:', expiries);
    let selectedExpiry, tradingDate;
    for (const expiry of expiries) {
        const dates = historical.sessions.filter(d => d <= expiry && d >= shiftDate(expiry, -7)).sort();
        if (dates.length) { selectedExpiry = expiry; tradingDate = dates.at(-1); break; }
    }
    check(selectedExpiry && tradingDate, 'No matching historical session found');
    const start = Date.parse(`${tradingDate}T09:15:00+05:30`);
    const end = Date.parse(`${tradingDate}T15:30:00+05:30`);
    const indexCandles = historical.candles['5minute'].filter(c => c.timestamp * 1000 >= start && c.timestamp * 1000 < end).sort((a,b) => a.timestamp-b.timestamp);
    check(indexCandles.length === 75 && indexCandles.every((c,i) => c.timestamp === start/1000 + i*STEP), 'Incomplete historical index session');
    const referencePrice = indexCandles[0].open;
    check(Number.isFinite(referencePrice) && referencePrice > 0, 'Invalid Nifty opening price');
    console.log('Trading date:', tradingDate);
    console.log('Selected expiry:', selectedExpiry);
    console.log('Nifty opening price:', referencePrice);
    const contractResponse = await getJSON('/market/instruments/expired/contracts', { ...common, expiry: selectedExpiry, instrument_type: 'OPTIDX' });
    check(contractResponse.status === 'success' && Array.isArray(contractResponse.data), 'Unable to retrieve expired contracts');
    const contracts = contractResponse.data.filter(c => c.expiry === selectedExpiry && c.instrument_type === 'OPTIDX' && ['CE','PE'].includes(c.option_type) && Number.isFinite(c.strike_price) && c.strike_price > 0 && typeof c.trading_symbol === 'string' && c.trading_symbol.length && Number.isInteger(c.lot_size) && c.lot_size > 0);
    const strikeMap = new Map();
    for (const c of contracts) {
        if (!strikeMap.has(c.strike_price)) strikeMap.set(c.strike_price, {});
        const pair = strikeMap.get(c.strike_price);
        check(!pair[c.option_type], `Duplicate contract at strike ${c.strike_price}`);
        pair[c.option_type] = c;
    }
    const paired = [...strikeMap.entries()].filter(([,p]) => p.CE && p.PE).sort((a,b) => Math.abs(a[0]-referencePrice)-Math.abs(b[0]-referencePrice)||a[0]-b[0]);
    check(paired.length, 'No matching CE and PE contracts');
    const [strike,pair] = paired[0];
    const selected = [pair.CE,pair.PE];
    const symbols = selected.map(c => c.trading_symbol);
    check(new Set(symbols).size === 2, 'Duplicate symbols');
    console.log('Selected strike:', strike);
    console.log('\n===== SELECTED CONTRACTS =====');
    console.table(selected);
    const premiumResponse = await getJSON('/market/historical/expired/5minute', { 'trading-symbols': symbols.join(','), segment: 'NFO', start_time: start, end_time: end });
    check(premiumResponse.success === true, 'Expired historical API unsuccessful');
    const results = [];
    for (const contract of selected) {
        const symbol = contract.trading_symbol;
        const providerError = premiumResponse.errors?.[symbol];
        check(!providerError || providerError.error_code === 'DATA_NOT_AVAILABLE', `Provider error for ${symbol}`);
        const validated = validateCandles(premiumResponse.data?.[symbol]?.candles ?? [], start, end);
        const { candles } = validated;
        const firstObservedPremium = candles[0]?.o ?? null;
        const lastObservedPremium = candles.at(-1)?.c ?? null;
        const change = firstObservedPremium !== null && lastObservedPremium !== null ? lastObservedPremium-firstObservedPremium : null;
        results.push({ symbol, type: contract.option_type, strike: contract.strike_price, expiry: contract.expiry, lotSize: contract.lot_size,
            firstObservedPremium, lastObservedPremium,
            high: candles.length ? Math.max(...candles.map(c=>c.h)) : null,
            low: candles.length ? Math.min(...candles.map(c=>c.l)) : null,
            premiumChange: change === null ? null : Number(change.toFixed(2)),
            premiumChangePercent: change !== null && firstObservedPremium > 0 ? Number((change/firstObservedPremium*100).toFixed(2)) : null,
            totalVolume: candles.reduce((sum,c)=>sum+c.v,0),
            ...validated });
    }
    const report = { instrument: 'NIFTY OPTIONS', tradingDate, expiry: selectedExpiry, referencePrice, strike, interval: '5minute', generatedAt: new Date().toISOString(), purpose: 'HISTORICAL DATA VALIDATION',
        sessionStart: new Date(start).toISOString(), sessionEndExclusive: new Date(end).toISOString(),
        coverage: results.every(r=>r.coverage==='COMPLETE') ? 'COMPLETE' : 'INCOMPLETE', contracts: results,
        limitations: ['Historical OHLCV only', 'Historical OI and IV not available in candles', 'Missing candles are not forward-filled', 'Extra closing-boundary candle retained for audit only; provider semantics unverified', 'No simulated trades or execution assumptions'] };
    console.log('\n===== HISTORICAL PREMIUM ANALYSIS =====');
    console.table(results.map(({candles, missingTimestamps, closingBoundaryCandle, ...summary})=>summary));
    console.log('Coverage:', report.coverage);
    const out = path.join(REPORTS,'nifty-expired-options.json');
    fs.mkdirSync(REPORTS,{recursive:true});
    fs.writeFileSync(out,JSON.stringify(report,null,2));
    console.log('Options report saved:',out);
    if (report.coverage !== 'COMPLETE') { console.warn('Incomplete premium coverage. Do not use for trade simulation yet.'); process.exitCode = 2; }
}

if (require.main === module) main().catch(error=>{
    console.error(TOKEN ? error.message.replaceAll(TOKEN,'[REDACTED]') : error.message);
    process.exitCode = 1;
});
module.exports = { validateCandles };
