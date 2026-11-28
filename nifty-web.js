
'use strict';

const http = require('node:http');

const routes = new Map([
    ['/market', [3000, '/']],
    ['/backtest', [3000, '/backtest']],
    ['/options', [3001, '/']],
    ['/paper', [3002, '/']],
    ['/stream', [3003, '/']]
]);

const nav = `
    <nav style="
        padding:12px;
        display:flex;
        gap:16px;
        flex-wrap:wrap;
        background:#142033
    ">
        <a href="/">Home</a>
        <a href="/market">Market</a>
        <a href="/backtest">Backtest</a>
        <a href="/options">Options</a>
        <a href="/paper">Paper</a>
        <a href="/stream">Stream</a>
    </nav>
`;

const wrap = body => `
    <!doctype html>
    <html lang="en">

    <meta charset="utf-8">

    <meta name="viewport"
        content="width=device-width,initial-scale=1">

    <title>Nifty Intelligence</title>

    <style>
        body {
            background: #0b1220;
            color: #e3eaf5;
            font: 16px system-ui;
            margin: 24px;
        }

        a {
            color: #93c5fd;
        }

        main {
            max-width: 900px;
            margin: 30px auto;
        }

        section {
            background: #142033;
            padding: 20px;
            border-radius: 12px;
        }
    </style>

    ${nav}

    <main>
        ${body}
    </main>

    </html>
`;

// ==========================================
// REWRITE LOCAL DASHBOARD LINKS
// ==========================================

function rewrite(html, route) {

    const links = {

        'http://127.0.0.1:3000/': '/market',

        'http://127.0.0.1:3000/backtest': '/backtest',

        'http://127.0.0.1:3001/': '/options',

        'http://127.0.0.1:3002/': '/paper',

        'http://127.0.0.1:3003/': '/stream',

        '/backtest': '/backtest',

        '/': route === '/backtest'
            ? '/market'
            : route
    };

    return html.replace(

        /href=(["'])([^"']+)\1/g,

        (all, q, url) => Object.hasOwn(links, url)

            ? `href=${q}${links[url]}${q}`

            : all

    ).replace(

        /<body\b[^>]*>/i,

        m => m + nav
    );
}

// ==========================================
// HTTP RESPONSE
// ==========================================

function send(res, status, body) {

    res.writeHead(status, {

        'Content-Type':
            'text/html; charset=utf-8',

        'Cache-Control': 'no-store',

        'X-Content-Type-Options': 'nosniff',

        'Content-Security-Policy':
            "default-src 'none'; " +
            "style-src 'unsafe-inline'; " +
            "img-src 'self' data:; " +
            "frame-ancestors 'none'; " +
            "base-uri 'none'; " +
            "form-action 'none'"
    });

    res.end(body);
}

// ==========================================
// UNIFIED WEB SERVER
// ==========================================

function createServer() {

    return http.createServer((req, res) => {

        const pathname = new URL(
            req.url,
            'http://127.0.0.1:8080'
        ).pathname;

        if (req.method !== 'GET') {

            return send(

                res,

                405,

                wrap('<h1>Read-only gateway</h1>')
            );
        }

        // HOME PAGE

        if (pathname === '/') {

            return send(

                res,

                200,

                wrap(`

                    <h1>Nifty Intelligence</h1>

                    <section>

                        <h2>Cloud migration preview</h2>

                        <p>
                            Local development only.
                            Multi-user authentication and
                            isolation are not implemented.
                            No real orders.
                        </p>

                        <p>
                            Use the navigation to open
                            the existing dashboards.
                        </p>

                    </section>
                `)
            );
        }

        const target = routes.get(pathname);

        if (!target) {

            return send(

                res,

                404,

                wrap('<h1>Page not found</h1>')
            );
        }

        let finished = false;

        // HANDLE UNAVAILABLE DASHBOARD

        const fail = () => {

            if (!finished) {

                finished = true;

                send(

                    res,

                    503,

                    wrap(`

                        <h1>Dashboard unavailable</h1>

                        <p>
                            Start the relevant local
                            service using nifty-start.js.
                            No new data was generated.
                        </p>
                    `)
                );
            }
        };

        // FORWARD REQUEST TO EXISTING DASHBOARD

        const upstream = http.get({

            hostname: '127.0.0.1',

            port: target[0],

            path: target[1],

            timeout: 5000

        }, r => {

            const chunks = [];

            let bytes = 0;

            r.on('data', chunk => {

                bytes += chunk.length;

                if (bytes > 5 * 1024 * 1024) {

                    r.destroy();

                    fail();

                } else {

                    chunks.push(chunk);
                }
            });

            r.on('error', fail);

            r.on('aborted', fail);

            r.on('end', () => {

                if (finished) return;

                finished = true;

                if (

                    r.statusCode !== 200 ||

                    !String(
                        r.headers['content-type']
                    ).includes('text/html')

                ) {

                    return send(

                        res,

                        502,

                        wrap(
                            '<h1>Dashboard returned an error</h1>'
                        )
                    );
                }

                send(

                    res,

                    200,

                    rewrite(

                        Buffer.concat(chunks)
                            .toString('utf8'),

                        pathname
                    )
                );
            });
        });

        upstream.on('timeout', () => {

            upstream.destroy();

            fail();
        });

        upstream.on('error', fail);
    });
}

// ==========================================
// START SERVER
// ==========================================

if (require.main === module) {

    createServer().listen(

        8080,

        '127.0.0.1',

        () => console.log(

            'Nifty Intelligence: ' +
            'http://127.0.0.1:8080/ (local only)'
        )
    );
}

module.exports = {
    createServer,
    rewrite
};
