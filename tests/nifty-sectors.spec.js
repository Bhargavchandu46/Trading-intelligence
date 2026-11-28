const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const BASE = 'https://api.indstocks.com';
const TARGETS = [
    ['NIFTY BANK', ['NIFTY BANK', 'BANK NIFTY', 'BANKNIFTY']],
    ['INDIA VIX', ['INDIA VIX', 'INDIAVIX']],
    ['NIFTY FINANCIAL SERVICES', ['NIFTY FINANCIAL SERVICES', 'NIFTY FIN SERVICE', 'NIFTY FIN SERVICES', 'FINNIFTY']],
    ['NIFTY IT', ['NIFTY IT']],
    ['NIFTY AUTO', ['NIFTY AUTO']],
    ['NIFTY PHARMA', ['NIFTY PHARMA']],
    ['NIFTY METAL', ['NIFTY METAL']],
    ['NIFTY FMCG', ['NIFTY FMCG']],
    ['NIFTY REALTY', ['NIFTY REALTY']],
    ['NIFTY ENERGY', ['NIFTY ENERGY']]
];
const normalize = text => text.toUpperCase().replace(/[^A-Z0-9]/g, '');
const round = n => Number(n.toFixed(4));
const pct = (a, b) => (a / b - 1) * 100;
const sessionTime = (date, time) => Date.parse(`${date}T${time}+05:30`);

async function getData(request, endpoint, params, token, asText = false) {
    for (let attempt = 0; attempt <= 3; attempt++) {
        await delay(2000);
        const response = await request.get(`${BASE}${endpoint}`, {
            headers: { Authorization: token, Accept: asText ? 'text/csv, */*' : 'application/json' },
            params, timeout: 15000, failOnStatusCode: false
        });
        let waitMs;
        try {
            if (response.status() === 429 && attempt < 3) {
                const header = response.headers()['retry-after'];
                const serverWait = header == null ? 0 :
                    /^\d+(\.\d+)?$/.test(header.trim()) ? Number(header) * 1000 :
                    Date.parse(header) - Date.now();
                waitMs = Math.max(5000 * 2 ** attempt, Number.isFinite(serverWait) ? serverWait : 0);
                if (waitMs > 60000) throw new Error('Rate-limit cooldown exceeds 60 seconds');
            } else {
                expect(response.status(), `HTTP error: ${endpoint}`).toBe(200);
                return asText ? await response.text() : await response.json();
            }
        } finally {
            await response.dispose();
        }
        console.log(`HTTP 429: retrying in ${waitMs / 1000}s`);
        await delay(waitMs);
    }
    throw new Error('Retry loop exhausted');
}

// Index master is a documented three-column CSV. Handle quoted names too.
function parseMaster(csv) {
    const lines = csv.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
    const split = line => (line.match(/(?:"(?:[^"]|"")*"|[^,]*)?(?:,|$)/g) || [])
        .map(s => s.replace(/,$/, '').trim().replace(/^"|"$/g, '').replace(/""/g, '"'));
    const header = split(lines.shift()).slice(0, 3).map(s => s.toUpperCase());
    expect(header).toEqual(['EXCH', 'SEGMENT', 'SECURITY_ID']);
    return lines.map(line => {
        const [exchange, name, id] = split(line);
        return { exchange, name, id };
    }).filter(row => row.exchange === 'NSE' && /^\d+$/.test(row.id || ''));
}

function validatedCandles(raw, start, end) {
    if (!Array.isArray(raw)) return null;
    const bars = raw.filter(c => c.ts * 1000 >= start && c.ts * 1000 < end)
        .sort((a, b) => a.ts - b.ts);
    const count = (end - start) / 300000;
    if (!Number.isInteger(count) || count <= 0 || bars.length !== count) return null;
    const valid = bars.every((c, i) =>
        [c.ts, c.o, c.h, c.l, c.c].every(Number.isFinite) &&
        c.ts === start / 1000 + i * 300 && c.l > 0 &&
        c.h >= Math.max(c.o, c.c) && c.l <= Math.min(c.o, c.c));
    return valid ? bars : null;
}

test('Analyze Bank Nifty, India VIX and sectors', async ({ request }) => {
    test.setTimeout(240000);
    const token = process.env.INDSTOCKS_TOKEN;
    expect(token, 'Access token is missing').toBeTruthy();
    const reportDir = path.join(process.cwd(), 'reports');
    const historical = JSON.parse(fs.readFileSync(path.join(reportDir, 'nifty-historical-multisession.json'), 'utf8'));
    const date = historical.tradingDate;
    const previousDate = historical.sessions.filter(d => d < date).sort().at(-1);
    expect(previousDate, 'Previous trading session missing').toBeTruthy();
    const start = sessionTime(date, '09:15:00');
    const end = Date.parse(historical.sessionEndExclusive);
    const previousStart = sessionTime(previousDate, '09:15:00');
    const previousEnd = sessionTime(previousDate, '15:30:00');
    expect(Number.isFinite(end) && end > start && end <= sessionTime(date, '15:30:00')).toBe(true);

    const nifty = historical.candles['5minute'];
    const niftyNow = nifty.filter(c => c.timestamp * 1000 >= start && c.timestamp * 1000 < end).sort((a,b) => a.timestamp - b.timestamp);
    const niftyPrevious = nifty.filter(c => c.timestamp * 1000 >= previousStart && c.timestamp * 1000 < previousEnd).sort((a,b) => a.timestamp - b.timestamp);
    expect(niftyNow.length).toBe((end - start) / 300000);
    expect(niftyPrevious.length).toBe(75);
    expect(niftyNow.at(-1).timestamp * 1000 + 300000).toBe(end);
    expect(niftyPrevious.at(-1).timestamp * 1000 + 300000).toBe(previousEnd);
    const niftyReturn = pct(niftyNow.at(-1).close, niftyPrevious.at(-1).close);
    expect(Number.isFinite(niftyReturn)).toBe(true);

    const csv = await getData(request, '/market/instruments', { source: 'index' }, token, true);
    const master = parseMaster(csv);
    expect(master.length).toBeGreaterThan(0);
    console.log('NSE index master entries:', master.length);
    console.table(
    master.filter(row =>
        /FIN|SERVICE/i.test(row.name)
    )
);
    const selected = [];
    const unavailable = [];
    for (const [name, aliases] of TARGETS) {
        const matches = master.filter(row => aliases.map(normalize).includes(normalize(row.name)));
        const ids = [...new Set(matches.map(row => row.id))];
        if (ids.length !== 1) {
            unavailable.push({ index: name, reason: ids.length ? 'Ambiguous master match' : 'Not found in index master' });
            continue;
        }
        selected.push({ index: name, code: `NIDX_${ids[0]}` });
    }
    console.table(selected);
    expect(selected.length, 'No target indices found').toBeGreaterThan(0);
    const results = [];

    for (let i = 0; i < selected.length; i += 5) {
        const batch = selected.slice(i, i + 5);
        const codes = batch.map(row => row.code).join(',');
        const fetchWindow = async (from, to) => {
            const body = await getData(request, '/market/historical/5minute', {
                'scrip-codes': codes, start_time: from, end_time: to
            }, token);
            expect(body.success, 'Historical batch unsuccessful').toBe(true);
            return body;
        };
        const old = await fetchWindow(previousStart, previousEnd);
        const current = await fetchWindow(start, end);
        for (const row of batch) {
            const oldBars = validatedCandles(old.data?.[row.code]?.candles, previousStart, previousEnd);
            const bars = validatedCandles(current.data?.[row.code]?.candles, start, end);
            if (!oldBars || !bars || old.errors?.[row.code] || current.errors?.[row.code]) {
                unavailable.push({ index: row.index, reason: current.errors?.[row.code]?.error_code || old.errors?.[row.code]?.error_code || 'Missing or incomplete candles' });
                continue;
            }
            const previousClose = oldBars.at(-1).c;
            const close = bars.at(-1).c;
            const change = pct(close, previousClose);
            const isVix = row.index === 'INDIA VIX';
            results.push({ ...row, previousClose, sessionOpen: bars[0].o,
                sessionHigh: Math.max(...bars.map(c => c.h)), sessionLow: Math.min(...bars.map(c => c.l)),
                close, candleCount: bars.length, changePoints: round(close - previousClose),
                changePercent: round(change), fromOpenPercent: round(pct(close, bars[0].o)),
                relativeToNiftyPP: isVix ? null : round(change - niftyReturn),
                type: isVix ? 'VOLATILITY' : 'SECTOR' });
        }
    }
    const sectors = results.filter(r => r.type === 'SECTOR').sort((a,b) => b.changePercent - a.changePercent);
    const vix = results.find(r => r.type === 'VOLATILITY') ?? null;
    const bank = sectors.find(r => r.index === 'NIFTY BANK') ?? null;
    const report = {
        instrument: 'NSE INDEX CONTEXT', tradingDate: date, previousTradingDate: previousDate,
        technicalThrough: historical.sessionEndExclusive, sessionComplete: historical.sessionComplete,
        generatedAt: new Date().toISOString(), freshness: 'UNVERIFIED',
        coverage: unavailable.length ? 'PARTIAL' : 'COMPLETE',
        requestedCount: TARGETS.length, availableCount: results.length,
        niftyChangePercent: round(niftyReturn), bank, vix, sectors, unavailable
    };
    console.log('\n===== SECTOR PERFORMANCE =====');
    console.log('Trading date:', date, '| Previous session:', previousDate);
    console.log('Nifty change from previous close (%):', report.niftyChangePercent);
    console.log('Coverage:', report.coverage, `${results.length}/${TARGETS.length}`);
    console.table(sectors);
    console.log('\n===== INDIA VIX =====');
    console.table(vix ? [vix] : []);
    console.log('\n===== UNAVAILABLE INDICES =====');
    console.table(unavailable);
    // Do not publish a successful report if essential indices are missing.
    expect(bank, 'Bank Nifty historical data unavailable').not.toBeNull();
    expect(vix, 'India VIX historical data unavailable').not.toBeNull();
    expect(sectors.length, 'No additional sector data available').toBeGreaterThan(1);
    const output = path.join(reportDir, 'nifty-sectors.json');
    fs.writeFileSync(output, JSON.stringify(report, null, 2));
    console.log('Sector report saved:', output);
});
