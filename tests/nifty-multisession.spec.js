const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const MINUTE = 60000;
const IST_OFFSET = 330 * MINUTE;
const INTERVALS = { '5minute': 5, '15minute': 15 };

// Sequential requests with throttling and bounded HTTP 429 retries.
async function getWithRetry(request, url, options) {
    const maxRetries = 3;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        await delay(2000);
        const response = await request.get(url, {
            ...options,
            failOnStatusCode: false
        });
        if (response.status() !== 429 || attempt === maxRetries) {
            return response;
        }
        const retryAfter = response.headers()['retry-after'];
        let waitMs = 5000 * (2 ** attempt);
        if (retryAfter) {
            const seconds = Number(retryAfter);
            const serverWait = Number.isFinite(seconds)
                ? seconds * 1000
                : Date.parse(retryAfter) - Date.now();
            if (Number.isFinite(serverWait)) {
                waitMs = Math.max(waitMs, serverWait);
            }
        }
        // Stop instead of retrying before a long server-imposed delay.
        if (waitMs > 60000) return response;
        console.log(`HTTP 429: Retry ${attempt + 1}/${maxRetries} in ${waitMs / 1000}s`);
        await response.dispose();
        await delay(waitMs);
    }
}

// Select candidate weekdays, including today after 09:31 IST.
function getRecentTradingDates(count = 8, now = Date.now()) {
    const cursor = new Date(now + IST_OFFSET);
    const minutes = cursor.getUTCHours() * 60 + cursor.getUTCMinutes();
    if (minutes < 9 * 60 + 31) {
        cursor.setUTCDate(cursor.getUTCDate() - 1);
    }
    const dates = [];
    while (dates.length < count) {
        const day = cursor.getUTCDay();
        if (day !== 0 && day !== 6) {
            dates.push(cursor.toISOString().slice(0, 10));
        }
        cursor.setUTCDate(cursor.getUTCDate() - 1);
    }
    return dates.reverse();
}

// Both intervals share a completed 15-minute boundary, with 1 minute grace.
function getSessionEnd(date, now) {
    const start = Date.parse(`${date}T09:15:00+05:30`);
    const close = Date.parse(`${date}T15:30:00+05:30`);
    const duration = 15 * MINUTE;
    const completed = Math.max(0, Math.floor((now - MINUTE - start) / duration));
    return Math.min(close, start + completed * duration);
}

// Reuse only full, validated earlier sessions from the last successful report.
function cachedSession(previous, date) {
    if (previous?.instrument !== 'NIFTY 50' ||
        !Array.isArray(previous.sessions) || !previous.sessions.includes(date)) return null;
    const start = Date.parse(`${date}T09:15:00+05:30`) / 1000;
    const end = Date.parse(`${date}T15:30:00+05:30`) / 1000;
    const session = {};
    for (const [interval, minutes] of Object.entries(INTERVALS)) {
        const raw = previous.candles?.[interval];
        if (!Array.isArray(raw)) return null;
        const bars = raw.filter(c => c && c.timestamp >= start && c.timestamp < end)
            .sort((a,b) => a.timestamp - b.timestamp);
        if (bars.length !== (end - start) / (minutes * 60) || !bars.every((c,i) =>
            [c.timestamp,c.open,c.high,c.low,c.close,c.volume].every(Number.isFinite) &&
            c.timestamp === start + i * minutes * 60 && c.low > 0 && c.volume >= 0 &&
            c.high >= Math.max(c.open,c.close) && c.low <= Math.min(c.open,c.close))) return null;
        session[interval] = bars;
    }
    const a = session['5minute'], b = session['15minute'];
    if (a[0].open !== b[0].open || a.at(-1).close !== b.at(-1).close ||
        Math.max(...a.map(c=>c.high)) !== Math.max(...b.map(c=>c.high)) ||
        Math.min(...a.map(c=>c.low)) !== Math.min(...b.map(c=>c.low))) return null;
    return session;
}

test('Fetch multiple Nifty trading sessions', async ({ request }) => {
    test.setTimeout(360000);
    const token = process.env.INDSTOCKS_TOKEN;
    expect(token, 'Access token is missing').toBeTruthy();
    const scripCode = 'NIDX_40000001';
    const runStartedAt = Date.now();
    const tradingDates = getRecentTradingDates(8, runStartedAt);
    const intervals = Object.keys(INTERVALS);
    const reportDir = path.join(__dirname, '..', 'reports');
    const outputPath = path.join(reportDir, 'nifty-historical-multisession.json');
    let previous = null;
    const forceRefresh = process.env.NIFTY_REFRESH_HISTORY === '1';
    if (!forceRefresh) {
        try { previous = JSON.parse(fs.readFileSync(outputPath, 'utf8')); }
        catch { console.log('No usable history cache; fetching from API.'); }
    }
    const report = {
        instrument: 'NIFTY 50',
        tradingDate: null,
        runStartedAt: new Date(runStartedAt).toISOString(),
        retrievedAt: null,
        requestedDates: tradingDates,
        requestedLatestDate: tradingDates.at(-1),
        sessionEndExclusive: null,
        sessionComplete: null,
        sessions: [],
        skippedDates: [],
        cache: { reusedDates: [], fetchedDates: [], historicalWindowRequests: 0,
            sourceByDate: {}, forceRefresh },
        candles: { '5minute': [], '15minute': [] }
    };
    console.log('Requested dates:', tradingDates);

    for (const date of tradingDates) {
        let session = {};
        const startTime = Date.parse(`${date}T09:15:00+05:30`);
        const endTime = getSessionEnd(date, runStartedAt);
        const marketClose = Date.parse(`${date}T15:30:00+05:30`);
        expect(endTime, `No completed candles: ${date}`).toBeGreaterThan(startTime);
        console.log(`\nFetching date: ${date}`);
        console.log('Cutoff (IST):', new Date(endTime).toLocaleString('en-IN', {
            timeZone: 'Asia/Kolkata', hour12: false
        }));

        // Always fetch the latest requested date, including partial sessions.
        // Never cache an empty date: it may be a provider outage rather than a holiday.
        const cached = date !== tradingDates.at(-1) && endTime === marketClose
            ? cachedSession(previous, date) : null;
        if (cached) {
            session = cached;
            report.cache.reusedDates.push(date);
            report.cache.sourceByDate[date] = { source: 'CACHE',
                originalRetrievedAt: previous.cache?.sourceByDate?.[date]?.originalRetrievedAt ??
                    (previous.cache ? null : previous.retrievedAt ?? null) };
            console.log(`CACHE HIT: ${date}`);
        } else {
        report.cache.fetchedDates.push(date);
        for (const interval of intervals) {
            report.cache.historicalWindowRequests++;
            const response = await getWithRetry(
                request,
                `https://api.indstocks.com/market/historical/${interval}`,
                {
                    headers: { Authorization: token, Accept: 'application/json' },
                    params: {
                        'scrip-codes': scripCode,
                        start_time: startTime,
                        end_time: endTime
                    },
                    timeout: 15000
                }
            );
            let body;
            try {
                expect(response.status(),
                    `Historical API failed: ${date} ${interval}. Retry-After: ${response.headers()['retry-after'] || 'Not provided'}`
                ).toBe(200);
                body = await response.json();
            } finally {
                await response.dispose();
            }
            expect(body.success, `API unsuccessful: ${date} ${interval}`).toBe(true);
            const error = body.errors?.[scripCode];
            if (error) {
                console.log('Instrument error:', error);
                expect(error.error_code).toBe('DATA_NOT_AVAILABLE');
            }
            const raw = body.data?.[scripCode]?.candles ?? [];
            expect(Array.isArray(raw)).toBe(true);
            for (const c of raw) {
                expect(Number.isFinite(c.ts), `Invalid raw timestamp: ${date} ${interval}`).toBe(true);
            }
            const candles = raw
                .filter(c => c.ts * 1000 >= startTime && c.ts * 1000 < endTime)
                .sort((a, b) => a.ts - b.ts)
                .map(c => ({
                    timestamp: c.ts,
                    time: new Date(c.ts * 1000).toLocaleString('en-IN', {
                        timeZone: 'Asia/Kolkata', hour12: false
                    }),
                    open: c.o, high: c.h, low: c.l, close: c.c, volume: c.v
                }));
            for (const c of candles) {
                expect([c.timestamp, c.open, c.high, c.low, c.close, c.volume]
                    .every(Number.isFinite)).toBe(true);
                expect(c.low).toBeGreaterThan(0);
                expect(c.high).toBeGreaterThanOrEqual(Math.max(c.open, c.close));
                expect(c.low).toBeLessThanOrEqual(Math.min(c.open, c.close));
                expect(c.volume).toBeGreaterThanOrEqual(0);
            }
            session[interval] = candles;
            console.log(`${interval} | Candles: ${candles.length}`);
        }

        report.cache.sourceByDate[date] = { source: 'API', originalRetrievedAt: new Date().toISOString() };
        }

        if (intervals.every(i => session[i].length === 0)) {
            report.skippedDates.push(date);
            console.warn(`No data for ${date}; holiday or provider issue (not verified)`);
            continue;
        }
        for (const interval of intervals) {
            const minutes = INTERVALS[interval];
            const expectedCount = (endTime - startTime) / (minutes * MINUTE);
            const candles = session[interval];
            expect(candles.length, `Incomplete data: ${date} ${interval}`).toBe(expectedCount);
            // Exact timestamp sequence detects duplicates and gaps.
            candles.forEach((c, index) => {
                expect(c.timestamp, `Invalid timestamp: ${date} ${interval}, candle ${index}`)
                    .toBe(startTime / 1000 + index * minutes * 60);
            });
            report.candles[interval].push(...candles);
        }
        report.sessions.push(date);
        report.sessionEndExclusive = new Date(endTime).toISOString();
        report.sessionComplete = endTime === marketClose;
        console.log(`Session validated: ${date} | ${report.sessionComplete ? 'COMPLETE' : 'PARTIAL'}`);
    }

    expect(report.sessions.length, 'No historical trading sessions available').toBeGreaterThan(0);
    report.tradingDate = report.sessions.at(-1);
    report.latestRequestedSessionAvailable = report.tradingDate === report.requestedLatestDate;
    if (!report.latestRequestedSessionAvailable) {
        console.warn('Latest requested session has no data. Report uses the last available session.');
    }
    expect(report.candles['15minute'].length, 'Insufficient historical candles').toBeGreaterThanOrEqual(100);
    report.retrievedAt = new Date().toISOString();
    console.log('\n===== MULTI-SESSION SUMMARY =====');
    console.log('Available sessions:', report.sessions);
    console.log('Skipped dates:', report.skippedDates);
    console.log('Latest available trading date:', report.tradingDate);
    console.log('Session cutoff:', report.sessionEndExclusive);
    console.log('Session complete:', report.sessionComplete);
    console.table(intervals.map(interval => ({
        interval,
        tradingSessions: report.sessions.length,
        totalCandles: report.candles[interval].length,
        firstCandle: report.candles[interval][0]?.time,
        lastCandle: report.candles[interval].at(-1)?.time
    })));
    console.log('Cached sessions:', report.cache.reusedDates);
    console.log('API dates:', report.cache.fetchedDates);
    console.log('Historical window requests (excluding retries):', report.cache.historicalWindowRequests);
    fs.mkdirSync(reportDir, { recursive: true });
    const temp = `${outputPath}.${process.pid}.tmp`;
    try {
        fs.writeFileSync(temp, JSON.stringify(report, null, 2));
        fs.renameSync(temp, outputPath);
    } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
    console.log('\nReport saved:', outputPath);
});
