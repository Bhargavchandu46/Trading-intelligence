
const { test, expect } = require('@playwright/test');

test('Identify supported historical instruments', async ({ request }) => {

    test.setTimeout(90000);

    const token = process.env.INDSTOCKS_TOKEN;

    expect(token, 'Access token is missing').toBeTruthy();

    const startTime = new Date(
        '2026-11-27T09:15:00+05:30'
    ).getTime();

    const endTime = new Date(
        '2026-11-27T15:30:00+05:30'
    ).getTime();

    const instruments = [
        { name: 'Equity control - SBI', code: 'NSE_3045' },
        { name: 'Nifty 25550 CE', code: 'NFO_47812' },
        { name: 'Nifty Index - original', code: 'NSE_40000001' },
        { name: 'Nifty Index - alternative 1', code: 'NIDX_26000' },
        { name: 'Nifty Index - alternative 2', code: 'NIDX_40000001' }
    ];

    const results = [];

    for (const instrument of instruments) {

        const response = await request.get(
            'https://api.indstocks.com/market/historical/5minute',
            {
                headers: {
                    Authorization: token,
                    Accept: 'application/json'
                },
                params: {
                    'scrip-codes': instrument.code,
                    start_time: startTime,
                    end_time: endTime
                },
                timeout: 10000
            }
        );

        const raw = await response.text();

        let body;

        try {
            body = JSON.parse(raw);
        } catch {
            results.push({
                instrument: instrument.name,
                code: instrument.code,
                status: response.status(),
                candles: 0,
                result: 'Non-JSON response'
            });

            continue;
        }

        const candles =
            body.data?.[instrument.code]?.candles;

        const count = Array.isArray(candles)
            ? candles.length
            : 0;

        results.push({
            instrument: instrument.name,
            code: instrument.code,
            status: response.status(),
            candles: count,
            result: count > 0
                ? 'DATA AVAILABLE'
                : body.errors?.[instrument.code]?.error_code
                    || body.debug_info
                    || body.message
                    || 'NO DATA'
        });

        if (count > 0) {
            console.log('\nInstrument:', instrument.name);
            console.log('First candle:', candles[0]);
            console.log('Last candle:', candles.at(-1));
        }
    }

    console.log('\n===== DIAGNOSTIC RESULTS =====');

    console.table(results);

    expect(
        results.some(result => result.candles > 0),
        'None of the instruments returned historical data'
    ).toBe(true);
});
