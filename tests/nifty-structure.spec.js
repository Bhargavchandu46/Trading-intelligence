
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');

// ==========================================
// MARKET STRUCTURE ENGINE
// ==========================================

function analyzeStructure(candles, strength = 2) {

    const swingHighs = [];
    const swingLows = [];
    const events = [];

    let activeHigh = null;
    let activeLow = null;

    let structure = 'UNDEFINED';

    for (let i = 1; i < candles.length; i++) {

        const current = candles[i];
        const previous = candles[i - 1];

        // Detect bullish structural break

        if (
            activeHigh &&
            !activeHigh.broken &&
            previous.close <= activeHigh.price &&
            current.close > activeHigh.price
        ) {

            const event =
                structure === 'BEARISH'
                    ? 'BULLISH CHoCH'
                    : structure === 'BULLISH'
                        ? 'BULLISH BOS'
                        : 'INITIAL BULLISH BREAK';

            events.push({
                timestamp: current.timestamp,
                time: current.time,
                event,
                brokenLevel: activeHigh.price,
                close: current.close
            });

            activeHigh.broken = true;
            structure = 'BULLISH';
        }

        // Detect bearish structural break

        if (
            activeLow &&
            !activeLow.broken &&
            previous.close >= activeLow.price &&
            current.close < activeLow.price
        ) {

            const event =
                structure === 'BULLISH'
                    ? 'BEARISH CHoCH'
                    : structure === 'BEARISH'
                        ? 'BEARISH BOS'
                        : 'INITIAL BEARISH BREAK';

            events.push({
                timestamp: current.timestamp,
                time: current.time,
                event,
                brokenLevel: activeLow.price,
                close: current.close
            });

            activeLow.broken = true;
            structure = 'BEARISH';
        }

        // A swing is confirmed only after
        // the required subsequent candles close.

        if (i < strength * 2) continue;

        const pivotIndex = i - strength;
        const pivot = candles[pivotIndex];

        const neighbours = candles

            .slice(
                pivotIndex - strength,
                pivotIndex + strength + 1
            )

            .filter((_, index) => index !== strength);

        // Identify swing highs

        if (
            neighbours.every(
                c => pivot.high > c.high
            )
        ) {

            const previousHigh = swingHighs.at(-1);

            let type = 'HIGH';

            if (previousHigh) {

                type = pivot.high > previousHigh.price
                    ? 'HH'
                    : pivot.high < previousHigh.price
                        ? 'LH'
                        : 'EH';
            }

            activeHigh = {
                timestamp: pivot.timestamp,
                time: pivot.time,
                confirmedAt: current.timestamp,
                price: pivot.high,
                type,
                broken: false
            };

            swingHighs.push(activeHigh);
        }

        // Identify swing lows

        if (
            neighbours.every(
                c => pivot.low < c.low
            )
        ) {

            const previousLow = swingLows.at(-1);

            let type = 'LOW';

            if (previousLow) {

                type = pivot.low > previousLow.price
                    ? 'HL'
                    : pivot.low < previousLow.price
                        ? 'LL'
                        : 'EL';
            }

            activeLow = {
                timestamp: pivot.timestamp,
                time: pivot.time,
                confirmedAt: current.timestamp,
                price: pivot.low,
                type,
                broken: false
            };

            swingLows.push(activeLow);
        }

        // Establish initial market structure

        if (structure === 'UNDEFINED') {

            const lastHigh = swingHighs.at(-1);
            const lastLow = swingLows.at(-1);

            if (
                lastHigh?.type === 'HH' &&
                lastLow?.type === 'HL'
            ) {

                structure = 'BULLISH';

            } else if (
                lastHigh?.type === 'LH' &&
                lastLow?.type === 'LL'
            ) {

                structure = 'BEARISH';
            }
        }
    }

    return {
        structure,
        swingHighs,
        swingLows,
        events
    };
}

// ==========================================
// MAIN MARKET STRUCTURE TEST
// ==========================================

test('Analyze Nifty market structure', async () => {

    const reportDir = path.join(
        process.cwd(),
        'reports'
    );

    const inputPath = path.join(
        reportDir,
        'nifty-historical-multisession.json'
    );

    expect(
        fs.existsSync(inputPath),
        'Historical report missing'
    ).toBe(true);

    const historical = JSON.parse(
        fs.readFileSync(inputPath, 'utf8')
    );

    const tradingDate = historical.tradingDate;

    const previousDate = historical.sessions

        .filter(date => date < tradingDate)
        .sort()
        .at(-1);

    expect(previousDate).toBeTruthy();

    const sessionStart = new Date(
        `${tradingDate}T09:15:00+05:30`
    ).getTime() / 1000;

    const sessionEnd = Date.parse(
        historical.sessionEndExclusive
    ) / 1000;

    const previousStart = new Date(
        `${previousDate}T09:15:00+05:30`
    ).getTime() / 1000;

    const previousEnd = new Date(
        `${previousDate}T15:30:00+05:30`
    ).getTime() / 1000;

    expect(Number.isFinite(sessionEnd)).toBe(true);
    expect(sessionEnd).toBeGreaterThan(sessionStart);

    const report = {
        instrument: 'NIFTY 50',
        tradingDate,
        previousTradingDate: previousDate,
        generatedAt: new Date().toISOString(),
        technicalThrough: historical.sessionEndExclusive,
        sessionComplete: historical.sessionComplete,
        swingStrength: 2,
        analysis: {}
    };

    // ==========================================
    // ANALYZE BOTH TIME FRAMES
    // ==========================================

    for (const interval of ['5minute', '15minute']) {

        const rawCandles = historical.candles[interval];

        expect(Array.isArray(rawCandles)).toBe(true);

        const candles = [...rawCandles]

            .filter(c => c.timestamp < sessionEnd)

            .sort((a, b) =>
                a.timestamp - b.timestamp
            );

        expect(candles.length).toBeGreaterThan(4);

        // Validate OHLC data

        for (const candle of candles) {

            expect([
                candle.timestamp,
                candle.open,
                candle.high,
                candle.low,
                candle.close
            ].every(Number.isFinite)).toBe(true);

            expect(candle.high).toBeGreaterThanOrEqual(
                Math.max(candle.open, candle.close)
            );

            expect(candle.low).toBeLessThanOrEqual(
                Math.min(candle.open, candle.close)
            );
        }

        expect(
            new Set(candles.map(c => c.timestamp)).size
        ).toBe(candles.length);

        // Current trading session

        const sessionCandles = candles.filter(c =>

            c.timestamp >= sessionStart &&
            c.timestamp < sessionEnd
        );

        // Previous trading session

        const previousCandles = candles.filter(c =>

            c.timestamp >= previousStart &&
            c.timestamp < previousEnd
        );

        const intervalMinutes =
            interval === '5minute' ? 5 : 15;

        expect(sessionCandles.length).toBe(
            (sessionEnd - sessionStart) /
            (intervalMinutes * 60)
        );

        expect(previousCandles.length).toBe(
            interval === '5minute' ? 75 : 25
        );

        expect(sessionCandles.length).toBeGreaterThan(0);

        const latestClose =
            sessionCandles.at(-1).close;

        // ==========================================
        // PREVIOUS DAY REFERENCE LEVELS
        // ==========================================

        const previousDayHigh = Math.max(
            ...previousCandles.map(c => c.high)
        );

        const previousDayLow = Math.min(
            ...previousCandles.map(c => c.low)
        );

        const previousDayClose =
            previousCandles.at(-1).close;

        let previousDayRangePosition = 'INSIDE RANGE';

        if (latestClose > previousDayHigh) {

            previousDayRangePosition = 'ABOVE PDH';

        } else if (latestClose < previousDayLow) {

            previousDayRangePosition = 'BELOW PDL';
        }

        // ==========================================
        // FIRST 15-MINUTE OPENING RANGE
        // ==========================================

        const openingRangeEnd =
            sessionStart + 15 * 60;

        const openingCandles = sessionCandles.filter(c =>
            c.timestamp < openingRangeEnd
        );

        const openingRangeReady =
            sessionEnd >= openingRangeEnd &&
            openingCandles.length ===
                (interval === '5minute' ? 3 : 1);

        const openingRangeHigh = openingRangeReady
            ? Math.max(...openingCandles.map(c => c.high))
            : null;

        const openingRangeLow = openingRangeReady
            ? Math.min(...openingCandles.map(c => c.low))
            : null;

        let openingRangePosition = 'NOT AVAILABLE';

        if (openingRangeReady) {

            openingRangePosition = 'INSIDE RANGE';

            if (latestClose > openingRangeHigh) {

                openingRangePosition = 'ABOVE RANGE';

            } else if (latestClose < openingRangeLow) {

                openingRangePosition = 'BELOW RANGE';
            }
        }

        // ==========================================
        // MARKET STRUCTURE CALCULATION
        // ==========================================

        const structure = analyzeStructure(candles);

        // Display structural events from today's session

        const sessionEvents = structure.events.filter(e =>

            e.timestamp >= sessionStart &&
            e.timestamp < sessionEnd
        );

        const latestSwingHigh =
            structure.swingHighs.at(-1);

        const latestSwingLow =
            structure.swingLows.at(-1);

        const swingHighs = structure.swingHighs.filter(s =>
            s.timestamp >= sessionStart
        );

        const swingLows = structure.swingLows.filter(s =>
            s.timestamp >= sessionStart
        );

        const swingCount = type =>
            [...swingHighs, ...swingLows]
                .filter(s => s.type === type).length;

        const latestEvent = sessionEvents.at(-1);

        // Validate directional breaks

        for (const event of sessionEvents) {

            if (event.event.includes('BULLISH')) {

                expect(event.close)
                    .toBeGreaterThan(event.brokenLevel);

            } else {

                expect(event.close)
                    .toBeLessThan(event.brokenLevel);
            }
        }

        const summary = {

            interval,

            close: latestClose,

            structure: structure.structure,

            latestEvent: latestEvent?.event ?? null,

            latestBrokenLevel:
                latestEvent?.brokenLevel ?? null,

            previousDayHigh,

            previousDayLow,

            previousDayClose,

            previousDayRangePosition,

            openingRangeHigh,

            openingRangeLow,

            openingRangePosition,

            latestSwingHigh:
                latestSwingHigh?.price ?? null,

            latestSwingLow:
                latestSwingLow?.price ?? null,

            higherHighs: swingCount('HH'),

            higherLows: swingCount('HL'),

            lowerHighs: swingCount('LH'),

            lowerLows: swingCount('LL'),

            bullishBOS: sessionEvents.filter(e =>
                e.event === 'BULLISH BOS'
            ).length,

            bearishBOS: sessionEvents.filter(e =>
                e.event === 'BEARISH BOS'
            ).length,

            bullishCHoCH: sessionEvents.filter(e =>
                e.event === 'BULLISH CHoCH'
            ).length,

            bearishCHoCH: sessionEvents.filter(e =>
                e.event === 'BEARISH CHoCH'
            ).length
        };

        report.analysis[interval] = {
            ...summary,
            swingHighs,
            swingLows,
            events: sessionEvents
        };

        console.log(
            `\n===== ${interval} MARKET STRUCTURE =====`
        );

        console.table([summary]);

        console.log('\n===== STRUCTURAL EVENTS =====');

        console.table(sessionEvents);
    }

    // ==========================================
    // MULTI-TIME-FRAME VALIDATION
    // ==========================================

    const fiveMin = report.analysis['5minute'];
    const fifteenMin = report.analysis['15minute'];

    expect(fiveMin.close)
        .toBe(fifteenMin.close);

    expect(fiveMin.previousDayHigh)
        .toBe(fifteenMin.previousDayHigh);

    expect(fiveMin.previousDayLow)
        .toBe(fifteenMin.previousDayLow);

    expect(fiveMin.openingRangeHigh)
        .toBe(fifteenMin.openingRangeHigh);

    expect(fiveMin.openingRangeLow)
        .toBe(fifteenMin.openingRangeLow);

    report.overallStructure =

        fiveMin.structure === fifteenMin.structure

            ? fiveMin.structure
            : 'MIXED';

    console.log('\n===== STRUCTURE SUMMARY =====');

    console.log('Trading date:', tradingDate);

    console.log('Previous session:', previousDate);

    console.log(
        'Overall structure:',
        report.overallStructure
    );

    // ==========================================
    // SAVE MARKET STRUCTURE REPORT
    // ==========================================

    const outputPath = path.join(
        reportDir,
        'nifty-structure.json'
    );

    fs.writeFileSync(
        outputPath,
        JSON.stringify(report, null, 2)
    );

    console.log(
        '\nStructure report saved:',
        outputPath
    );
});
