
'use strict';

const http = require('node:http');
const assert = require('node:assert/strict');

const URL =
    'wss://ws-prices.indstocks.com/api/v1/ws/prices';

const MAX_AGE = 15000;
const MAX_FUTURE = 2000;

// ==========================================
// CONNECTION STATE
// ==========================================

function createState(ids) {

    return {
        connection: 'NOT_CONNECTED',
        attempts: 0,
        lastError: null,
        accepted: 0,
        rejected: {},

        quotes: Object.fromEntries(
            ids.map(id => [id, null])
        )
    };
}

// ==========================================
// VALIDATE INCOMING TICKS
// ==========================================

function ingest(s, raw, now = Date.now()) {

    function reject(reason) {

        s.rejected[reason] =
            (s.rejected[reason] || 0) + 1;

        return false;
    }

    let m;

    try {

        m = JSON.parse(raw.toString());

        if (typeof m === 'string') {
            m = JSON.parse(m);
        }

    } catch {

        return reject('INVALID_JSON');
    }

    if (m?.mode !== 'ltp') {

        return reject('OTHER_MESSAGE');
    }

    const matches = Object.keys(s.quotes)

        .filter(id =>

            String(m.instrument) === id ||

            String(m.instrument) ===
                id.split(':')[1]
        );

    if (matches.length !== 1) {

        return reject(
            'UNKNOWN_OR_AMBIGUOUS_ID'
        );
    }

    const id = matches[0];

    const price = m.data?.ltp;

    const ts = m.timestamp;

    if (
        !Number.isFinite(price) ||
        price <= 0 ||
        !Number.isSafeInteger(ts)
    ) {

        return reject('INVALID_FIELDS');
    }

    if (ts > now + MAX_FUTURE) {

        return reject('FUTURE_TIMESTAMP');
    }

    if (now - ts > MAX_AGE) {

        return reject('STALE_TIMESTAMP');
    }

    const prev = s.quotes[id];

    if (prev && ts <= prev.timestamp) {

        return reject(

            ts === prev.timestamp

                ? 'SAME_TIMESTAMP'

                : 'OUT_OF_ORDER'
        );
    }

    s.quotes[id] = {

        price,

        timestamp: ts,

        receivedAt: now
    };

    s.accepted++;

    return true;
}

// ==========================================
// LIVE FEED SNAPSHOT
// ==========================================

function snapshot(s, now = Date.now()) {

    return {

        ...s,

        generatedAt:
            new Date(now).toISOString(),

        paperUpdates: 'DISABLED',

        timestampMeaning:
            'Provider timestamp; exchange freshness unverified',

        quotes: Object.fromEntries(

            Object.entries(s.quotes)

                .map(([id, q]) => [id, {

                    identity: 'UNVERIFIED',

                    price: q?.price ?? null,

                    providerTime: q

                        ? new Date(
                            q.timestamp
                        ).toISOString()

                        : null,

                    receivedAt: q

                        ? new Date(
                            q.receivedAt
                        ).toISOString()

                        : null,

                    ageSeconds: q

                        ? Math.max(
                            0,
                            (now - q.timestamp) / 1000
                        )

                        : null,

                    status: !q

                        ? 'NO_TICK'

                        : s.connection !== 'CONNECTED'

                            ? 'DISCONNECTED'

                            : now - q.timestamp > MAX_AGE

                                ? 'STALE'

                                : 'RECENT_PROVIDER_TIMESTAMP'

                }])
        )
    };
}

// ==========================================
// READ-ONLY WEB DASHBOARD
// ==========================================

function page(s) {

    const safe = JSON.stringify(
        snapshot(s), null, 2
    )

        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');

    return `
        <!doctype html>

        <html lang="en">

        <head>

            <meta charset="utf-8">

            <meta name="viewport"
                content="width=device-width,initial-scale=1">

            <meta http-equiv="refresh" content="3">

            <title>Nifty Live Feed</title>

            <style>

                body {
                    background: #0b1220;
                    color: #e3eaf5;
                    font: 16px system-ui;
                    margin: 24px;
                }

                main {
                    max-width: 1000px;
                    margin: auto;
                }

                a {
                    color: #93c5fd;
                }

                pre {
                    background: #142033;
                    padding: 20px;
                    border-radius: 12px;
                    overflow: auto;
                    line-height: 1.5;
                }

            </style>

        </head>

        <body>

            <main>

                <nav>

                    <a href="http://127.0.0.1:3000/">
                        Market
                    </a>

                    ·

                    <a href="http://127.0.0.1:3002/">
                        Paper account
                    </a>

                </nav>

                <h1>Live price feed diagnostics</h1>

                <p>
                    Read-only · Refreshes every 3 seconds ·
                    No paper or real orders
                </p>

                <pre>${safe}</pre>

            </main>

        </body>

        </html>
    `;
}

// ==========================================
// OFFLINE TESTING
// ==========================================

function demo() {

    const now = 1795406700000;

    const id = 'NIDX:40000001';

    const s = createState([
        id,
        'NFO:12345'
    ]);

    const msg = (

        timestamp,

        instrument = '40000001',

        ltp = 25500

    ) => JSON.stringify({

        mode: 'ltp',

        instrument,

        timestamp,

        data: { ltp }
    });

    assert.equal(
        ingest(s, msg(now), now),
        true
    );

    assert.equal(
        ingest(s, msg(now), now),
        false
    );

    assert.equal(
        ingest(s, msg(now - 1000), now),
        false
    );

    assert.equal(
        ingest(s, msg(now - 20000), now),
        false
    );

    assert.equal(
        ingest(s, msg(now + 3000), now),
        false
    );

    assert.equal(
        ingest(s, msg(now, '999'), now),
        false
    );

    assert.equal(
        ingest(s, msg(now, '12345', -1), now),
        false
    );

    assert.equal(
        ingest(s, 'bad json', now),
        false
    );

    assert.equal(

        ingest(

            s,

            JSON.stringify(
                msg(now, '12345', 80)
            ),

            now

        ),

        true
    );

    s.connection = 'CONNECTED';

    assert.equal(

        snapshot(s, now).quotes[id].status,

        'RECENT_PROVIDER_TIMESTAMP'
    );

    assert.equal(

        snapshot(s, now + 16000)
            .quotes[id].status,

        'STALE'
    );

    s.connection = 'DISCONNECTED';

    assert.equal(

        snapshot(s, now).quotes[id].status,

        'DISCONNECTED'
    );

    assert.equal(s.accepted, 2);

    console.log(
        'PASS: synthetic tick validation and status tests; no network'
    );

    console.log(
        JSON.stringify(s.rejected, null, 2)
    );
}

// ==========================================
// LIVE WEBSOCKET CONNECTION
// ==========================================

function start(ids) {

    const token = process.env.INDSTOCKS_TOKEN;

    if (!token) {

        throw Error('INDSTOCKS_TOKEN missing');
    }

    if (!ids.length) {

        ids = ['NIDX:40000001'];
    }

    if (

        ids.length > 10 ||

        ids.some(x =>
            !/^(NIDX|NFO):\d+$/.test(x)
        ) ||

        new Set(
            ids.map(x => x.split(':')[1])
        ).size !== ids.length

    ) {

        throw Error(
            'Use up to 10 NIDX/NFO tokens with unique numeric IDs'
        );
    }

    const WS = require('ws');

    const s = createState(ids);

    let socket, retry, heartbeat;

    let failures = 0;

    let stopping = false;

    let fatal = false;

    // Local dashboard server

    const server = http.createServer(
        (req, res) => {

            if (
                req.method !== 'GET' ||
                req.url !== '/'
            ) {

                res.writeHead(404);

                return res.end('Not found');
            }

            res.writeHead(200, {

                'Content-Type':
                    'text/html; charset=utf-8',

                'Cache-Control': 'no-store'
            });

            res.end(page(s));
        }
    );

    // ======================================
    // CONNECT AND SUBSCRIBE
    // ======================================

    function connect() {

        if (stopping || fatal) return;

        s.connection = 'CONNECTING';

        s.attempts++;

        const w = socket = new WS(URL, {

            headers: {
                Authorization: token
            },

            handshakeTimeout: 15000,

            maxPayload: 1024 * 1024
        });

        let alive = true;

        w.on('open', () => {

            s.connection = 'CONNECTED';

            console.log(

                'Connected; subscription requested:',

                ids.join(', ')
            );

            w.send(

                JSON.stringify({

                    action: 'subscribe',

                    mode: 'ltp',

                    instruments: ids
                }),

                e => {

                    if (e) w.terminate();
                }
            );

            // Heartbeat monitoring

            heartbeat = setInterval(() => {

                if (!alive) {

                    return w.terminate();
                }

                alive = false;

                if (w.readyState === WS.OPEN) {

                    w.ping();
                }

            }, 15000);
        });

        w.on('pong', () => {

            alive = true;
        });

        w.on('message', raw => {

            if (ingest(s, raw)) {

                failures = 0;

                s.lastError = null;
            }
        });

        // Authentication and rate-limit errors

        w.on(
            'unexpected-response',
            (_req, res) => {

                s.lastError =
                    'Handshake HTTP ' + res.statusCode;

                if (
                    [401, 403, 429, 513]
                        .includes(res.statusCode)
                ) {

                    fatal = true;
                }

                res.resume();

                w.terminate();
            }
        );

        w.on('error', () => {

            s.lastError ||= 'Socket error';
        });

        // ==================================
        // AUTOMATIC RECONNECTION
        // ==================================

        w.on('close', code => {

            clearInterval(heartbeat);

            if (stopping) return;

            if (

                fatal ||

                [1008, 4001, 4003].includes(code) ||

                ++failures > 6

            ) {

                s.connection =
                    'STOPPED_CHECK_TOKEN_OR_FEED';

                console.log(
                    'Reconnect stopped. Check status page.'
                );

                return;
            }

            const wait = Math.min(

                60000,

                2000 * 2 ** (failures - 1)
            );

            s.connection = 'RECONNECT_WAIT';

            console.log(

                'Disconnected; retry in',

                wait / 1000,

                'seconds'
            );

            retry = setTimeout(connect, wait);
        });
    }

    // ======================================
    // SAFE SHUTDOWN
    // ======================================

    function stop() {

        stopping = true;

        clearInterval(heartbeat);

        clearTimeout(retry);

        socket?.terminate();

        server.close();
    }

    server.on('error', () => {

        console.error(
            'Cannot listen on port 3003'
        );

        stop();

        process.exitCode = 1;
    });

    server.listen(3003, '127.0.0.1', () => {

        console.log(
            'Live feed dashboard: http://127.0.0.1:3003/'
        );

        connect();
    });

    process.once('SIGINT', stop);

    process.once('SIGTERM', stop);
}

// ==========================================
// COMMAND LINE EXECUTION
// ==========================================

if (require.main === module) {

    try {

        const [cmd, ...ids] =
            process.argv.slice(2);

        if (cmd === 'demo') {

            demo();

        } else if (cmd === 'live') {

            start(ids);

        } else {

            throw Error(
                'Use demo or live [NIDX:token NFO:token ...]'
            );
        }

    } catch (e) {

        console.error(e.message);

        process.exitCode = 1;
    }
}

module.exports = {

    createState,

    ingest,

    snapshot,

    page
};
