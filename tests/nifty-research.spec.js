const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const BASE = 'https://api.indstocks.com';
const round = value => value == null ? null : Number(value.toFixed(2));

// Same retry policy as the historical test. No whole-test retries required.
async function getJson(request, endpoint, token, params) {
    const maxRetries = 3;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        await delay(2000);
        const response = await request.get(`${BASE}${endpoint}`, {
            headers: { Authorization: token, Accept: 'application/json' },
            params, timeout: 15000, failOnStatusCode: false
        });
        let waitMs = 5000 * (2 ** attempt);
        try {
            if (response.status() === 429 && attempt < maxRetries) {
                const retryAfter = response.headers()['retry-after'];
                if (retryAfter) {
                    const seconds = Number(retryAfter);
                    const serverWait = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - Date.now();
                    if (Number.isFinite(serverWait)) waitMs = Math.max(waitMs, serverWait);
                }
                if (waitMs <= 60000) {
                    console.log(`HTTP 429: Retry ${attempt + 1}/${maxRetries} in ${waitMs / 1000}s`);
                } else {
                    throw new Error(`HTTP 429: ${endpoint}; server retry delay exceeds 60s`);
                }
            } else {
                expect(response.status(), `API request failed: ${endpoint}`).toBe(200);
                return await response.json();
            }
        } finally {
            await response.dispose();
        }
        await delay(waitMs);
    }
}

test('Generate combined Nifty research report', async ({ request }) => {
    test.setTimeout(360000);
    const reportDir = path.join(__dirname, '..', 'reports');
    const technicalPath = path.join(reportDir, 'nifty-technical.json');
    expect(fs.existsSync(technicalPath), 'Technical report missing').toBe(true);
    const technical = JSON.parse(fs.readFileSync(technicalPath, 'utf8'));
    const fiveMin = technical.analysis['5minute'];
    const fifteenMin = technical.analysis['15minute'];
    expect(fiveMin).toBeTruthy();
    expect(fifteenMin).toBeTruthy();
    expect(Number.isFinite(Date.parse(technical.sessionEndExclusive)), 'Run upgraded history and technical tests first').toBe(true);
    const token = process.env.INDSTOCKS_TOKEN;
    expect(token, 'Access token is missing').toBeTruthy();

    // Discover current expiries from INDstocks; optionally override via environment variable.
    const expiryBody = await getJson(request, '/market/instruments/expiries', token, {
        underlying: 'NIFTY', segment: 'DERIVATIVE'
    });
    expect(expiryBody.status).toBe('success');
    expect(Array.isArray(expiryBody.data)).toBe(true);
    const nowIST = new Date(Date.now() + 330 * 60000);
    const today = nowIST.toISOString().slice(0, 10);
    const marketClosed = nowIST.getUTCHours() * 60 + nowIST.getUTCMinutes() >= 15 * 60 + 30;
    const availableExpiries = expiryBody.data
        .filter(date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date))
        .filter(date => marketClosed ? date > today : date >= today)
        .sort();
    expect(availableExpiries.length, 'No upcoming expiry dates available').toBeGreaterThan(0);
    const expiry = process.env.NIFTY_EXPIRY || availableExpiries[0];
    expect(availableExpiries, 'Selected expiry is not available').toContain(expiry);
    console.log('Available expiries:', availableExpiries);
    console.log('Automatically selected expiry:', expiry);

    const body = await getJson(request, '/market/option-chain', token, {
        exchange: 'NSE', segment: 'INDEX', 'underlying-scrip': '40000001', expiry, strike_count: 10
    });
    const retrievedAt = new Date().toISOString();
    expect(body.status).toBe('success');
    expect(body.data.expiry).toBe(expiry);
    const data = body.data;
    const spot = data.underlying_ltp;
    expect(Number.isFinite(spot)).toBe(true);
    expect(spot).toBeGreaterThan(0);
    const strikes = Object.entries(data.strikes).map(([strike, option]) => ({
        strike: Number(strike),
        callOI: option.ce.oi, putOI: option.pe.oi,
        callPremium: option.ce.last_price, putPremium: option.pe.last_price,
        callIV: option.ce.iv, putIV: option.pe.iv,
        // Provider-reported previous_oi baseline is not verified.
        callOIChange: Number.isFinite(option.ce.previous_oi) ? option.ce.oi - option.ce.previous_oi : null,
        putOIChange: Number.isFinite(option.pe.previous_oi) ? option.pe.oi - option.pe.previous_oi : null
    })).sort((a, b) => a.strike - b.strike);
    expect(strikes.length).toBeGreaterThan(0);
    expect(new Set(strikes.map(s => s.strike)).size).toBe(strikes.length);
    let totalCallOI = 0, totalPutOI = 0;
    for (const s of strikes) {
        expect([s.strike, s.callOI, s.putOI].every(Number.isFinite)).toBe(true);
        expect(s.callOI).toBeGreaterThanOrEqual(0);
        expect(s.putOI).toBeGreaterThanOrEqual(0);
        totalCallOI += s.callOI;
        totalPutOI += s.putOI;
    }
    expect(totalCallOI).toBeGreaterThan(0);
    const pcr = totalPutOI / totalCallOI;
    const atm = strikes.reduce((nearest, current) =>
        Math.abs(current.strike - spot) < Math.abs(nearest.strike - spot) ? current : nearest);
    const topCallOI = [...strikes].sort((a, b) => b.callOI - a.callOI).slice(0, 3)
        .map(s => ({ strike: s.strike, oi: s.callOI, oiChange: s.callOIChange }));
    const topPutOI = [...strikes].sort((a, b) => b.putOI - a.putOI).slice(0, 3)
        .map(s => ({ strike: s.strike, oi: s.putOI, oiChange: s.putOIChange }));
    const technicalTrend = fiveMin.trend === fifteenMin.trend ? fiveMin.trend : 'MIXED';
    const report = {
        instrument: 'NIFTY 50',
        generatedAt: new Date().toISOString(),
        dataQuality: {
            technicalTradingDate: technical.tradingDate,
            technicalThrough: technical.sessionEndExclusive,
            technicalSessionComplete: technical.sessionComplete,
            requestedLatestDate: technical.requestedLatestDate,
            latestRequestedSessionAvailable: technical.latestRequestedSessionAvailable,
            optionChainRetrievedAt: retrievedAt,
            optionChainExchangeTimestamp: null,
            freshness: 'UNVERIFIED', timeAlignment: 'UNVERIFIED',
            previousOiBaseline: 'UNVERIFIED'
        },
        market: { reportedSpot: spot, technicalClose: fiveMin.close, expiry, atmStrike: atm.strike },
        technicalAnalysis: { trend: technicalTrend, fiveMinute: fiveMin, fifteenMinute: fifteenMin },
        derivatives: {
            strikeCount: strikes.length,
            lowestStrike: strikes[0].strike, highestStrike: strikes.at(-1).strike,
            totalCallOI, totalPutOI, rangePCR: round(pcr),
            atmCallPremium: atm.callPremium, atmPutPremium: atm.putPremium,
            atmCallIV: atm.callIV, atmPutIV: atm.putIV,
            topCallOI, topPutOI, strikeWiseData: strikes
        }
    };
    console.log('\n===== NIFTY MARKET RESEARCH =====');
    console.log('Technical trading date:', technical.tradingDate);
    console.log('Technical through (IST):', new Date(technical.sessionEndExclusive).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }));
    console.log('Technical session complete:', technical.sessionComplete);
    if (technical.latestRequestedSessionAvailable === false) console.warn('Technical data uses an earlier available session.');
    console.log('Option chain retrieved:', new Date(retrievedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }));
    console.log('Reported Nifty spot:', spot);
    console.log('Expiry:', expiry);
    console.log('ATM strike:', atm.strike);
    console.log('Technical trend:', technicalTrend);
    console.log('Data freshness: UNVERIFIED');
    console.log('\n===== TECHNICAL ANALYSIS =====');
    console.table([fiveMin, fifteenMin]);
    console.log('\n===== OPTION CHAIN SUMMARY =====');
    console.table([{ totalCallOI, totalPutOI, rangePCR: round(pcr), atmStrike: atm.strike, atmCallPremium: atm.callPremium, atmPutPremium: atm.putPremium }]);
    console.log('\n===== TOP 3 CALL OI ====='); console.table(topCallOI);
    console.log('\n===== TOP 3 PUT OI ====='); console.table(topPutOI);
    console.log('\n===== STRIKE-WISE ANALYSIS ====='); console.table(strikes);
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const outputPath = path.join(reportDir, `nifty-research-${timestamp}.json`);
    fs.writeFileSync(outputPath, JSON.stringify(report, null, 2));
    console.log('\nResearch report saved:', outputPath);
});
