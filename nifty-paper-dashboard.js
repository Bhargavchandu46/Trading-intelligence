
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const FILE = path.join(
    __dirname,
    'reports',
    'nifty-paper-trading.json'
);

const esc = v => String(v ?? '—').replace(
    /[&<>"']/g,
    c => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    })[c]
);

const money = v => Number.isFinite(v)
    ? v.toLocaleString('en-IN', {
        style: 'currency',
        currency: 'INR'
    })
    : '—';

const round = v => Math.round(v * 100) / 100;

const todayIST = () => new Date(
    Date.now() + 19800000
).toISOString().slice(0, 10);

// ==========================================
// DASHBOARD COMPONENTS
// ==========================================

const card = (k, v) => `
    <div class="card">
        <small>${esc(k)}</small>
        <strong>${esc(v)}</strong>
    </div>
`;

const cards = rows => `
    <div class="grid">
        ${rows.map(([k, v]) =>
            card(k, v)
        ).join('')}
    </div>
`;

const section = (k, v) => `
    <section>
        <h2>${esc(k)}</h2>
        ${v}
    </section>
`;

const table = (heads, rows) => rows.length ? `
    <div class="scroll">
        <table>
            <thead>
                <tr>
                    ${heads.map(h =>
                        `<th>${esc(h)}</th>`
                    ).join('')}
                </tr>
            </thead>
            <tbody>
                ${rows.map(r => `
                    <tr>
                        ${r.map(v =>
                            `<td>${esc(v)}</td>`
                        ).join('')}
                    </tr>
                `).join('')}
            </tbody>
        </table>
    </div>
` : '<p>No records yet.</p>';

// ==========================================
// READ AND VALIDATE PAPER ACCOUNT
// ==========================================

function load() {

    const s = JSON.parse(
        fs.readFileSync(
            FILE, 'utf8'
        ).replace(/^\uFEFF/, '')
    );

    const c = s.config;

    if (
        s.version !== 1 ||
        s.mode !== 'MANUAL_PAPER_SIMULATION' ||
        !c ||
        !Array.isArray(s.trades) ||
        !Number.isFinite(s.equity) ||
        ![
            'capital',
            'quantity',
            'fee',
            'slip',
            'riskPct',
            'dailyPct',
            'allocationPct',
            'maxTrades',
            'maxLosses'
        ].every(k => Number.isFinite(c[k]))
    ) {
        throw Error('Unsupported account state');
    }

    if (
        s.trades.some(t =>
            !Number.isFinite(t.netINR) ||
            typeof t.date !== 'string'
        )
    ) {
        throw Error('Invalid trade records');
    }

    const p = s.position;

    if (
        p &&
        ![
            'reservedCapital',
            'entryFill',
            'lastPremium',
            'quantity',
            'stop',
            'target'
        ].every(k => Number.isFinite(p[k]))
    ) {
        throw Error('Invalid position');
    }

    const expectedEquity = round(
        c.capital +
        s.trades.reduce(
            (a, t) => a + t.netINR, 0
        )
    );

    if (
        Math.abs(
            expectedEquity - s.equity
        ) > 0.011
    ) {
        throw Error(
            'Account P&L reconciliation failed'
        );
    }

    return s;
}

// ==========================================
// EQUITY CURVE
// ==========================================

function chart(s) {

    const values = [s.config.capital];

    for (const t of s.trades) {

        values.push(
            round(
                values.at(-1) + t.netINR
            )
        );
    }

    if (values.length === 1) {

        return '<p>No completed trades to plot.</p>';
    }

    const low = Math.min(...values);
    const high = Math.max(...values);

    const points = values.map((v, i) => {

        const x =
            60 + i * 620 / (values.length - 1);

        const y =
            20 + (high - v) * 150 /
            (high - low || 1);

        return `${x},${y}`;

    }).join(' ');

    return `
        <svg
            viewBox="0 0 700 200"
            role="img"
            aria-label="Closed trade equity curve"
        >

            <text x="5" y="13">
                ${esc(money(high))}
            </text>

            <text x="5" y="188">
                ${esc(money(low))}
            </text>

            <polyline
                points="${points}"
                fill="none"
                stroke="#60a5fa"
                stroke-width="3"
            />

            <text
                x="680"
                y="195"
                text-anchor="end"
            >
                ${s.trades.length} closed trades
            </text>

        </svg>

        <p>
            Closed-trade equity only;
            not intraday drawdown.
        </p>
    `;
}

// ==========================================
// BUILD PAPER TRADING DASHBOARD
// ==========================================

function page() {

    const s = load();

    const c = s.config;
    const p = s.position;
    const d = s.day;

    const today = todayIST();

    const current = d?.date === today;

    const unreal = p

        ? round(

            (
                Math.max(
                    0,
                    p.lastPremium - c.slip
                ) - p.entryFill

            ) * p.quantity - c.fee
        )

        : null;

    const dates = [

        ...new Set([

            ...s.trades.map(t => t.date),

            ...(d ? [d.date] : [])

        ])

    ].sort().reverse();

    const warning = p && p.date !== today

        ? 'Unresolved position from an earlier session. No exit has been invented.'

        : 'All premiums are manually supplied; freshness and live market status are unverified.';

    return `

        <p class="notice">
            ${esc(warning)}
        </p>

    ` +

    // ======================================
    // ACCOUNT OVERVIEW
    // ======================================

    section(

        'Account overview',

        cards([

            ['Starting capital', money(c.capital)],

            ['Realized capital', money(s.equity)],

            [
                'Available capital',
                money(
                    s.equity -
                    (p?.reservedCapital || 0)
                )
            ],

            [
                'Realized P&L',
                money(s.equity - c.capital)
            ],

            [
                'Estimated open P&L',
                money(unreal)
            ],

            [
                'Estimated total equity',

                p
                    ? money(s.equity + unreal)
                    : money(s.equity)
            ],

            ['Open positions', p ? 1 : 0],

            ['Closed trades', s.trades.length]

        ]) +

        `<p>
            Last supplied observation (IST):
            ${esc(s.lastTime)}
        </p>`
    ) +

    // ======================================
    // OPEN POSITION
    // ======================================

    section(

        'Open position',

        p ? cards([

            ['Contract', p.symbol],

            ['Expiry', p.expiry],

            ['Quantity', p.quantity],

            ['Entry time (IST)', p.entryTime],

            [
                'Entry premium',
                money(p.entryPremium)
            ],

            ['Entry fill', money(p.entryFill)],

            [
                'Last observed premium',
                money(p.lastPremium)
            ],

            ['Stop', money(p.stop)],

            ['Target', money(p.target)],

            [
                'Reserved capital',
                money(p.reservedCapital)
            ],

            [
                'Modeled stop risk',
                money(p.modeledStopRisk)
            ]

        ]) : '<p>No open position.</p>'
    ) +

    // ======================================
    // RISK MANAGEMENT
    // ======================================

    section(

        'Risk and session status',

        cards([

            [
                'Risk budget at realized capital',
                money(
                    s.equity * c.riskPct / 100
                )
            ],

            ['Risk per trade', c.riskPct + '%'],

            [
                'Maximum allocation',
                c.allocationPct + '%'
            ],

            [
                'Daily loss threshold',
                c.dailyPct + '%'
            ],

            ['Maximum daily entries', c.maxTrades],

            ['Consecutive-loss limit', c.maxLosses],

            ['Last recorded session', d?.date],

            [
                'Session realized P&L',
                money(d?.pnl)
            ],

            [
                'Session loss threshold',

                d ? money(
                    d.startEquity * c.dailyPct / 100
                ) : '—'
            ],

            ['Session entries', d?.entries],

            ['Session loss streak', d?.lossStreak],

            [
                'Recorded halt',

                d ? d.halt || 'None recorded' : '—'
            ]

        ]) +

        `<p>

            ${current

                ? 'Recorded session date matches today; exchange status not verified.'

                : 'No recorded session for today; values above refer to the last recorded session.'
            }

            Today IST: ${today}.

        </p>`
    ) +

    // ======================================
    // EQUITY CURVE
    // ======================================

    section(

        'Equity curve',

        chart(s)
    ) +

    // ======================================
    // DAILY P&L
    // ======================================

    section(

        'Daily P&L',

        table([

            'Date',
            'Closed trades',
            'Wins',
            'Losses',
            'Net P&L'

        ], dates.map(date => {

            const rows = s.trades.filter(
                t => t.date === date
            );

            return [

                date,

                rows.length,

                rows.filter(
                    t => t.netINR > 0
                ).length,

                rows.filter(
                    t => t.netINR < 0
                ).length,

                money(
                    rows.reduce(
                        (a, t) => a + t.netINR,
                        0
                    )
                )
            ];
        }))
    ) +

    // ======================================
    // COMPLETED TRADE JOURNAL
    // ======================================

    section(

        'Completed trade journal',

        table([

            'Date',
            'Contract',
            'Entry IST',
            'Exit IST',
            'Qty',
            'Entry fill',
            'Exit fill',
            'Exit reason',
            'Net P&L',
            'Capital after'

        ], [...s.trades].reverse().map(t => [

            t.date,

            t.symbol,

            t.entryTime,

            t.exitTime,

            t.quantity,

            money(t.entryFill),

            money(t.exitFill),

            t.exitReason,

            money(t.netINR),

            money(t.equityAfter)
        ]))
    );
}

// ==========================================
// HTML AND CSS
// ==========================================

function html(body) {

    return `
    <!doctype html>

    <html lang="en">

    <head>

        <meta charset="utf-8">

        <meta
            name="viewport"
            content="width=device-width,initial-scale=1"
        >

        <meta
            http-equiv="refresh"
            content="5"
        >

        <title>Nifty Paper Trading</title>

        <style>

            * {
                box-sizing: border-box;
            }

            body {
                margin: 0;
                background: #0b1220;
                color: #e3eaf5;
                font: 15px system-ui, sans-serif;
            }

            main {
                max-width: 1200px;
                margin: auto;
                padding: 24px;
            }

            h1 {
                font-size: 30px;
            }

            h2 {
                font-size: 19px;
            }

            a {
                color: #93c5fd;
            }

            nav {
                display: flex;
                flex-wrap: wrap;
                gap: 18px;
            }

            section {
                background: #142033;
                border: 1px solid #29384d;
                border-radius: 12px;
                padding: 20px;
                margin: 18px 0;
            }

            .grid {
                display: grid;
                grid-template-columns:
                    repeat(
                        auto-fit,
                        minmax(185px, 1fr)
                    );
                gap: 12px;
            }

            .card {
                background: #1d2c42;
                padding: 16px;
                border-radius: 8px;
                overflow-wrap: anywhere;
            }

            .card strong {
                display: block;
                font-size: 20px;
                margin-top: 8px;
            }

            small, p {
                color: #a9b8cb;
            }

            .notice {
                border-left: 3px solid #fbbf24;
                padding: 12px;
                background: #2b251b;
                color: #fde68a;
            }

            .scroll {
                overflow-x: auto;
            }

            table {
                width: 100%;
                border-collapse: collapse;
                white-space: nowrap;
            }

            th, td {
                text-align: left;
                padding: 10px;
                border-bottom: 1px solid #29384d;
            }

            svg {
                width: 100%;
                max-height: 280px;
            }

            svg text {
                fill: #a9b8cb;
                font-size: 10px;
            }

        </style>

    </head>

    <body>

        <main>

            <nav>

                <a href="http://127.0.0.1:3000/">
                    Market research
                </a>

                <a href="http://127.0.0.1:3000/backtest">
                    Index backtesting
                </a>

                <a href="http://127.0.0.1:3001/">
                    Options performance
                </a>

                <a href="/">Refresh</a>

            </nav>

            <h1>Nifty Paper Trading</h1>

            <p>
                Read-only simulation · No orders ·
                Refreshes every five seconds
            </p>

            ${body}

        </main>

    </body>

    </html>
    `;
}

// ==========================================
// LOCAL HTTP SERVER
// ==========================================

http.createServer((req, res) => {

    if (
        req.method !== 'GET' ||
        req.url !== '/'
    ) {

        res.writeHead(404);

        return res.end('Not found');
    }

    let body;

    try {

        body = page();

    } catch (e) {

        body = `

            <p class="notice">

                ${esc(

                    e.code === 'ENOENT'

                        ? 'Account not initialized. Run node nifty-paper-trading.js init once.'

                        : 'Account report unavailable or invalid. Check the terminal.'
                )}

            </p>
        `;

        if (e.code !== 'ENOENT') {

            console.error(e.message);
        }
    }

    res.writeHead(200, {

        'Content-Type':
            'text/html; charset=utf-8',

        'Cache-Control': 'no-store',

        'X-Content-Type-Options': 'nosniff'
    });

    res.end(html(body));

}).listen(3002, '127.0.0.1', () => {

    console.log(
        'Paper dashboard: http://127.0.0.1:3002/'
    );
});
