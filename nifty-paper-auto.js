
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');

const { CONFIG, indicators } =
    require('./nifty-backtest.js');

const DIR = path.join(__dirname, 'reports');

const STEP = 300;

const startOf = d =>
    Date.parse(d + 'T09:15:00+05:30') / 1000;

const istDate = ms =>
    new Date(ms + 19800000)
        .toISOString().slice(0, 10);

const istTime = sec =>
    new Date(sec * 1000 + 19800000)
        .toISOString().slice(0, 19) + '+05:30';

const read = name => JSON.parse(
    fs.readFileSync(
        path.join(DIR, name), 'utf8'
    ).replace(/^\uFEFF/, '')
);

// ==========================================
// SIGNAL GENERATION AND VALIDATION
// ==========================================

function plan(h, now = Date.now()) {

    assert.equal(h.instrument, 'NIFTY 50');

    const dates = h.sessions;

    assert(
        Array.isArray(dates) &&
        dates.length > CONFIG.warmupSessions
    );

    assert(dates.every((d, i) =>
        /^\d{4}-\d{2}-\d{2}$/.test(d) &&
        (!i || d > dates[i - 1])
    ));

    assert.equal(
        h.tradingDate, dates.at(-1)
    );

    const cutoff =
        Date.parse(h.sessionEndExclusive) / 1000;

    assert(Number.isSafeInteger(cutoff));

    const raw = h.candles?.['5minute'];

    assert(
        Array.isArray(raw),
        'Missing 5-minute candles'
    );

    assert.equal(
        new Set(raw.map(c => c.timestamp)).size,
        raw.length,
        'Duplicate candles'
    );

    const all = [];

    for (const d of dates) {

        const start = startOf(d);

        assert(
            Number.isSafeInteger(start) &&
            istDate(start * 1000) === d,
            'Invalid session date'
        );

        const weekday = new Date(
            d + 'T00:00:00Z'
        ).getUTCDay();

        assert(
            weekday > 0 && weekday < 6,
            'Weekend session'
        );

        const end = d === h.tradingDate
            ? cutoff
            : start + 75 * STEP;

        assert(
            end > start &&
            end <= start + 75 * STEP &&
            (end - start) % STEP === 0,
            'Invalid cutoff'
        );

        const cs = raw.filter(c =>
            c.timestamp >= start &&
            c.timestamp < end
        ).sort((a, b) =>
            a.timestamp - b.timestamp
        );

        assert.equal(
            cs.length,
            (end - start) / STEP,
            'Missing candles: ' + d
        );

        cs.forEach((c, i) => {

            assert.equal(
                c.timestamp,
                start + i * STEP
            );

            assert(

                [
                    c.open, c.high,
                    c.low, c.close
                ].every(Number.isFinite) &&

                c.low > 0 &&

                c.low <= Math.min(
                    c.open, c.close
                ) &&

                c.high >= Math.max(
                    c.open, c.close
                ),

                'Invalid OHLC'
            );

            all.push(c);
        });
    }

    assert.equal(
        all.length,
        raw.length,
        'Unexpected session candles'
    );

    assert.equal(
        h.sessionComplete,
        cutoff ===
            startOf(h.tradingDate) + 75 * STEP
    );

    // Calculate existing strategy indicators

    const { fast, slow, rsi } =
        indicators(all, CONFIG);

    const i = all.length - 1;

    const c = all[i];

    assert.equal(c.timestamp + STEP, cutoff);

    assert([

        fast[i - 1],

        slow[i - 1],

        fast[i],

        slow[i],

        rsi[i]

    ].every(Number.isFinite));

    // Bullish and bearish crossover

    const type =

        fast[i - 1] <= slow[i - 1] &&
        fast[i] > slow[i] &&
        rsi[i] > CONFIG.longRSI

            ? 'CE'

            : fast[i - 1] >= slow[i - 1] &&
              fast[i] < slow[i] &&
              rsi[i] < CONFIG.shortRSI

                ? 'PE'

                : null;

    // ======================================
    // EXECUTION SAFETY GATES
    // ======================================

    const age = now / 1000 - cutoff;

    const blockers = [];

    if (h.tradingDate !== istDate(now)) {

        blockers.push('NOT_TODAY_SESSION');
    }

    if (age < 0 || age > 120) {

        blockers.push('SIGNAL_NOT_RECENT');
    }

    if (
        cutoff >=
        startOf(h.tradingDate) + 22200
    ) {

        blockers.push('ENTRY_WINDOW_CLOSED');
    }

    if (
        h.latestRequestedSessionAvailable === false
    ) {

        blockers.push(
            'LATEST_SESSION_UNAVAILABLE'
        );
    }

    const signal = type ? {

        id: `EMA9-21:${cutoff}:${type}`,

        type,

        signalBar: c.timestamp,

        availableAt: istTime(cutoff),

        referencePrice: c.close,

        rsi: rsi[i]

    } : null;

    return {

        mode: 'SHADOW_ONLY',

        generatedAt: new Date(now).toISOString(),

        tradingDate: h.tradingDate,

        signal,

        ageSeconds: age,

        signalStatus: blockers.length

            ? 'BLOCKED'

            : signal

                ? 'CANDIDATE'

                : 'NO_SIGNAL',

        blockers: [

            ...blockers,

            'LIVE_EXECUTION_DISABLED',

            'LIVE_CONTRACT_AND_QUOTE_UNVERIFIED'
        ],

        execution: 'DISABLED'
    };
}

// ==========================================
// AUTOMATED INTEGRATION TEST
// ==========================================

function demo() {

    const dates = [
        '2026-11-20',
        '2026-11-23'
    ];

    const cutoff = startOf(dates[1]) + STEP;

    const bar = (timestamp, close) => ({

        timestamp,

        open: close,

        high: close,

        low: close,

        close
    });

    const h = {

        instrument: 'NIFTY 50',

        sessions: dates,

        tradingDate: dates[1],

        sessionEndExclusive:
            new Date(cutoff * 1000).toISOString(),

        sessionComplete: false,

        candles: {

            '5minute': [

                ...Array.from(
                    { length: 75 },

                    (_, i) => bar(

                        startOf(dates[0]) +
                            i * STEP,

                        25000
                    )
                ),

                bar(cutoff - STEP, 25010)
            ]
        }
    };

    // Test valid crossover signal

    const p = plan(h, cutoff * 1000);

    assert.equal(p.signal.type, 'CE');

    assert.equal(
        p.signalStatus,
        'CANDIDATE'
    );

    // Test stale signal rejection

    assert.equal(

        plan(h, (cutoff + 121) * 1000)
            .signalStatus,

        'BLOCKED'
    );

    // Test future candle rejection

    assert.equal(

        plan(h, (cutoff - 1) * 1000)
            .signalStatus,

        'BLOCKED'
    );

    // Test no crossover

    const flat = structuredClone(h);

    flat.candles['5minute'].at(-1).close =
        25000;

    Object.assign(

        flat.candles['5minute'].at(-1),

        {
            open: 25000,
            high: 25000,
            low: 25000
        }
    );

    assert.equal(

        plan(flat, cutoff * 1000)
            .signalStatus,

        'NO_SIGNAL'
    );

    // Test missing historical data

    const missing = structuredClone(h);

    missing.candles['5minute'].shift();

    assert.throws(

        () => plan(missing, cutoff * 1000),

        /Missing candles/
    );

    // ======================================
    // ISOLATED PAPER ACCOUNT
    // ======================================

    const temp = fs.mkdtempSync(

        path.join(
            os.tmpdir(),
            'nifty-auto-'
        )
    );

    try {

        const cli = path.join(
            temp,
            'nifty-paper-trading.js'
        );

        fs.copyFileSync(

            path.join(
                __dirname,
                'nifty-paper-trading.js'
            ),

            cli
        );

        const run = (...args) => JSON.parse(

            execFileSync(

                process.execPath,

                [
                    cli,
                    ...args.map(String)
                ],

                {
                    encoding: 'utf8',
                    stdio: ['ignore', 'pipe', 'pipe']
                }
            )
        );

        const symbol =
            'NIFTY-DEMO-' + p.signal.type;

        run('init');

        // Reject excessive risk

        assert.throws(

            () => run(

                'open',

                symbol,

                dates[1],

                150,

                istTime(cutoff)
            ),

            /PER_TRADE_RISK/
        );

        // Automatically open demo position

        assert.equal(

            run(

                'open',

                symbol,

                dates[1],

                50,

                istTime(cutoff)

            ).action,

            'OPEN'
        );

        // Prevent overlapping position

        assert.throws(

            () => run(

                'open',

                symbol,

                dates[1],

                50,

                istTime(cutoff + 1)
            )
        );

        // Simulate premium monitoring

        assert.equal(

            run(

                'mark',

                symbol,

                55,

                istTime(cutoff + 60)

            ).action,

            'HOLD'
        );

        // Reject duplicate observation

        assert.throws(

            () => run(

                'mark',

                symbol,

                55,

                istTime(cutoff + 60)
            )
        );

        // Automatic target exit

        const result = run(

            'mark',

            symbol,

            70,

            istTime(cutoff + 120)
        );

        assert.equal(
            result.trade.netINR,
            1185
        );

        const account = run('status');

        assert.equal(
            account.realizedCapital,
            51185
        );

        assert.equal(account.position, null);

        console.log(JSON.stringify({

            signal: p.signal,

            exit: result.trade.exitReason,

            netINR: result.trade.netINR,

            closingCapital:
                account.realizedCapital

        }, null, 2));

        console.log(

            'PASS: isolated automatic paper demo; ' +

            'existing account untouched'
        );

    } finally {

        fs.rmSync(temp, {

            recursive: true,

            force: true
        });
    }
}

// ==========================================
// COMMAND LINE EXECUTION
// ==========================================

try {

    const cmd = process.argv[2];

    if (cmd === 'demo') {

        demo();

    } else if (cmd === 'shadow') {

        const report = plan(

            read(
                'nifty-historical-multisession.json'
            )
        );

        const file = path.join(

            DIR,

            'nifty-paper-auto-plan.json'
        );

        const temp =
            file + '.' + process.pid + '.tmp';

        fs.writeFileSync(

            temp,

            JSON.stringify(report, null, 2) + '\n'
        );

        fs.renameSync(temp, file);

        console.log(
            JSON.stringify(report, null, 2)
        );

        console.log('Report:', file);

    } else {

        throw Error(

            'Use demo or shadow; ' +

            'live execution is disabled'
        );
    }

} catch (e) {

    console.error('Failed:', e.message);

    process.exitCode = 1;
}
