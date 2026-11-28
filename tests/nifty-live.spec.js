
const { test, expect } = require('@playwright/test');

test('Fetch Nifty live option chain', async ({ request }) => {

    const token = process.env.INDSTOCKS_TOKEN;

    expect(token, 'Access token is missing').toBeTruthy();

    const response = await request.get(
        'https://api.indstocks.com/market/option-chain',
        {
            headers: {
                Authorization: token,
                Accept: 'application/json'
            },
            params: {
                exchange: 'NSE',
                segment: 'INDEX',
                'underlying-scrip': '40000001',
                expiry: '2026-12-01',
                strike_count: 10
            }
        }
    );

    expect(response.status()).toBe(200);

    const body = await response.json();

    expect(body.status).toBe('success');
    expect(body.data.expiry).toBe('2026-12-01');

    const data = body.data;

    const nifty = data.underlying_ltp;
    const strikes = data.strikes;

    let callOI = 0;
    let putOI = 0;

    for (const strike of Object.values(strikes)) {
        callOI += strike.ce.oi;
        putOI += strike.pe.oi;
    }

    expect(callOI).toBeGreaterThan(0);

    const pcr = putOI / callOI;

    const myOption = strikes['25550'].ce;
    const premium = myOption.last_price;

    const quantity = 2 * 65;
    const entryPrice = 198;
    const previousLoss = 8251;

    const runningPnL = (premium - entryPrice) * quantity;
    const totalPnL = runningPnL - previousLoss;

    console.log('\n===== NIFTY RESEARCH REPORT =====');

    console.log('Retrieved at:',
        new Date().toLocaleString('en-IN', {
            timeZone: 'Asia/Kolkata'
        })
    );

    console.log('Nifty Spot:', nifty);
    console.log('Expiry:', data.expiry);
    console.log('Call OI:', callOI);
    console.log('Put OI:', putOI);
    console.log('Range PCR:', pcr.toFixed(2));

    console.log('\n===== POSITION TRACKER =====');

    console.log('Strike: 25550 CE');
    console.log('Current Premium:', premium);
    console.log('Delta:', myOption.greeks.delta);
    console.log('Theta:', myOption.greeks.theta);
    console.log('IV:', myOption.iv);
    console.log('Running P&L:', runningPnL.toFixed(2));
    console.log('Total P&L:', totalPnL.toFixed(2));

    console.log('Data freshness: Unverified');
});
