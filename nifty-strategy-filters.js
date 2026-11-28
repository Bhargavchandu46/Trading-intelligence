
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const { CONFIG, indicators } =
    require('./nifty-backtest.js');

const { valid } =
    require('./nifty-history-archive.js');

const { simulateArchive } =
    require('./nifty-options-backtest.js');

const dir = path.join(__dirname, 'reports');

const read = name => JSON.parse(
    fs.readFileSync(path.join(dir, name), 'utf8')
);

const hash = data => crypto
    .createHash('sha256')
    .update(data)
    .digest('hex');

// ==========================================
// BUILD 15-MINUTE TREND DATA
// ==========================================

function buildTrend(index) {

    assert.equal(index.instrument, 'NIFTY 50');

    assert.equal(
        index.lastRequest.status,
        'FINISHED'
    );

    const dates = [
        ...index.lastRequest.dates
    ].sort();

    const bars = [];

    for (const date of dates) {

        const cs = index.sessions[date];

        if (!valid(date, cs)) continue;

        // Combine three 5-minute candles
        // into one 15-minute candle.

        for (let i = 0; i < cs.length; i += 3) {

            const group = cs.slice(i, i + 3);

            bars.push({

                timestamp: group[0].timestamp,

                close: group[2].close,

                high: Math.max(
                    ...group.map(c => c.high)
                ),

                low: Math.min(
                    ...group.map(c => c.low)
                )
            });
        }
    }

    const { fast, slow } = indicators(
        bars,
        CONFIG
    );

    // A candle is available only after
    // its entire 15-minute interval ends.

    return bars.map((b, i) => ({

        availableAt: b.timestamp + 900,

        trend:
            !Number.isFinite(fast[i]) ||
            !Number.isFinite(slow[i])

                ? 'UNKNOWN'

                : b.close > fast[i] &&
                  fast[i] > slow[i]

                    ? 'CE'

                    : b.close < fast[i] &&
                      fast[i] < slow[i]

                        ? 'PE'

                        : 'MIXED'
    }));
}

// ==========================================
// STRATEGY FILTER ENGINE
// ==========================================

function filterReasons(s, trend, filters) {

    const reasons = [];

    const start = Date.parse(
        s.date + 'T09:15:00+05:30'
    ) / 1000;

    const latest = trend.findLast(
        b => b.availableAt <= s.entryTimestamp
    );

    // FILTER 1: HIGHER TIMEFRAME TREND

    if (
        filters.includes('TREND') &&
        latest?.trend !== s.type
    ) {
        reasons.push(
            '15M_TREND_NOT_CONFIRMED'
        );
    }

    // FILTER 2: STRONG RSI MOMENTUM

    if (
        filters.includes('RSI') &&
        !(s.type === 'CE'
            ? s.rsi > 60
            : s.rsi < 40)
    ) {
        reasons.push('RSI_THRESHOLD');
    }

    // FILTER 3: ENTRY TIME
    // 09:30 inclusive to 14:45 exclusive.

    if (
        filters.includes('TIME') &&
        (
            s.entryTimestamp < start + 900 ||
            s.entryTimestamp >= start + 19800
        )
    ) {
        reasons.push(
            'OUTSIDE_ENTRY_WINDOW'
        );
    }

    // FILTER 4: EXPIRY-DAY AVOIDANCE

    if (
        filters.includes('EXPIRY') &&
        (
            !s.contract ||
            s.date === s.contract.expiry
        )
    ) {
        reasons.push(
            'EXPIRY_DAY_OR_UNKNOWN'
        );
    }

    return reasons;
}

// ==========================================
// COMPARE ALL STRATEGIES
// ==========================================

function compare(index, archive, baseline) {

    assert.equal(
        archive.run.status,
        'FINISHED'
    );

    assert.deepEqual(
        archive.run.dates,
        baseline.sourceRun.dates
    );

    assert.equal(
        archive.run.sourceSHA256,
        baseline.sourceRun.sourceSHA256
    );

    const trend = buildTrend(index);

    const configs = [

        ['BASELINE', []],

        ['TREND_15M', ['TREND']],

        ['STRONG_RSI', ['RSI']],

        ['ENTRY_TIME', ['TIME']],

        ['NON_EXPIRY', ['EXPIRY']],

        ['COMBINED', [
            'TREND',
            'RSI',
            'TIME',
            'EXPIRY'
        ]]
    ];

    const total = archive.run.days.reduce(
        (n, d) => n + d.signals.length,
        0
    );

    return configs.map(([name, filters]) => {

        const rejected = [];

        const days = archive.run.days.map(
            day => ({

                ...day,

                signals: day.signals.filter(s => {

                    assert.equal(
                        s.entryTimestamp,
                        s.signalBar + 300
                    );

                    const reasons = filterReasons(
                        s,
                        trend,
                        filters
                    );

                    if (reasons.length) {

                        rejected.push({
                            ...s,
                            reasons
                        });
                    }

                    return !reasons.length;
                })
            })
        );

        // Resimulate trades using actual
        // historical option premium candles.

        const result = simulateArchive({

            ...archive,

            run: {
                ...archive.run,
                days
            }

        }, baseline.rules);

        const m = result.metrics;

        // Ensure every original signal
        // has been accounted for.

        assert.equal(

            total,

            rejected.length +
            m.trades +
            m.unverifiableSignals +
            m.overlappingSignals
        );

        // Baseline regression validation.

        if (name === 'BASELINE') {

            assert.deepEqual(

                m,

                baseline.metrics,

                'Baseline changed: rerun corrected options backtest'
            );

            const identity = t => [

                t.entryTimestamp,

                t.contract.symbol,

                t.exitBarTimestamp,

                t.quantity,

                t.netINR
            ];

            assert.deepEqual(

                result.trades.map(identity),

                baseline.trades.map(identity)
            );
        }

        return {

            name,

            filters,

            originalSignals: total,

            filteredSignals: rejected.length,

            status: m.unverifiableSignals
                ? 'PARTIAL'
                : 'EVALUATED',

            metrics: m,

            trades: result.trades,

            rejected,

            excluded: result.excluded,

            overlap: result.overlap,

            dayResults: result.dayResults
        };
    });
}

// ==========================================
// MAIN EXECUTION
// ==========================================

function main() {

    const indexBytes = fs.readFileSync(
        path.join(
            dir,
            'nifty-history-archive.json'
        )
    );

    const archive = read(
        'nifty-options-archive.json'
    );

    const baseline = read(
        'nifty-options-backtest.json'
    );

    // Ensure the historical index archive
    // matches the original options collection.

    assert.equal(

        hash(indexBytes),

        archive.run.sourceSHA256,

        'Index archive changed since option collection; regenerate options archive and backtest first'
    );

    const results = compare(

        JSON.parse(indexBytes),

        archive,

        baseline
    );

    const output = {

        generatedAt: new Date().toISOString(),

        mode: 'EXPLORATORY_OPTIONS_FILTER_COMPARISON',

        dates: archive.run.dates,

        rules: baseline.rules,

        sourceSHA256: archive.run.sourceSHA256,

        results,

        limitations: [

            'Same exploratory dates; no independent holdout validation.',

            'No new crossover signals or new contracts generated.',

            'No risk-budget or capital constraints applied in this comparison.',

            'Incomplete premium data makes a variant partial.',

            'OHLC fills, fees and slippage are hypothetical.'
        ]
    };

    const file = path.join(
        dir,
        'nifty-strategy-filters.json'
    );

    fs.writeFileSync(

        file,

        JSON.stringify(output, null, 2)
    );

    console.table(

        results.map(r => ({

            strategy: r.name,

            rejected: r.filteredSignals,

            ...r.metrics,

            status: r.status
        }))
    );

    console.log('Report:', file);
}

if (require.main === module) {

    try {

        main();

    } catch (e) {

        console.error(e.message);

        process.exitCode = 1;
    }
}

module.exports = {

    buildTrend,

    filterReasons,

    compare
};
