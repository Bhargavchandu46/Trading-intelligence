
const fs = require('node:fs');
const path = require('node:path');

const {
    CONFIG,
    loadSessions,
    simulate,
    summarize
} = require('./nifty-backtest.js');

// ==========================================
// LOAD HISTORICAL DATA
// ==========================================

const DIR = path.join(__dirname, 'reports');

const source = JSON.parse(
    fs.readFileSync(
        path.join(
            DIR,
            'nifty-historical-multisession.json'
        ),
        'utf8'
    )
);

const { sessions, skipped } = loadSessions(source);

// ==========================================
// CHRONOLOGICAL DATA SPLIT
// ==========================================

const warmup = CONFIG.warmupSessions;

const eligible = sessions.slice(warmup);

if (eligible.length < 2) {
    throw new Error(
        'Need at least two complete sessions after warm-up'
    );
}

const split = Math.max(
    1,
    Math.min(
        eligible.length - 1,
        Math.floor(eligible.length * 0.7)
    )
);

const developmentDates = eligible
    .slice(0, split)
    .map(s => s.date);

const holdoutDates = eligible
    .slice(split)
    .map(s => s.date);

const development = new Set(developmentDates);

const holdout = new Set(holdoutDates);

// ==========================================
// STRATEGY CONFIGURATIONS
// ==========================================

const strategies = [

    {
        name: 'FAST 5/13',

        config: {
            ...CONFIG,
            fastEMA: 5,
            slowEMA: 13,
            longRSI: 52,
            shortRSI: 48
        }
    },

    {
        name: 'BASELINE 9/21',

        config: {
            ...CONFIG
        }
    },

    {
        name: 'SLOW 12/26',

        config: {
            ...CONFIG,
            fastEMA: 12,
            slowEMA: 26,
            longRSI: 55,
            shortRSI: 45
        }
    }
];

// ==========================================
// EXECUTE ALL STRATEGIES
// ==========================================

const results = strategies.map(({ name, config }) => {

    const trades = simulate(sessions, config);

    const devTrades = trades.filter(t =>
        development.has(t.date)
    );

    const holdoutTrades = trades.filter(t =>
        holdout.has(t.date)
    );

    if (
        devTrades.length + holdoutTrades.length
        !== trades.length
    ) {
        throw new Error(
            'Trade date outside evaluation windows'
        );
    }

    return {
        name,
        config,

        development: summarize(devTrades),

        holdout: summarize(holdoutTrades),

        overall: summarize(trades),

        trades
    };
});

// ==========================================
// DISPLAY PERFORMANCE COMPARISON
// ==========================================

function show(title, period) {

    console.log(`\n===== ${title} =====`);

    console.table(
        results.map(r => {

            const m = r[period];

            return {
                strategy: r.name,

                trades: m.totalTrades,

                winRate: m.winRatePercent,

                netPoints: m.netPoints,

                profitFactor: m.profitFactor,

                maxDrawdown:
                    m.maxClosedTradeDrawdownPoints
            };
        })
    );
}

console.log(
    'Warm-up:',
    sessions.slice(0, warmup).map(s => s.date)
);

console.log(
    'Development:',
    developmentDates
);

console.log(
    'Holdout:',
    holdoutDates
);

show(
    'DEVELOPMENT RESULTS',
    'development'
);

show(
    'HOLDOUT RESULTS',
    'holdout'
);

show(
    'OVERALL RESULTS',
    'overall'
);

// ==========================================
// GENERATE COMPARISON REPORT
// ==========================================

const output = {

    instrument: 'NIFTY 50 INDEX (hypothetical)',

    generatedAt: new Date().toISOString(),

    sourceRetrievedAt:
        source.retrievedAt ?? null,

    warmupDates: sessions
        .slice(0, warmup)
        .map(s => s.date),

    developmentDates,

    holdoutDates,

    skippedSessions: skipped,

    sourceSkippedDates:
        source.skippedDates ?? [],

    results,

    limitations: [

        'Fixed configurations; no automatic optimization or selection.',

        'Historical index points, not executable futures/options P&L.',

        'Holdout is exploratory, not proof of future performance.',

        'Drawdown uses closed trades; costs are hypothetical.'
    ]
};

const outputPath = path.join(
    DIR,
    'nifty-strategy-comparison.json'
);

fs.writeFileSync(
    outputPath,
    JSON.stringify(output, null, 2)
);

console.log(
    '\nStrategy comparison saved:',
    outputPath
);
