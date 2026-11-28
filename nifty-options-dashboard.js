
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const dir = path.join(__dirname, 'reports');

const warnings = [];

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

const num = v => Number.isFinite(v)
    ? v.toLocaleString('en-IN', {
        maximumFractionDigits: 2
    })
    : '—';

const money = v => Number.isFinite(v)
    ? (v < 0 ? '−' : '') + '₹' + num(Math.abs(v))
    : '—';

const pct = v => Number.isFinite(v)
    ? num(v) + '%'
    : '—';

const hash = s => crypto
    .createHash('sha256')
    .update(s)
    .digest('hex');

// ==========================================
// READ AND VALIDATE REPORTS
// ==========================================

function read(name, valid) {

    try {

        const raw = fs.readFileSync(
            path.join(dir, name),
            'utf8'
        ).replace(/^\uFEFF/, '');

        const data = JSON.parse(raw);

        if (!valid(data)) {
            throw Error('unexpected report structure');
        }

        return {
            data,
            hash: hash(raw)
        };

    } catch (e) {

        warnings.push(
            name + ': ' +
            (
                e.code === 'ENOENT'
                    ? 'not generated yet'
                    : e.code || 'invalid report'
            )
        );

        return {};
    }
}

// ==========================================
// DASHBOARD COMPONENTS
// ==========================================

const table = (headers, rows) => `
    <div class="scroll">
        <table>
            <thead>
                <tr>
                    ${headers.map(x =>
                        `<th>${esc(x)}</th>`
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
                `).join('') || '<tr><td>No records</td></tr>'}
            </tbody>
        </table>
    </div>
`;

const section = (title, body) => `
    <section>
        <h2>${esc(title)}</h2>
        ${body}
    </section>
`;

const cards = entries => `
    <div class="cards">
        ${entries.map(([k, v]) => `
            <div class="card">
                <small>${esc(k)}</small>
                <strong>${esc(v)}</strong>
            </div>
        `).join('')}
    </div>
`;

const metrics = m => [

    num(m?.trades),

    money(m?.netINR),

    pct(m?.winRate),

    num(m?.profitFactor),

    money(m?.maxClosedTradeDrawdownINR)
];

const time = ts => Number.isFinite(ts)

    ? new Date(ts * 1000).toLocaleTimeString(
        'en-IN',
        {
            timeZone: 'Asia/Kolkata',
            hour12: false
        }
    )

    : '—';

// ==========================================
// CUMULATIVE P&L CHART
// ==========================================

function curve(days) {

    if (!days.length) {
        return '<p>No daily results.</p>';
    }

    let a = 0;
    let b = 0;

    const points = [
        [0, 0],
        ...days.map(d => [
            a += d.base,
            b += d.risk
        ])
    ];

    const values = points.flat();

    const low = Math.min(0, ...values);

    const high = Math.max(0, ...values);

    const x = i =>
        65 + i * 825 / (points.length - 1);

    const y = v =>
        25 + (high - v) * 195 / (high - low || 1);

    const line = (j, color) => `
        <polyline
            fill="none"
            stroke="${color}"
            stroke-width="3"
            points="${points.map((p, i) =>
                `${x(i)},${y(p[j])}`
            ).join(' ')}"
        />
    `;

    return `
        <svg
            viewBox="0 0 920 255"
            role="img"
            aria-label="Daily cumulative simulated P and L"
        >
            <line
                x1="65" y1="${y(0)}"
                x2="890" y2="${y(0)}"
                stroke="#8794a8"
                stroke-dasharray="5 5"
            />

            <text x="4" y="24">
                ${esc(num(high))}
            </text>

            <text x="4" y="223">
                ${esc(num(low))}
            </text>

            ${line(0, '#60a5fa')}

            ${line(1, '#34d399')}

            <text x="65" y="248">Start</text>

            <text x="890" y="248" text-anchor="end">
                ${esc(days.at(-1).date)}
            </text>
        </svg>

        <p>
            <span class="blue">● Baseline</span>
            &nbsp;
            <span class="green">● Risk replay</span>
            · INR, daily close, not intraday equity
        </p>
    `;
}

// ==========================================
// BUILD DASHBOARD
// ==========================================

function page() {

    warnings.length = 0;

    const base = read(
        'nifty-options-backtest.json',
        r => r.metrics &&
            Array.isArray(r.trades) &&
            Array.isArray(r.sourceRun?.dates)
    );

    const risk = read(
        'nifty-risk-replay.json',
        r => r.filtered &&
            r.config &&
            Array.isArray(r.days) &&
            Array.isArray(r.rejected)
    );

    const filters = read(
        'nifty-strategy-filters.json',
        r => Array.isArray(r.results) &&
            Array.isArray(r.dates)
    );

    const index = read(
        'nifty-archive-backtest.json',
        r => Array.isArray(r.results)
    );

    const B = base.data;
    const R = risk.data;
    const F = filters.data;
    const I = index.data;

    // Check that risk report was generated
    // from the current baseline.

    const riskOK = !!(
        B && R &&
        R.sourceSHA256 === base.hash &&
        R.sourceGeneratedAt === B.generatedAt
    );

    // Check strategy comparison consistency.

    const baselineFilter = F?.results.find(
        r => r.name === 'BASELINE'
    );

    const filterOK = !!(

        B && F &&

        F.sourceSHA256 ===
            B.sourceRun.sourceSHA256 &&

        JSON.stringify(F.dates) ===
            JSON.stringify(B.sourceRun.dates) &&

        [
            'trades',
            'netINR',
            'winRate',
            'profitFactor',
            'maxClosedTradeDrawdownINR'

        ].every(k =>
            baselineFilter?.metrics?.[k] === B.metrics[k]
        )
    );

    if (R && !riskOK) {

        warnings.push(
            'Risk replay does not match current options ' +
            'backtest. Rerun nifty-risk-replay.js.'
        );
    }

    if (F && !filterOK) {

        warnings.push(
            'Filter report does not match current baseline. ' +
            'Rerun nifty-strategy-filters.js.'
        );
    }

    if (
        B &&
        B.trades.some(t =>
            t.quantity !== 65 ||
            t.contract?.lotSize !== 65
        )
    ) {

        warnings.push(
            'Unexpected lot quantity in November 2026 ' +
            'baseline. Investigate before using results.'
        );
    }

    const m = B?.metrics;

    const days = (
        B?.sourceRun.dates || []
    ).map(date => ({

        date,

        base: B.trades

            .filter(t => t.date === date)

            .reduce((s, t) => s + t.netINR, 0),

        risk: riskOK

            ? (
                R.days.find(d =>
                    d.date === date
                )?.netINR ?? 0
            )

            : 0
    }));

    // ======================================
    // DASHBOARD SECTIONS
    // ======================================

    const content = [

        section(

            'Options baseline',

            B ? cards([

                ['Net P&L', money(m.netINR)],

                ['Trades', num(m.trades)],

                ['Win rate', pct(m.winRate)],

                ['Profit factor', num(m.profitFactor)],

                [
                    'Closed-trade drawdown',
                    money(m.maxClosedTradeDrawdownINR)
                ],

                [
                    'Lot-size audit records',
                    num(B.lotSizeAudit?.length)
                ]

            ]) + `
                <p>
                    ${esc(B.sourceRun.dates[0])}
                    to
                    ${esc(B.sourceRun.dates.at(-1))}
                    · Generated ${esc(B.generatedAt)}
                </p>
            ` : '<p>Report unavailable.</p>'
        ),

        section(

            'Capital and risk replay',

            riskOK ? cards([

                [
                    'Starting capital',
                    money(R.config.capital)
                ],

                [
                    'Closing capital',
                    money(R.filtered.closingCapital)
                ],

                [
                    'Net P&L',
                    money(R.filtered.netINR)
                ],

                [
                    'Drawdown',
                    money(R.filtered.maxClosedTradeDrawdownINR)
                ],

                ['Accepted', num(R.filtered.trades)],

                ['Rejected', num(R.rejectedTrades)]

            ]) + table(

                ['Rejection reason', 'Count'],

                Object.entries(
                    R.rejectionCounts || {}
                )

            ) : '<p>Matching risk replay unavailable.</p>'
        ),

        section(

            'Cumulative daily P&L',

            riskOK

                ? curve(days)

                : '<p>Matching baseline and risk reports required for comparison.</p>'
        ),

        section(

            'Daily results',

            table(

                [
                    'Date',
                    'Baseline P&L',
                    'Risk replay P&L'
                ],

                days.map(d => [

                    d.date,

                    money(d.base),

                    riskOK ? money(d.risk) : '—'
                ])
            )
        ),

        section(

            'Options strategy comparison',

            filterOK ? table(

                [
                    'Strategy',
                    'Trades',
                    'Net P&L',
                    'Win rate',
                    'Profit factor',
                    'Drawdown',
                    'Filtered signals',
                    'Coverage'
                ],

                F.results.map(r => [

                    r.name,

                    ...metrics(r.metrics),

                    num(r.filteredSignals),

                    r.status
                ])

            ) : '<p>Matching strategy comparison unavailable.</p>'
        ),

        section(

            'Index backtesting · points, not INR',

            I ? table(

                [
                    'Strategy',
                    'Period',
                    'Trades',
                    'Net points',
                    'Win rate',
                    'Profit factor',
                    'Drawdown points'
                ],

                I.results.flatMap(r =>

                    [
                        'development',
                        'holdout',
                        'overall'
                    ]

                    .filter(k => r[k])

                    .map(k => [

                        r.name,

                        k,

                        num(r[k].totalTrades),

                        num(r[k].netPoints),

                        pct(r[k].winRatePercent),

                        num(r[k].profitFactor),

                        num(
                            r[k].maxClosedTradeDrawdownPoints
                        )
                    ])
                )

            ) : '<p>Archive backtest unavailable.</p>'
        ),

        section(

            'Baseline simulated trade journal',

            table(

                [
                    'Date',
                    'Contract',
                    'Expiry',
                    'Entry IST',
                    'Exit bar IST',
                    'Entry fill',
                    'Exit fill',
                    'Qty',
                    'Reason',
                    'Net INR'
                ],

                (B?.trades || []).map(t => [

                    t.date,

                    t.contract?.symbol,

                    t.contract?.expiry,

                    time(t.entryTimestamp),

                    time(t.exitBarTimestamp),

                    money(t.entryFill),

                    money(t.exitFill),

                    num(t.quantity),

                    t.exitReason,

                    money(t.netINR)
                ])
            )
        ),

        section(

            'Lot-size audit',

            table(

                [
                    'Date',
                    'Contract',
                    'Broker quantity',
                    'Verified lot size'
                ],

                (B?.lotSizeAudit || []).map(t => [

                    t.date,

                    t.symbol,

                    num(t.brokerReportedLotSize),

                    num(t.verifiedLotSize)
                ])
            )
        )

    ].join('');

    // ======================================
    // HTML AND CSS
    // ======================================

    return `
    <!doctype html>

    <html lang="en">

    <head>

        <meta charset="utf-8">

        <meta
            name="viewport"
            content="width=device-width, initial-scale=1"
        >

        <title>Nifty Options Performance</title>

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
                margin: 12px 0;
            }

            h2 {
                font-size: 19px;
                margin: 0 0 16px;
            }

            p, small {
                color: #a9b8cb;
            }

            a {
                color: #93c5fd;
            }

            nav {
                display: flex;
                gap: 20px;
                flex-wrap: wrap;
            }

            section {
                background: #142033;
                border: 1px solid #29384d;
                border-radius: 12px;
                padding: 20px;
                margin: 18px 0;
            }

            .cards {
                display: grid;
                grid-template-columns:
                    repeat(auto-fit, minmax(170px, 1fr));
                gap: 12px;
            }

            .card {
                background: #1d2c42;
                padding: 16px;
                border-radius: 8px;
            }

            .card strong {
                display: block;
                font-size: 23px;
                margin-top: 8px;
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

            th {
                color: #a9b8cb;
                font-size: 12px;
            }

            svg {
                width: 100%;
                max-height: 330px;
            }

            svg text {
                fill: #a9b8cb;
                font-size: 12px;
            }

            .blue {
                color: #60a5fa;
            }

            .green {
                color: #34d399;
            }

            .warning {
                border-left: 3px solid #fbbf24;
                padding: 12px;
                background: #2b251b;
                color: #fde68a;
            }

        </style>

    </head>

    <body>

        <main>

            <nav>

                <a href="http://127.0.0.1:3000/">
                    Market dashboard
                </a>

                <a href="http://127.0.0.1:3000/backtest">
                    Index dashboard
                </a>

                <a href="/">Refresh reports</a>

            </nav>

            <h1>Nifty Options Performance</h1>

            <p>
                Historical simulation only · No real orders ·
                Same exploratory sample, not independent validation.
            </p>

            ${warnings.map(w =>
                `<p class="warning">${esc(w)}</p>`
            ).join('')}

            ${content}

            <p>
                Risk replay only filters completed baseline trades;
                strategy variants do not enforce capital constraints.
                Costs and fills are modeled.
                Report matching is not independent data validation.
            </p>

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

    try {

        const html = page();

        res.writeHead(200, {

            'Content-Type': 'text/html; charset=utf-8',

            'Cache-Control': 'no-store',

            'X-Content-Type-Options': 'nosniff'
        });

        res.end(html);

    } catch (e) {

        res.writeHead(500, {

            'Content-Type': 'text/plain; charset=utf-8'
        });

        res.end(
            'Unable to render reports. Check terminal.'
        );

        console.error(e.message);
    }

}).listen(3001, '127.0.0.1', () => {

    console.log(
        'Options dashboard: http://127.0.0.1:3001/'
    );
});
