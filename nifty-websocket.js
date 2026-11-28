
const WebSocket = require('ws');

// ==========================================
// CONFIGURATION
// ==========================================

const token = process.env.INDSTOCKS_TOKEN;

if (!token) {
    console.error('INDSTOCKS_TOKEN is missing.');
    process.exit(1);
}

const URL =
    'wss://ws-prices.indstocks.com/api/v1/ws/prices';

// Candidate token: requires WebSocket verification

const instrument =
    process.env.NIFTY_WS_INSTRUMENT ||
    'NIDX:40000001';

const TEST_DURATION = 30000;

const subscription = {
    action: 'subscribe',
    mode: 'ltp',
    instruments: [instrument]
};

// ==========================================
// CONNECTION
// ==========================================

let connected = false;
let tickCount = 0;
let malformedCount = 0;
let timer;
let finished = false;

let firstTimestamp = null;
let lastTimestamp = null;
let lastPrice = null;

console.log('===== NIFTY WEBSOCKET TEST =====');
console.log('Instrument candidate:', instrument);
console.log('Connecting to INDstocks...');

const ws = new WebSocket(URL, {
    headers: {
        Authorization: token
    },
    handshakeTimeout: 15000
});

// ==========================================
// TEST SUMMARY
// ==========================================

function finish(reason) {

    if (finished) return;

    finished = true;

    clearTimeout(timer);

    console.log('\n===== WEBSOCKET SUMMARY =====');

    console.table([{
        connected,
        instrument,
        tickCount,
        malformedCount,
        firstTimestamp,
        lastTimestamp,
        lastPrice,
        reason
    }]);

    if (!connected) {

        console.log('Status: CONNECTION FAILED');

        process.exitCode = 1;

    } else if (tickCount === 0) {

        console.log('Status: NO TICKS OBSERVED');

        console.log(
            'Subscription validation is inconclusive.'
        );

        console.log(
            'Check market hours and instrument token.'
        );

        process.exitCode = 2;

    } else {

        console.log('Status: PRICE TICKS RECEIVED');

        console.log(
            'Instrument identity and exchange freshness ' +
            'still require verification.'
        );
    }

    if (
        ws.readyState === WebSocket.OPEN ||
        ws.readyState === WebSocket.CONNECTING
    ) {
        ws.terminate();
    }
}

// ==========================================
// CONNECTION SUCCESS
// ==========================================

ws.on('open', () => {

    connected = true;

    console.log('WebSocket connected successfully.');

    ws.send(JSON.stringify(subscription), error => {

        if (error) {

            console.error('Subscription send failed.');

            finish('SUBSCRIPTION SEND ERROR');

            return;
        }

        console.log('Subscription request sent:');
        console.log(subscription);
        console.log('Listening for price updates...');

        timer = setTimeout(() => {

            finish('TEST DURATION COMPLETED');

        }, TEST_DURATION);
    });
});

// ==========================================
// RECEIVE PRICE UPDATES
// ==========================================

ws.on('message', raw => {

    if (finished) return;

    const receivedAt = Date.now();

    try {

        let message = JSON.parse(raw.toString());

        // Handle double-encoded JSON if returned

        if (typeof message === 'string') {

            message = JSON.parse(message);
        }

        // Ignore non-price messages

        if (message.mode !== 'ltp') {

            console.log(
                'Non-price message:',
                message.mode || message.status || 'UNKNOWN'
            );

            return;
        }

        const expectedToken =
            instrument.split(':')[1];

        const receivedInstrument =
            String(message.instrument);

        if (
            receivedInstrument !== expectedToken &&
            receivedInstrument !== instrument
        ) {

            console.warn(
                'Unexpected instrument:',
                receivedInstrument
            );

            return;
        }

        const price = message.data?.ltp;
        const timestamp = message.timestamp;

        // Validate price

        if (!Number.isFinite(price) || price <= 0) {

            malformedCount++;

            console.warn('Invalid LTP received.');

            return;
        }

        // Validate timestamp

        if (
            !Number.isSafeInteger(timestamp) ||
            timestamp < 1000000000000 ||
            timestamp > receivedAt + 60000
        ) {

            malformedCount++;

            console.warn(
                'Invalid or unexpected timestamp.'
            );

            return;
        }

        const messageAgeMs =
            receivedAt - timestamp;

        tickCount++;

        lastPrice = price;

        firstTimestamp ??= timestamp;

        if (
            lastTimestamp !== null &&
            timestamp < lastTimestamp
        ) {

            console.warn(
                'Out-of-order timestamp detected.'
            );
        }

        lastTimestamp = timestamp;

        const feedTime = new Date(timestamp)
            .toLocaleString('en-IN', {
                timeZone: 'Asia/Kolkata'
            });

        console.log({
            tick: tickCount,
            instrument: receivedInstrument,
            ltp: price,
            feedTime,
            messageAgeMs,
            exchangeFreshness: 'UNVERIFIED'
        });

    } catch {

        malformedCount++;

        console.warn(
            'Unable to parse WebSocket message.'
        );
    }
});

// ==========================================
// ERROR HANDLING
// ==========================================

ws.on('error', error => {

    if (finished) return;

    console.error(
        'WebSocket error:',
        error.message.replaceAll(token, '[REDACTED]')
    );

    finish('CONNECTION ERROR');
});

ws.on('close', code => {

    if (finished) return;

    console.log('Connection closed. Code:', code);

    finish('CONNECTION CLOSED');
});

// ==========================================
// MANUAL STOP
// ==========================================

process.on('SIGINT', () => {

    finish('STOPPED BY USER');
});
