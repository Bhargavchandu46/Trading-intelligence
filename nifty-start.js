
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const ROOT = __dirname;

const env = { ...process.env };

// Offline services do not need the broker token.

for (const k of Object.keys(env)) {

    if (k.toUpperCase() === 'INDSTOCKS_TOKEN') {
        delete env[k];
    }
}

// ==========================================
// APPLICATION SERVICES
// ==========================================

const dashboards = [

    ['Market', 'dashboard.js', [], 3000],

    ['Options', 'nifty-options-dashboard.js', [], 3001],

    ['Paper', 'nifty-paper-dashboard.js', [], 3002]
];

const liveServices = [

    ['Stream', 'nifty-live-stream.js', ['live'], 3003],

    ['Research', 'nifty-monitor.js', [], null]
];

const children = [];

let stopping = false;

function check(ok, message) {

    if (!ok) throw Error(message);
}

// ==========================================
// OFFLINE READINESS CHECKS
// ==========================================

function run(file, args = []) {

    const r = spawnSync(

        process.execPath,

        [file, ...args],

        {
            cwd: ROOT,
            env,
            stdio: 'inherit',
            timeout: 30000
        }
    );

    check(

        !r.error && r.status === 0,

        `Check failed: ${file} ${args.join(' ')}`
    );
}

function readiness() {

    const files = [...new Set([

        ...dashboards.map(x => x[1]),

        ...liveServices.map(x => x[1]),

        'nifty-paper-trading.js',

        'nifty-paper-auto.js',

        'nifty-backtest.js',

        'nifty-alerts.js'
    ])];

    for (const f of files) {

        run('--check', [f]);
    }

    run('nifty-paper-trading.js', ['demo']);

    run('nifty-live-stream.js', ['demo']);

    run('nifty-paper-auto.js', ['demo']);

    run('nifty-monitor.js', ['--dry-run']);

    // Check report availability.

    for (const f of [

        'nifty-historical-multisession.json',

        'nifty-intelligence.json',

        'nifty-archive-backtest.json',

        'nifty-options-backtest.json',

        'nifty-risk-replay.json',

        'nifty-strategy-filters.json',

        'nifty-paper-trading.json'

    ]) {

        try {

            JSON.parse(

                fs.readFileSync(

                    path.join(ROOT, 'reports', f),

                    'utf8'

                ).replace(/^\uFEFF/, '')
            );

            console.log('JSON readable:', f);

        } catch {

            console.warn(
                'REPORT WARNING: missing or invalid:', f
            );
        }
    }

    console.log(

        'PASS: offline checks; no live feed or report freshness verification.'
    );
}

// ==========================================
// PORT AVAILABILITY VALIDATION
// ==========================================

function free(port) {

    return new Promise((resolve, reject) => {

        const s = net.createServer();

        s.once('error', () => reject(

            Error(

                `Port ${port} unavailable. ` +

                'Stop its existing server manually.'
            )
        ));

        s.listen(

            port,

            '127.0.0.1',

            () => s.close(resolve)
        );
    });
}

// ==========================================
// LIVE MODE SAFETY CHECKS
// ==========================================

function liveCheck() {

    check(

        process.env.INDSTOCKS_TOKEN?.trim(),

        'INDSTOCKS_TOKEN missing'
    );

    require.resolve('ws');

    const pkg = JSON.parse(

        fs.readFileSync(

            path.join(ROOT, 'package.json'),

            'utf8'
        )
    );

    check(

        pkg.scripts?.['nifty:research'],

        'Missing npm script nifty:research'
    );

    const cal = JSON.parse(

        fs.readFileSync(

            path.join(ROOT, 'nifty-calendar.json'),

            'utf8'
        )
    );

    const ist = new Date(

        Date.now() + 19800000
    );

    const d = ist.toISOString().slice(0, 10);

    const time =

        ist.getUTCHours() * 60 +

        ist.getUTCMinutes();

    check(

        cal.validFrom <= d &&

        d <= cal.validThrough &&

        Array.isArray(cal.holidays),

        'Calendar coverage unavailable'
    );

    const extra = (

        process.env.NIFTY_HOLIDAYS || ''

    ).split(',').map(x => x.trim());

    check(

        ist.getUTCDay() !== 0 &&

        ist.getUTCDay() !== 6 &&

        !cal.holidays.includes(d) &&

        !extra.includes(d),

        'Not a regular trading day'
    );

    check(

        time >= 9 * 60 + 15 &&

        time < 15 * 60 + 30,

        'Start live mode between 09:15 and 15:30 IST'
    );
}

// ==========================================
// SHUTDOWN SERVICES
// ==========================================

function stop(code = 0) {

    if (stopping) return;

    stopping = true;

    for (const c of children) {

        if (

            !c.pid ||

            c.exitCode !== null ||

            c.signalCode !== null

        ) continue;

        try {

            if (process.platform === 'win32') {

                spawnSync(

                    'taskkill',

                    [
                        '/PID',
                        String(c.pid),
                        '/T',
                        '/F'
                    ],

                    {
                        stdio: 'ignore',
                        timeout: 5000
                    }
                );

                if (c.exitCode === null) {
                    c.kill();
                }

            } else {

                process.kill(-c.pid, 'SIGTERM');
            }

        } catch {

            try {

                c.kill();

            } catch {}
        }
    }

    process.exitCode = code;

    console.log(

        'Shutdown requested for launcher-owned services.'
    );
}

// ==========================================
// START INDIVIDUAL SERVICE
// ==========================================

function launch(service, live = false) {

    const [name, file, args] = service;

    const c = spawn(

        process.execPath,

        [file, ...args],

        {
            cwd: ROOT,

            env: live ? process.env : env,

            stdio: 'inherit',

            detached: process.platform !== 'win32'
        }
    );

    children.push(c);

    c.once('error', () => {

        console.error(name + ' failed to start');

        stop(1);
    });

    c.once('exit', (code, signal) => {

        if (!stopping) {

            console.error(

                `${name} exited: ${code ?? signal}`
            );

            stop(1);
        }
    });
}

// ==========================================
// DASHBOARD HEALTH CHECK
// ==========================================

async function health(port, route = '/') {

    const url =

        `http://127.0.0.1:${port}${route}`;

    for (

        let i = 0;

        i < 20 && !stopping;

        i++

    ) {

        try {

            const r = await fetch(url, {

                signal: AbortSignal.timeout(1000)
            });

            await r.text();

            if (r.ok) {

                console.log('HTTP OK:', url);

                return;
            }

        } catch {}

        await delay(400);
    }

    throw Error('HTTP check failed: ' + url);
}

// ==========================================
// APPLICATION STARTUP
// ==========================================

async function main() {

    const [mode = 'offline', ...extra] =

        process.argv.slice(2);

    check(

        !extra.length &&

        ['check', 'offline', 'live'].includes(mode),

        'Use check, offline or live'
    );

    if (mode === 'check') {

        return readiness();
    }

    const live = mode === 'live';

    if (live) liveCheck();

    const services = live

        ? [...dashboards, ...liveServices]

        : dashboards;

    // Validate files and ports before startup.

    for (const [, file, , port] of services) {

        check(

            fs.existsSync(path.join(ROOT, file)),

            'Missing file: ' + file
        );

        if (port) await free(port);
    }

    // Start all dashboards.

    for (const s of dashboards) {

        launch(s);
    }

    for (const [, , , port] of dashboards) {

        await health(port);
    }

    await health(3000, '/backtest');

    // Start live monitoring only when requested.

    if (live) {

        for (const s of liveServices) {

            launch(s, true);
        }

        await health(3003);

        console.log(

            'Live diagnostics only. Verify ticks separately. ' +

            'Stop after closing research cycle.'
        );
    }

    console.log(

        'Dashboards reachable. ' +

        'Automatic paper execution disabled. ' +

        'Ctrl+C to stop.'
    );
}

process.once('SIGINT', () => stop());

process.once('SIGTERM', () => stop());

main().catch(e => {

    if (!stopping) console.error(e.message);

    stop(1);
});
