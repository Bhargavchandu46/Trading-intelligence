
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

// API retry and rate-limit handling
async function getJSON(request, url, params, token) {

    for (let attempt = 0; attempt <= 3; attempt++) {

        await delay(2000);

        const response = await request.get(url, {
            headers: {
                Authorization: token,
                Accept: 'application/json'
            },
            params,
            timeout: 15000,
            failOnStatusCode: false
        });

        try {

            if (response.status() === 429 && attempt < 3) {

                const retryAfter =
                    response.headers()['retry-after'];

                const seconds = Number(retryAfter);

                const serverWait = Number.isFinite(seconds)
                    ? seconds * 1000
                    : Date.parse(retryAfter) - Date.now();

                const waitMs = Math.max(
                    5000 * (2 ** attempt),
                    Number.isFinite(serverWait) ? serverWait : 0
                );

                if (waitMs > 60000) {
                    throw new Error(
                        'Rate-limit cooldown exceeds 60 seconds'
                    );
                }

                console.log(
                    `Rate limited. Retry in ${waitMs / 1000}s`
                );

                await delay(waitMs);
                continue;
            }

            expect(
                response.status(),
                `API failed: ${url}`
            ).toBe(200);

            return await response.json();

        } finally {

            await response.dispose();
        }
    }
}

test('Calculate Nifty futures VWAP', async ({ request }) => {

    test.setTimeout(180000);

    const token = process.env.INDSTOCKS_TOKEN;

    expect(token, 'Access token is missing').toBeTruthy();

    const reportDir = path.join(process.cwd(), 'reports');

    // 1. Read the latest historical session

    const historical = JSON.parse(
        fs.readFileSync(
            path.join(
                reportDir,
                'nifty-historical-multisession.json'
            ),
            'utf8'
        )
    );

    const tradingDate = historical.tradingDate;

    const startTime = new Date(
        `${tradingDate}T09:15:00+05:30`
    ).getTime();

    const endTime = Date.parse(
        historical.sessionEndExclusive
    );

    expect(Number.isFinite(startTime)).toBe(true);
    expect(Number.isFinite(endTime)).toBe(true);
    expect(endTime).toBeGreaterThan(startTime);

    // 2. Discover available Nifty futures contracts

    const contracts = await getJSON(
        request,
        'https://api.indstocks.com/market/instruments/search',
        {
            underlying: 'NIFTY',
            segment: 'DERIVATIVE',
            instrument_type: 'FUTIDX',
            page: 1,
            page_size: 100
        },
        token
    );

    expect(contracts.status).toBe('success');

    const instruments = contracts.data.instruments;

    expect(Array.isArray(instruments)).toBe(true);
    expect(instruments.length).toBeGreaterThan(0);

    expect(contracts.data.count)
        .toBeLessThanOrEqual(instruments.length);

    const today = new Date(
        Date.now() + 330 * 60 * 1000
    ).toISOString().slice(0, 10);

    const futures = instruments

        .filter(contract =>
            contract.expiry >= today &&
            contract.expiry >= tradingDate &&
            contract.option_type == null &&
            contract.strike_price == null
        )

        .sort((a, b) =>
            a.expiry.localeCompare(b.expiry)
        );

    expect(
        futures.length,
        'No eligible Nifty futures contract'
    ).toBeGreaterThan(0);

    console.log('\n===== AVAILABLE NIFTY FUTURES =====');

    console.table(futures);

    // Select the nearest currently listed monthly contract

    const contract = futures[0];

    expect(String(contract.security_id))
        .toMatch(/^\d+$/);

    const scripCode = `NFO_${contract.security_id}`;

    console.log('Selected contract:', contract.trading_symbol);
    console.log('Futures expiry:', contract.expiry);
    console.log('Scrip code:', scripCode);

    // 3. Retrieve futures historical candles

    const body = await getJSON(
        request,
        'https://api.indstocks.com/market/historical/5minute',
        {
            'scrip-codes': scripCode,
            start_time: startTime,
            end_time: endTime
        },
        token
    );

    expect(body.success).toBe(true);

    expect(
        body.errors?.[scripCode],
        'Futures instrument error'
    ).toBeUndefined();

    const rawCandles = body.data?.[scripCode]?.candles;

    expect(Array.isArray(rawCandles)).toBe(true);

    const candles = rawCandles

        .filter(c =>
            c.ts * 1000 >= startTime &&
            c.ts * 1000 < endTime
        )

        .sort((a, b) => a.ts - b.ts);

    const expectedCount =
        (endTime - startTime) / (5 * 60 * 1000);

    expect(
        candles.length,
        'Incomplete futures candle data'
    ).toBe(expectedCount);

    expect(candles.length).toBeGreaterThan(0);

    // 4. Calculate session VWAP

    let cumulativePriceVolume = 0;
    let cumulativeVolume = 0;

    const vwapHistory = [];

    for (let i = 0; i < candles.length; i++) {

        const candle = candles[i];

        expect([
            candle.ts,
            candle.o,
            candle.h,
            candle.l,
            candle.c,
            candle.v
        ].every(Number.isFinite)).toBe(true);

        expect(candle.ts).toBe(
            startTime / 1000 + i * 300
        );

        expect(candle.l).toBeGreaterThan(0);

        expect(candle.h).toBeGreaterThanOrEqual(
            Math.max(candle.o, candle.c)
        );

        expect(candle.l).toBeLessThanOrEqual(
            Math.min(candle.o, candle.c)
        );

        expect(candle.v).toBeGreaterThanOrEqual(0);

        const typicalPrice =
            (candle.h + candle.l + candle.c) / 3;

        cumulativePriceVolume +=
            typicalPrice * candle.v;

        cumulativeVolume += candle.v;

        const vwap = cumulativeVolume > 0
            ? cumulativePriceVolume / cumulativeVolume
            : null;

        vwapHistory.push({
            timestamp: candle.ts,

            time: new Date(candle.ts * 1000)
                .toLocaleString('en-IN', {
                    timeZone: 'Asia/Kolkata'
                }),

            close: candle.c,

            volume: candle.v,

            vwap: vwap === null
                ? null
                : Number(vwap.toFixed(2))
        });
    }

    expect(cumulativeVolume).toBeGreaterThan(0);

    const latestClose = candles.at(-1).c;

    const vwap =
        cumulativePriceVolume / cumulativeVolume;

    const distanceFromVWAP = latestClose - vwap;

    // 5. Generate futures research report

    const report = {

        instrument: 'NIFTY FUTURES',

        tradingDate,

        generatedAt: new Date().toISOString(),

        technicalThrough:
            historical.sessionEndExclusive,

        sessionComplete:
            historical.sessionComplete,

        contract: contract.trading_symbol,

        expiry: contract.expiry,

        scripCode,

        candleCount: candles.length,

        sessionOpen: candles[0].o,

        sessionHigh: Math.max(
            ...candles.map(c => c.h)
        ),

        sessionLow: Math.min(
            ...candles.map(c => c.l)
        ),

        futuresClose: latestClose,

        totalVolume: cumulativeVolume,

        vwap: Number(vwap.toFixed(2)),

        distanceFromVWAP: Number(
            distanceFromVWAP.toFixed(2)
        ),

        vwapPosition:
            latestClose > vwap
                ? 'ABOVE VWAP'
                : latestClose < vwap
                    ? 'BELOW VWAP'
                    : 'AT VWAP',

        calculationMethod:
            '5-minute OHLCV typical-price VWAP',

        freshness: 'UNVERIFIED',

        vwapHistory
    };

    console.log('\n===== NIFTY FUTURES ANALYSIS =====');

    const { vwapHistory: history, ...summary } = report;

    console.table([summary]);

    console.log('\n===== LATEST 5 VWAP OBSERVATIONS =====');

    console.table(history.slice(-5));

    // 6. Save report

    const outputPath = path.join(
        reportDir,
        'nifty-futures.json'
    );

    fs.writeFileSync(
        outputPath,
        JSON.stringify(report, null, 2)
    );

    console.log('\nFutures report saved:', outputPath);
});
