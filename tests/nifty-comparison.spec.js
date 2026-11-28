
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');

// Calculate difference between two numeric values

function difference(current, previous) {

    if (
        !Number.isFinite(current) ||
        !Number.isFinite(previous)
    ) {
        return null;
    }

    return Number(
        (current - previous).toFixed(4)
    );
}

// Calculate percentage change

function percentageChange(current, previous) {

    if (
        !Number.isFinite(current) ||
        !Number.isFinite(previous) ||
        previous === 0
    ) {
        return null;
    }

    return Number(
        (((current - previous) / previous) * 100)
            .toFixed(2)
    );
}

test('Compare Nifty research snapshots', async () => {

    const reportDir = path.join(
        process.cwd(),
        'reports'
    );

    expect(
        fs.existsSync(reportDir),
        'Reports folder not found'
    ).toBe(true);

    // ==========================================
    // LOAD EXISTING RESEARCH SNAPSHOTS
    // ==========================================

    const files = fs.readdirSync(reportDir)

        .filter(file =>
            file.startsWith('nifty-research-') &&
            file.endsWith('.json')
        );

    expect(
        files.length,
        'No research snapshots available'
    ).toBeGreaterThan(0);

    const snapshots = files

        .map(file => {

            const data = JSON.parse(
                fs.readFileSync(
                    path.join(reportDir, file),
                    'utf8'
                )
            );

            const retrievedAt = Date.parse(
                data.dataQuality?.optionChainRetrievedAt
            );

            expect(
                Number.isFinite(retrievedAt),
                `Invalid snapshot timestamp: ${file}`
            ).toBe(true);

            return {
                file,
                retrievedAt,
                data
            };
        })

        .sort((a, b) =>
            a.retrievedAt - b.retrievedAt
        );

    const current = snapshots.at(-1);

    // Find the previous snapshot with the same expiry

    const previous = snapshots

        .filter(snapshot =>

            snapshot.retrievedAt < current.retrievedAt &&

            snapshot.data.market.expiry ===
            current.data.market.expiry
        )

        .at(-1);

    const outputPath = path.join(
        reportDir,
        'nifty-comparison.json'
    );

    // Handle the first snapshot of a new expiry

    if (!previous) {

        const baseline = {
            status: 'BASELINE_ONLY',
            generatedAt: new Date().toISOString(),
            expiry: current.data.market.expiry,
            currentFile: current.file,
            message: 'No earlier matching-expiry snapshot'
        };

        fs.writeFileSync(
            outputPath,
            JSON.stringify(baseline, null, 2)
        );

        console.log(baseline.message);

        return;
    }

    const oldData = previous.data;
    const newData = current.data;

    expect(oldData.market.expiry)
        .toBe(newData.market.expiry);

    // ==========================================
    // COMPARE MATCHING STRIKES
    // ==========================================

    const oldStrikes =
        oldData.derivatives.strikeWiseData;

    const newStrikes =
        newData.derivatives.strikeWiseData;

    expect(Array.isArray(oldStrikes)).toBe(true);
    expect(Array.isArray(newStrikes)).toBe(true);

    const previousStrikeMap = new Map(

        oldStrikes.map(strike => [
            strike.strike,
            strike
        ])
    );

    expect(previousStrikeMap.size)
        .toBe(oldStrikes.length);

    expect(
        new Set(newStrikes.map(s => s.strike)).size
    ).toBe(newStrikes.length);

    const comparison = [];

    let oldCallOI = 0;
    let newCallOI = 0;
    let oldPutOI = 0;
    let newPutOI = 0;

    for (const strike of newStrikes) {

        const oldStrike =
            previousStrikeMap.get(strike.strike);

        if (!oldStrike) continue;

        expect([
            oldStrike.callOI,
            oldStrike.putOI,
            strike.callOI,
            strike.putOI
        ].every(value =>
            Number.isFinite(value) && value >= 0
        )).toBe(true);

        oldCallOI += oldStrike.callOI;
        newCallOI += strike.callOI;

        oldPutOI += oldStrike.putOI;
        newPutOI += strike.putOI;

        comparison.push({

            strike: strike.strike,

            callOI: strike.callOI,

            callOIChange: difference(
                strike.callOI,
                oldStrike.callOI
            ),

            callOIChangePercent: percentageChange(
                strike.callOI,
                oldStrike.callOI
            ),

            putOI: strike.putOI,

            putOIChange: difference(
                strike.putOI,
                oldStrike.putOI
            ),

            putOIChangePercent: percentageChange(
                strike.putOI,
                oldStrike.putOI
            ),

            callPremium: strike.callPremium,

            callPremiumChange: difference(
                strike.callPremium,
                oldStrike.callPremium
            ),

            callPremiumChangePercent: percentageChange(
                strike.callPremium,
                oldStrike.callPremium
            ),

            putPremium: strike.putPremium,

            putPremiumChange: difference(
                strike.putPremium,
                oldStrike.putPremium
            ),

            putPremiumChangePercent: percentageChange(
                strike.putPremium,
                oldStrike.putPremium
            ),

            callIVChange: difference(
                strike.callIV,
                oldStrike.callIV
            ),

            putIVChange: difference(
                strike.putIV,
                oldStrike.putIV
            )
        });
    }

    expect(
        comparison.length,
        'No matching strikes available'
    ).toBeGreaterThan(0);

    expect(oldCallOI).toBeGreaterThan(0);
    expect(newCallOI).toBeGreaterThan(0);

    // PCR calculated using identical strikes

    const previousPCR = oldPutOI / oldCallOI;
    const currentPCR = newPutOI / newCallOI;

    // ==========================================
    // MARKET MOVEMENT SUMMARY
    // ==========================================

    const elapsedMinutes = difference(
        current.retrievedAt / 60000,
        previous.retrievedAt / 60000
    );

    const marketSummary = {

        previousSpot: oldData.market.reportedSpot,

        currentSpot: newData.market.reportedSpot,

        spotChange: difference(
            newData.market.reportedSpot,
            oldData.market.reportedSpot
        ),

        spotChangePercent: percentageChange(
            newData.market.reportedSpot,
            oldData.market.reportedSpot
        ),

        previousATM: oldData.market.atmStrike,

        currentATM: newData.market.atmStrike,

        previousPCR: Number(previousPCR.toFixed(4)),

        currentPCR: Number(currentPCR.toFixed(4)),

        pcrChange: difference(
            currentPCR,
            previousPCR
        ),

        totalCallOIChange: difference(
            newCallOI,
            oldCallOI
        ),

        totalPutOIChange: difference(
            newPutOI,
            oldPutOI
        )
    };

    // ==========================================
    // IDENTIFY MAJOR OI CHANGES
    // ==========================================

    const topChanges = (field, additions) =>

        [...comparison]

            .filter(s =>
                additions
                    ? s[field] > 0
                    : s[field] < 0
            )

            .sort((a, b) =>
                additions
                    ? b[field] - a[field]
                    : a[field] - b[field]
            )

            .slice(0, 5)

            .map(s => ({
                strike: s.strike,
                oiChange: s[field]
            }));

    const topCallAddition =
        topChanges('callOIChange', true);

    const topPutAddition =
        topChanges('putOIChange', true);

    const topCallReduction =
        topChanges('callOIChange', false);

    const topPutReduction =
        topChanges('putOIChange', false);

    // ==========================================
    // CHECK WHETHER MARKET VALUES CHANGED
    // ==========================================

    const unchanged =

        marketSummary.spotChange === 0 &&

        comparison.every(strike =>

            strike.callOIChange === 0 &&
            strike.putOIChange === 0 &&
            strike.callPremiumChange === 0 &&
            strike.putPremiumChange === 0 &&
            strike.callIVChange === 0 &&
            strike.putIVChange === 0
        );

    // ==========================================
    // GENERATE COMPARISON REPORT
    // ==========================================

    const report = {

        instrument: 'NIFTY 50',

        generatedAt: new Date().toISOString(),

        expiry: newData.market.expiry,

        status: unchanged
            ? 'NO_OBSERVED_CHANGE'
            : 'COMPARISON_AVAILABLE',

        previousSnapshot: previous.file,

        currentSnapshot: current.file,

        previousRetrievedAt:
            new Date(previous.retrievedAt).toISOString(),

        currentRetrievedAt:
            new Date(current.retrievedAt).toISOString(),

        elapsedMinutes,

        freshness: 'UNVERIFIED',

        matchedStrikeCount: comparison.length,

        matchedStrikes: comparison.map(s => s.strike),

        marketSummary,

        topCallAddition,

        topPutAddition,

        topCallReduction,

        topPutReduction,

        strikeWiseComparison: comparison
    };

    // ==========================================
    // DISPLAY RESULTS
    // ==========================================

    console.log('\n===== SNAPSHOT COMPARISON =====');

    console.log('Expiry:', report.expiry);

    console.log('Previous snapshot:', previous.file);

    console.log('Current snapshot:', current.file);

    console.log('Elapsed minutes:', elapsedMinutes);

    console.log('Matched strikes:', comparison.length);

    console.log('Status:', report.status);

    console.log('Data freshness:', report.freshness);

    console.table([marketSummary]);

    console.log('\n===== TOP CALL OI ADDITION =====');

    console.table(topCallAddition);

    console.log('\n===== TOP PUT OI ADDITION =====');

    console.table(topPutAddition);

    console.log('\n===== TOP CALL OI REDUCTION =====');

    console.table(topCallReduction);

    console.log('\n===== TOP PUT OI REDUCTION =====');

    console.table(topPutReduction);

    console.log('\n===== STRIKE-WISE CHANGES =====');

    console.table(comparison);

    // Save report

    fs.writeFileSync(
        outputPath,
        JSON.stringify(report, null, 2)
    );

    console.log('\nComparison report saved:', outputPath);
});
