
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const FILE = path.join(
    __dirname,
    'reports',
    'nifty-paper-trading.json'
);

// ==========================================
// PAPER TRADING CONFIGURATION
// ==========================================

const CFG = Object.freeze({
    capital: 50000,
    quantity: 65,
    stopPct: 20,
    targetPct: 40,
    riskPct: 2,
    dailyPct: 4,
    allocationPct: 30,
    maxTrades: 3,
    maxLosses: 2,
    slip: 0.5,
    fee: 50
});

const round = n => Math.round(n * 100) / 100;

function check(ok, message) {

    if (!ok) throw Error(message);
}

// ==========================================
// INITIALIZE VIRTUAL ACCOUNT
// ==========================================

function fresh() {

    return {

        version: 1,

        mode: 'MANUAL_PAPER_SIMULATION',

        config: { ...CFG },

        equity: CFG.capital,

        day: null,

        lastTime: null,

        position: null,

        trades: []
    };
}

// ==========================================
// VALIDATE PRICE AND TIME
// ==========================================

function dateOK(d) {

    const t = Date.parse(d + 'T00:00:00Z');

    return /^\d{4}-\d{2}-\d{2}$/.test(d) &&
        Number.isFinite(t) &&
        new Date(t).toISOString().slice(0, 10) === d;
}

function quote(price, time) {

    const p = Number(price);

    check(
        String(price).trim() !== '' &&
        Number.isFinite(p) && p >= 0,
        'Invalid premium'
    );

    check(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+05:30$/.test(time),
        'Use ISO time with +05:30'
    );

    const date = time.slice(0, 10);

    const clock = time.slice(11, 19);

    const ts = Date.parse(time);

    check(
        dateOK(date) && Number.isFinite(ts),
        'Invalid date/time'
    );

    const weekday = new Date(
        date + 'T00:00:00Z'
    ).getUTCDay();

    check(
        weekday !== 0 && weekday !== 6,
        'Weekend: no regular session'
    );

    check(
        clock >= '09:15:00' &&
        clock <= '15:30:00',
        'Outside session'
    );

    return { p, time, date, clock, ts };
}

function later(s, q) {

    check(
        s.lastTime === null ||
        q.ts > Date.parse(s.lastTime),
        'Duplicate or out-of-order observation'
    );
}

// ==========================================
// OPEN VIRTUAL POSITION
// ==========================================

function open(s, symbol, expiry, price, time) {

    const c = s.config;

    const q = quote(price, time);

    later(s, q);

    check(
        !s.position,
        'Existing position must be resolved first'
    );

    check(
        /^NIFTY[A-Z0-9-]+(?:CE|PE)$/.test(symbol),
        'Invalid paper symbol'
    );

    check(
        dateOK(expiry) && expiry >= q.date,
        'Invalid or expired contract'
    );

    check(
        q.p > 0 && q.clock < '15:25:00',
        'Invalid premium or too late to enter'
    );

    const day = s.day?.date === q.date

        ? s.day

        : {
            date: q.date,
            startEquity: s.equity,
            pnl: 0,
            entries: 0,
            lossStreak: 0,
            halt: null
        };

    check(
        !day.halt,
        'Daily halt: ' + day.halt
    );

    const entryFill = round(q.p + c.slip);

    const stop = round(
        q.p * (1 - c.stopPct / 100)
    );

    const target = round(
        q.p * (1 + c.targetPct / 100)
    );

    const required = round(
        entryFill * c.quantity + c.fee
    );

    const risk = round(

        (
            entryFill -
            Math.max(0, stop - c.slip)
        ) * c.quantity + c.fee
    );

    // Risk management validations

    check(
        required <= s.equity,
        'INSUFFICIENT_CAPITAL'
    );

    check(
        required <= round(
            s.equity * c.allocationPct / 100
        ),
        'ALLOCATION_LIMIT'
    );

    check(
        risk <= round(
            s.equity * c.riskPct / 100
        ),
        'PER_TRADE_RISK'
    );

    check(
        risk <= round(
            day.startEquity * c.dailyPct / 100 +
            day.pnl
        ),
        'DAILY_RISK_BUDGET'
    );

    s.day = day;

    day.entries++;

    s.position = {

        symbol,

        expiry,

        date: q.date,

        entryTime: time,

        entryPremium: q.p,

        entryFill,

        quantity: c.quantity,

        stop,

        target,

        reservedCapital: required,

        modeledStopRisk: risk,

        lastPremium: q.p
    };

    s.lastTime = time;

    return {

        action: 'OPEN',

        position: s.position
    };
}

// ==========================================
// UPDATE PREMIUM AND MANAGE POSITION
// ==========================================

function mark(
    s, symbol, price, time, manual = false
) {

    const c = s.config;

    const q = quote(price, time);

    const p = s.position;

    check(p, 'No open position');

    check(
        symbol === p.symbol,
        'Wrong contract quote'
    );

    check(
        q.date === p.date,
        'Unresolved prior session: no invented overnight fill'
    );

    later(s, q);

    const reason =

        q.p <= p.stop

            ? 'STOP_OBSERVED'

            : q.p >= p.target

                ? 'TARGET_OBSERVED'

                : q.clock >= '15:25:00'

                    ? 'SESSION_EXIT_OBSERVED'

                    : manual

                        ? 'MANUAL_EXIT'

                        : null;

    s.lastTime = time;

    p.lastPremium = q.p;

    if (!reason) {

        return {

            action: 'HOLD',

            position: p
        };
    }

    // Use observed premium rather than
    // assuming a guaranteed stop/target fill.

    const exitFill = round(
        Math.max(0, q.p - c.slip)
    );

    const netINR = round(

        (exitFill - p.entryFill) *
        p.quantity - c.fee
    );

    const trade = {

        ...p,

        exitTime: time,

        exitPremium: q.p,

        exitFill,

        exitReason: reason,

        netINR
    };

    s.equity = round(s.equity + netINR);

    s.day.pnl = round(s.day.pnl + netINR);

    s.day.lossStreak = netINR < 0

        ? s.day.lossStreak + 1

        : 0;

    // Daily trading halt conditions

    if (
        s.day.pnl <= -round(
            s.day.startEquity * c.dailyPct / 100
        )
    ) {

        s.day.halt = 'DAILY_LOSS_HALT';

    } else if (
        s.day.lossStreak >= c.maxLosses
    ) {

        s.day.halt = 'CONSECUTIVE_LOSS_HALT';

    } else if (
        s.day.entries >= c.maxTrades
    ) {

        s.day.halt = 'DAILY_TRADE_LIMIT';
    }

    trade.equityAfter = s.equity;

    s.trades.push(trade);

    s.position = null;

    return {

        action: 'CLOSE',

        trade,

        day: s.day
    };
}

// ==========================================
// VIRTUAL ACCOUNT STATUS
// ==========================================

function status(s) {

    const p = s.position;

    const c = s.config;

    return {

        mode: s.mode,

        realizedCapital: s.equity,

        availableCapital: round(
            s.equity -
            (p?.reservedCapital || 0)
        ),

        estimatedOpenPnL: p

            ? round(

                (
                    Math.max(
                        0,
                        p.lastPremium - c.slip
                    ) -

                    p.entryFill

                ) * p.quantity - c.fee
            )

            : null,

        day: s.day,

        position: p,

        completedTrades: s.trades.length,

        lastObservation: s.lastTime
    };
}

// ==========================================
// PERSISTENT ACCOUNT STORAGE
// ==========================================

function save(s) {

    const tmp = FILE + '.tmp';

    fs.writeFileSync(
        tmp,
        JSON.stringify(s, null, 2) + '\n'
    );

    fs.renameSync(tmp, FILE);
}

function load() {

    const s = JSON.parse(
        fs.readFileSync(FILE, 'utf8')
    );

    check(

        s.version === 1 &&

        s.mode === 'MANUAL_PAPER_SIMULATION' &&

        Number.isFinite(s.equity) &&

        Array.isArray(s.trades) &&

        Object.keys(CFG).every(
            k => s.config?.[k] === CFG[k]
        ),

        'Invalid state or changed config; do not edit state manually'
    );

    return s;
}

// ==========================================
// AUTOMATED DEMO AND VALIDATION
// ==========================================

function demo() {

    const s = fresh();

    const sym = 'NIFTY-DEMO-PE';

    const exp = '2026-11-23';

    const t = h =>
        exp + 'T' + h + ':00+05:30';

    // Test excessive risk rejection

    assert.throws(
        () => open(
            s, sym, exp, 150, t('09:55')
        ),
        /PER_TRADE_RISK/
    );

    // Test valid position entry

    open(
        s, sym, exp, 50, t('10:00')
    );

    // Test incorrect contract rejection

    assert.throws(
        () => mark(
            s,
            'NIFTY-WRONG-CE',
            70,
            t('10:01')
        ),
        /Wrong contract/
    );

    // Test duplicate observation rejection

    assert.throws(
        () => mark(
            s, sym, 70, t('10:00')
        ),
        /out-of-order/
    );

    // Test holding position

    assert.equal(

        mark(
            s, sym, 55, t('10:01')
        ).action,

        'HOLD'
    );

    // Test target execution

    assert.equal(

        mark(
            s, sym, 70, t('10:02')
        ).trade.netINR,

        1185
    );

    // Test stop-loss execution with price gap

    open(
        s, sym, exp, 50, t('10:05')
    );

    assert.equal(

        mark(
            s, sym, 38, t('10:06')
        ).trade.netINR,

        -895
    );

    // Test second consecutive loss

    open(
        s, sym, exp, 50, t('10:10')
    );

    assert.equal(

        mark(
            s, sym, 40, t('10:11')
        ).trade.netINR,

        -765
    );

    // Test daily trading halt

    assert.throws(
        () => open(
            s, sym, exp, 50, t('10:15')
        ),
        /Daily halt/
    );

    assert.equal(s.equity, 49525);

    // Test session-end exit

    const other = fresh();

    open(
        other, sym, exp, 50, t('15:20')
    );

    assert.equal(

        mark(
            other, sym, 50, t('15:25')
        ).trade.exitReason,

        'SESSION_EXIT_OBSERVED'
    );

    console.table(

        s.trades.map(x => ({

            reason: x.exitReason,

            netINR: x.netINR,

            equity: x.equityAfter
        }))
    );

    console.log(
        'PASS: synthetic demo; no persistent state changed'
    );

    console.log(
        JSON.stringify(status(s), null, 2)
    );
}

// ==========================================
// COMMAND LINE EXECUTION
// ==========================================

function main() {

    const [cmd, ...a] = process.argv.slice(2);

    if (cmd === 'demo' && !a.length) {
        return demo();
    }

    if (cmd === 'status' && !a.length) {

        return console.log(
            JSON.stringify(
                status(load()), null, 2
            )
        );
    }

    check(

        [
            'init',
            'open',
            'mark',
            'close'
        ].includes(cmd),

        'Use demo, init, open, mark, close or status'
    );

    check(

        a.length === (

            cmd === 'init'

                ? 0

                : cmd === 'open'

                    ? 4

                    : 3
        ),

        'Incorrect argument count'
    );

    fs.mkdirSync(
        path.dirname(FILE),
        { recursive: true }
    );

    // Prevent simultaneous state updates.

    const lock = FILE + '.lock';

    const fd = fs.openSync(lock, 'wx');

    try {

        let s, result;

        if (cmd === 'init') {

            check(
                !fs.existsSync(FILE),
                'State exists; initialization refused'
            );

            s = fresh();

            result = status(s);

        } else {

            s = load();

            result = cmd === 'open'

                ? open(s, ...a)

                : mark(
                    s, ...a, cmd === 'close'
                );
        }

        save(s);

        console.log(
            JSON.stringify(result, null, 2)
        );

    } finally {

        fs.closeSync(fd);

        fs.unlinkSync(lock);
    }
}

try {

    main();

} catch (e) {

    console.error(
        'Rejected:', e.message
    );

    process.exitCode = 1;
}
