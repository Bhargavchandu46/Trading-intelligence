const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const { ema, rsi, macd, atr, swingLevels } = require('../utils/indicators');

const INTERVALS = { '5minute': 5, '15minute': 15 };
const round = value => value == null ? null : Number(value.toFixed(2));

test('Generate Nifty technical analysis', async () => {
    const reportDir = path.join(__dirname, '..', 'reports');
    const filePath = path.join(reportDir, 'nifty-historical-multisession.json');
    expect(fs.existsSync(filePath), 'Multi-session historical report not found').toBe(true);
    const historical = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    expect(Array.isArray(historical.sessions)).toBe(true);
    expect(historical.sessions.at(-1)).toBe(historical.tradingDate);
    const sessionStart = Date.parse(`${historical.tradingDate}T09:15:00+05:30`) / 1000;
    const sessionEnd = Date.parse(historical.sessionEndExclusive) / 1000;
    const marketClose = Date.parse(`${historical.tradingDate}T15:30:00+05:30`) / 1000;
    expect(Number.isFinite(sessionEnd), 'Run the upgraded historical test first').toBe(true);
    expect(sessionEnd).toBeGreaterThan(sessionStart);
    expect(sessionEnd).toBeLessThanOrEqual(marketClose);
    expect((sessionEnd - sessionStart) % 900).toBe(0);
    expect(historical.sessionComplete).toBe(sessionEnd === marketClose);

    const report = {
        instrument: 'NIFTY 50',
        tradingDate: historical.tradingDate,
        historicalRetrievedAt: historical.retrievedAt,
        generatedAt: new Date().toISOString(),
        tradingSessions: historical.sessions.length,
        sessions: historical.sessions,
        skippedDates: historical.skippedDates ?? [],
        requestedLatestDate: historical.requestedLatestDate,
        latestRequestedSessionAvailable: historical.latestRequestedSessionAvailable,
        sessionEndExclusive: historical.sessionEndExclusive,
        sessionComplete: historical.sessionComplete,
        analysis: {}
    };

    for (const [interval, minutes] of Object.entries(INTERVALS)) {
        const raw = historical.candles[interval];
        expect(Array.isArray(raw), `Historical candles missing: ${interval}`).toBe(true);
        const candles = [...raw].sort((a, b) => a.timestamp - b.timestamp);
        expect(candles.length, `Insufficient history: ${interval}`).toBeGreaterThanOrEqual(100);
        for (const c of candles) {
            expect([c.timestamp, c.open, c.high, c.low, c.close].every(Number.isFinite)).toBe(true);
            expect(c.low).toBeGreaterThan(0);
            expect(c.high).toBeGreaterThanOrEqual(Math.max(c.open, c.close));
            expect(c.low).toBeLessThanOrEqual(Math.min(c.open, c.close));
        }
        expect(new Set(candles.map(c => c.timestamp)).size).toBe(candles.length);
        const sessionCandles = candles.filter(c => c.timestamp >= sessionStart && c.timestamp < sessionEnd);
        const expectedCount = (sessionEnd - sessionStart) / (minutes * 60);
        expect(sessionCandles.length, `Incomplete latest session: ${interval}`).toBe(expectedCount);
        sessionCandles.forEach((c, i) => expect(c.timestamp).toBe(sessionStart + i * minutes * 60));
        expect(candles.at(-1).timestamp, 'Historical data extends beyond target session')
            .toBe(sessionCandles.at(-1).timestamp);

        // Indicators use all sessions; intraday levels use only the latest session.
        const closes = candles.map(c => c.close);
        const latest = sessionCandles.at(-1).close;
        const ema9 = ema(closes, 9).at(-1);
        const ema21 = ema(closes, 21).at(-1);
        const ema50 = ema(closes, 50).at(-1);
        const rsi14 = rsi(closes, 14);
        const atr14 = atr(candles, 14);
        const macdValues = macd(closes);
        const swings = swingLevels(sessionCandles);
        const support = swings.lows.map(s => s.price).filter(p => p < latest).sort((a, b) => b - a)[0] ?? null;
        const resistance = swings.highs.map(s => s.price).filter(p => p > latest).sort((a, b) => a - b)[0] ?? null;
        let trend = 'SIDEWAYS / MIXED';
        if (latest < ema9 && ema9 < ema21) trend = 'BEARISH';
        else if (latest > ema9 && ema9 > ema21) trend = 'BULLISH';
        let emaAlignment = 'MIXED';
        if (ema9 > ema21 && ema21 > ema50) emaAlignment = 'BULLISH';
        else if (ema9 < ema21 && ema21 < ema50) emaAlignment = 'BEARISH';
        const sessionOpen = sessionCandles[0].open;
        const sessionHigh = Math.max(...sessionCandles.map(c => c.high));
        const sessionLow = Math.min(...sessionCandles.map(c => c.low));
        const sessionChange = latest - sessionOpen;
        expect([rsi14, atr14, ema9, ema21, ema50, macdValues?.macd,
            macdValues?.signal, macdValues?.histogram].every(Number.isFinite)).toBe(true);
        expect(rsi14).toBeGreaterThanOrEqual(0);
        expect(rsi14).toBeLessThanOrEqual(100);
        expect(atr14).toBeGreaterThanOrEqual(0);
        expect(macdValues.histogram).toBeCloseTo(macdValues.macd - macdValues.signal, 8);

        const analysis = {
            interval,
            tradingSessions: historical.sessions.length,
            candleCount: candles.length,
            sessionCandleCount: sessionCandles.length,
            close: latest,
            rsi14: round(rsi14), ema9: round(ema9), ema21: round(ema21), ema50: round(ema50),
            atr14: round(atr14), macd: round(macdValues.macd), signal: round(macdValues.signal),
            histogram: round(macdValues.histogram),
            sessionOpen, sessionHigh, sessionLow,
            sessionRange: round(sessionHigh - sessionLow),
            sessionChange: round(sessionChange),
            sessionChangePercent: round(sessionChange / sessionOpen * 100),
            swingSupport: support, swingResistance: resistance, trend, emaAlignment
        };
        report.analysis[interval] = analysis;
        console.log(`\n===== ${interval} TECHNICAL ANALYSIS =====`);
        console.table([analysis]);
    }
    const fiveMin = report.analysis['5minute'];
    const fifteenMin = report.analysis['15minute'];
    for (const field of ['close', 'sessionOpen', 'sessionHigh', 'sessionLow']) {
        expect(fiveMin[field], `Cross-timeframe mismatch: ${field}`).toBe(fifteenMin[field]);
    }
    report.overallTrend = fiveMin.trend === fifteenMin.trend ? fiveMin.trend : 'MIXED';
    console.log('\n===== MARKET SUMMARY =====');
    console.log('Trading date:', report.tradingDate);
    console.log('Technical through:', report.sessionEndExclusive);
    console.log('Session complete:', report.sessionComplete);
    console.log('Historical sessions:', report.tradingSessions);
    console.log('Skipped dates:', report.skippedDates);
    console.log('Nifty close:', fiveMin.close);
    console.log('Overall trend:', report.overallTrend);
    const outputPath = path.join(reportDir, 'nifty-technical.json');
    fs.writeFileSync(outputPath, JSON.stringify(report, null, 2));
    console.log('\nTechnical report saved:', outputPath);
});
