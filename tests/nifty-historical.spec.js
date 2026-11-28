
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');

test('Fetch Nifty historical candles', async ({ request }) => {

    const token = process.env.INDSTOCKS_TOKEN;

    expect(token, 'Access token is missing').toBeTruthy();

    const scripCode = 'NIDX_40000001';
    
    const startTime = new Date(
        '2026-11-27T09:15:00+05:30'
    ).getTime();

    const endTime = new Date(
        '2026-11-27T15:30:00+05:30'
    ).getTime();

    const intervals = ['5minute', '15minute'];

    const report = {
        instrument: 'NIFTY 50',
        tradingDate: '2026-11-27',
        retrievedAt: new Date().toISOString(),
        candles: {}
    };

    for (const interval of intervals) {

        const response = await request.get(
            `https://api.indstocks.com/market/historical/${interval}`,
            {
                headers: {
                    Authorization: token,
                    Accept: 'application/json'
                },
                params: {
                    'scrip-codes': scripCode,
                    start_time: startTime,
                    end_time: endTime
                }
            }
        );

        console.log('\nInterval:', interval);
        console.log('Status code:', response.status());

        expect(response.status()).toBe(200);

        const body = await response.json();
        console.log('Full response:', JSON.stringify(body, null, 2));
        console.log('Available keys:', Object.keys(body.data || {}));
        console.log('Requested scrip:', scripCode);

        expect(body.success).toBe(true);

        const candles = body.data?.[scripCode]?.candles;

        expect(
            Array.isArray(candles),
            'Candle data missing'
        ).toBe(true);

        expect(candles.length).toBeGreaterThan(0);

        // Sort candles chronologically
        candles.sort((a, b) => a.ts - b.ts);

        // Validate each candle
        for (const candle of candles) {

            expect(candle.ts).toBeGreaterThan(0);
            expect(candle.o).toBeGreaterThan(0);
            expect(candle.c).toBeGreaterThan(0);

            expect(candle.h).toBeGreaterThanOrEqual(
                Math.max(candle.o, candle.c)
            );

            expect(candle.l).toBeLessThanOrEqual(
                Math.min(candle.o, candle.c)
            );

            expect(candle.v).toBeGreaterThanOrEqual(0);
        }

        const formattedCandles = candles.map(candle => ({
            timestamp: candle.ts,
            time: new Date(candle.ts * 1000)
                .toLocaleString('en-IN', {
                    timeZone: 'Asia/Kolkata',
                    hour12: false
                }),
            open: candle.o,
            high: candle.h,
            low: candle.l,
            close: candle.c,
            volume: candle.v
        }));

        report.candles[interval] = formattedCandles;

        console.log('Total candles:', candles.length);

        console.log('\nLatest 5 candles:');

        console.table(formattedCandles.slice(-5));

        const high = Math.max(
            ...candles.map(c => c.h)
        );

        const low = Math.min(
            ...candles.map(c => c.l)
        );

        console.log('Session Open:', candles[0].o);
        console.log('Session High:', high);
        console.log('Session Low:', low);
        console.log('Latest Close:', candles.at(-1).c);
    }

    // Save the retrieved data locally

    const reportDir = path.join(process.cwd(), 'reports');

    fs.mkdirSync(reportDir, { recursive: true });

    const filePath = path.join(
        reportDir,
        'nifty-historical.json'
    );

    fs.writeFileSync(
        filePath,
        JSON.stringify(report, null, 2)
    );

    console.log('\nReport saved:', filePath);
});
