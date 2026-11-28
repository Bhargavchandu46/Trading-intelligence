
'use strict';

// Offline research only.
// Replays completed baseline trades; never sends orders.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const DEFAULTS = Object.freeze({
    capital: 50000,
    riskPercent: 2,
    dailyPercent: 4,
    allocationPercent: 30,
    maxTrades: 3,
    maxConsecutiveLosses: 2
});

const round = x =>
    Math.round((x + Number.EPSILON) * 100) / 100;

const fail = msg => {
    throw new Error(msg);
};

// ==========================================
// CONFIGURATION VALIDATION
// ==========================================

function validateConfig(c) {

    if (!Number.isFinite(c.capital) || c.capital <= 0) {
        fail('Capital must be positive');
    }

    for (const k of [
        'riskPercent',
        'dailyPercent',
        'allocationPercent'
    ]) {

        if (
            !Number.isFinite(c[k]) ||
            c[k] <= 0 ||
            c[k] > 100
        ) {
            fail(`${k} must be > 0 and <= 100`);
        }
    }

    for (const k of [
        'maxTrades',
        'maxConsecutiveLosses'
    ]) {

        if (!Number.isInteger(c[k]) || c[k] < 1) {
            fail(`${k} must be a positive integer`);
        }
    }
}

function parseConfig(args) {

    if (args.length > 6) {
        fail('Expected at most six numeric arguments');
    }

    const c = { ...DEFAULTS };

    Object.keys(c).forEach((k, i) => {

        if (args[i] !== undefined) {

            if (!args[i].trim()) {
                fail(`Empty ${k}`);
            }

            c[k] = Number(args[i]);
        }
    });

    validateConfig(c);

    return c;
}

// ==========================================
// PERFORMANCE METRICS
// ==========================================

function summarize(rows, initial) {

    let equity = initial;
    let peak = initial;
    let dd = 0;

    let wins = 0;
    let losses = 0;

    let profits = 0;
    let lossSum = 0;

    for (const t of rows) {

        const p = t.netINR;

        equity = round(equity + p);

        peak = Math.max(peak, equity);

        dd = Math.max(dd, peak - equity);

        if (p > 0) {

            wins++;
            profits += p;

        } else if (p < 0) {

            losses++;
            lossSum -= p;
        }
    }

    return {

        trades: rows.length,

        wins,

        losses,

        breakeven: rows.length - wins - losses,

        winRate: rows.length
            ? round(wins / rows.length * 100)
            : null,

        netINR: round(equity - initial),

        profitFactor: lossSum
            ? round(profits / lossSum)
            : null,

        maxClosedTradeDrawdownINR: round(dd),

        closingCapital: equity,

        returnPercent: initial
            ? round((equity - initial) / initial * 100)
            : null
    };
}

// ==========================================
// VALIDATE SOURCE BACKTEST REPORT
// ==========================================

function validateReport(r) {

    if (
        r.instrument !== 'NIFTY OPTIONS (simulation only)' ||
        r.sourceRun?.status !== 'FINISHED' ||
        !Array.isArray(r.trades) ||
        !Array.isArray(r.sourceRun?.dates) ||
        !Array.isArray(r.dayResults)
    ) {
        fail('Expected completed corrected options backtest report');
    }

    if (
        r.rules?.lots !== 1 ||
        !Number.isFinite(r.rules.slippagePerSide) ||
        r.rules.slippagePerSide < 0 ||
        !Number.isFinite(r.rules.roundTripCostINR) ||
        r.rules.roundTripCostINR < 0
    ) {
        fail('Expected one-lot report and valid costs');
    }

    const dates = r.sourceRun.dates;

    if (
        !dates.length ||
        new Set(dates).size !== dates.length ||
        dates.some((d, i) =>
            !/^\d{4}-\d{2}-\d{2}$/.test(d) ||
            (i && d <= dates[i - 1])
        )
    ) {
        fail('Invalid session dates');
    }

    const trades = [...r.trades].sort(
        (a, b) => a.entryTimestamp - b.entryTimestamp
    );

    if (
        trades.length !== r.metrics?.trades ||
        r.metrics.unverifiableSignals !== 0 ||
        r.sourceRun.sourceUnavailable?.length ||
        r.excluded?.length
    ) {
        fail('Baseline incomplete or unverifiable');
    }

    const ref = r.lotSizeReference;

    if (
        ref?.lotSize !== 65 ||
        ref.expiryFrom !== '2026-11-01' ||
        ref.expiryTo !== '2026-11-30' ||
        ref.circular !== 'NSE/FAOP/70616'
    ) {
        fail(
            'Unsupported lot-size reference: ' +
            'this replay supports corrected November 2026 report only'
        );
    }

    for (const [i, t] of trades.entries()) {

        if (
            !dates.includes(t.date) ||
            !['CE', 'PE'].includes(t.type) ||
            t.contract?.type !== t.type ||
            typeof t.contract?.symbol !== 'string' ||
            t.contract.lotSize !== 65 ||
            t.quantity !== 65 ||
            typeof t.contract.expiry !== 'string' ||
            t.contract.expiry < ref.expiryFrom ||
            t.contract.expiry > ref.expiryTo ||
            t.contract.expiry < t.date
        ) {
            fail(`Invalid contract or quantity at trade ${i + 1}`);
        }

        for (const k of [
            'entryTimestamp',
            'exitBarTimestamp',
            'entryPremium',
            'exitPremium',
            'entryFill',
            'exitFill',
            'stop',
            'netINR'
        ]) {

            if (!Number.isFinite(t[k])) {
                fail(`Invalid ${k} at trade ${i + 1}`);
            }
        }

        if (
            t.entryPremium <= 0 ||
            t.entryFill <= 0 ||
            t.exitFill < 0 ||
            t.exitPremium < 0 ||
            t.stop < 0 ||
            t.stop >= t.entryFill ||
            t.exitBarTimestamp < t.entryTimestamp
        ) {
            fail(`Invalid price or time at trade ${i + 1}`);
        }

        const start = Date.parse(
            t.date + 'T09:15:00+05:30'
        ) / 1000;

        const end = start + 75 * 300;

        if (
            !Number.isInteger(t.entryTimestamp) ||
            !Number.isInteger(t.exitBarTimestamp) ||
            t.entryTimestamp < start ||
            t.exitBarTimestamp >= end ||
            (t.entryTimestamp - start) % 300 ||
            (t.exitBarTimestamp - start) % 300
        ) {
            fail(`Invalid session timestamps at trade ${i + 1}`);
        }

        if (
            i &&
            t.entryTimestamp <= trades[i - 1].exitBarTimestamp
        ) {
            fail('Baseline trades overlap or share exit bar');
        }

        const slip = r.rules.slippagePerSide;

        const fee = r.rules.roundTripCostINR;

        if (
            Math.abs(
                t.entryFill - (t.entryPremium + slip)
            ) > 0.00001 ||

            Math.abs(
                t.exitFill - Math.max(0, t.exitPremium - slip)
            ) > 0.00001 ||

            Math.abs(
                t.netINR -
                ((t.exitFill - t.entryFill) * t.quantity - fee)
            ) > 0.011
        ) {
            fail(`P&L/fill mismatch at trade ${i + 1}`);
        }
    }

    for (const d of dates) {

        const day = r.dayResults.filter(
            x => x.date === d
        );

        if (
            day.length !== 1 ||
            day[0].coverage !== 'EVALUATED' ||
            day[0].trades !==
                trades.filter(t => t.date === d).length
        ) {
            fail(`Invalid coverage for ${d}`);
        }
    }

    const baseline = summarize(trades, 0);

    for (const k of [
        'trades',
        'wins',
        'losses',
        'netINR',
        'maxClosedTradeDrawdownINR',
        'profitFactor',
        'winRate'
    ]) {

        if (baseline[k] !== r.metrics[k]) {
            fail(`Baseline metric mismatch: ${k}`);
        }
    }

    return trades;
}

// ==========================================
// RISK MANAGEMENT ENGINE
// ==========================================

function replay(r, c) {

    validateConfig(c);

    const candidates = validateReport(r);

    const accepted = [];
    const rejected = [];
    const days = [];

    const equityCurve = [{
        trade: 0,
        equity: c.capital
    }];

    const rejectionCounts = {};

    let equity = c.capital;

    const fee = r.rules.roundTripCostINR;

    const slip = r.rules.slippagePerSide;

    for (const date of r.sourceRun.dates) {

        const openingCapital = equity;

        const dailyLimit = round(
            openingCapital * c.dailyPercent / 100
        );

        let pnl = 0;
        let count = 0;
        let streak = 0;
        let halted = null;
        let skipped = 0;

        for (
            const t of candidates.filter(x => x.date === date)
        ) {

            const entryCapital = round(
                t.entryFill * t.quantity
            );

            const requiredCapital = round(
                entryCapital + fee
            );

            const stopRisk = round(

                (
                    t.entryFill -
                    Math.max(0, t.stop - slip)
                ) * t.quantity + fee
            );

            const riskBudget = round(
                equity * c.riskPercent / 100
            );

            const allocationBudget = round(
                equity * c.allocationPercent / 100
            );

            const dailyRemaining = round(
                dailyLimit + pnl
            );

            const reasons = [];

            // 1. Trading halt validation

            if (halted) {
                reasons.push(halted);
            }

            // 2. Available capital validation

            if (requiredCapital > equity) {
                reasons.push('INSUFFICIENT_CAPITAL');
            }

            // 3. Capital allocation validation

            if (requiredCapital > allocationBudget) {
                reasons.push('ALLOCATION_LIMIT');
            }

            // 4. Per-trade risk validation

            if (stopRisk > riskBudget) {
                reasons.push('PER_TRADE_RISK');
            }

            // 5. Daily risk budget validation

            if (stopRisk > dailyRemaining) {
                reasons.push('DAILY_RISK_BUDGET');
            }

            const decision = {

                date,

                symbol: t.contract.symbol,

                entryTimestamp: t.entryTimestamp,

                quantity: t.quantity,

                entryFill: t.entryFill,

                stop: t.stop,

                capitalBefore: equity,

                entryCapital,

                requiredCapital,

                modeledStopRisk: stopRisk,

                riskBudget,

                allocationBudget,

                dailyRemaining
            };

            // Reject trade if any risk check fails

            if (reasons.length) {

                rejected.push({

                    ...decision,

                    reason: reasons[0],

                    allReasons: reasons
                });

                rejectionCounts[reasons[0]] =

                    (rejectionCounts[reasons[0]] || 0) + 1;

                skipped++;

                continue;
            }

            // Exit outcomes are used only after
            // the entry decision.
            // No new signals are synthesized.

            equity = round(equity + t.netINR);

            pnl = round(pnl + t.netINR);

            count++;

            streak = t.netINR < 0
                ? streak + 1
                : 0;

            accepted.push({

                ...decision,

                exitBarTimestamp: t.exitBarTimestamp,

                exitReason: t.exitReason,

                netINR: t.netINR,

                capitalAfter: equity
            });

            equityCurve.push({

                trade: accepted.length,

                date,

                equity
            });

            // Check daily trading halt conditions

            if (pnl <= -dailyLimit) {

                halted = 'DAILY_LOSS_HALT';

            } else if (
                streak >= c.maxConsecutiveLosses
            ) {

                halted = 'CONSECUTIVE_LOSS_HALT';

            } else if (count >= c.maxTrades) {

                halted = 'DAILY_TRADE_LIMIT';
            }
        }

        days.push({

            date,

            openingCapital,

            closingCapital: equity,

            netINR: pnl,

            accepted: count,

            rejected: skipped,

            haltReason: halted
        });
    }

    // ==========================================
    // CALCULATE FINAL PERFORMANCE
    // ==========================================

    const baseline = summarize(
        candidates,
        c.capital
    );

    const filtered = summarize(
        accepted,
        c.capital
    );

    // Baseline starts with the same capital only
    // for comparison, not enforcement.

    assert.equal(
        accepted.length + rejected.length,
        candidates.length
    );

    assert.equal(
        filtered.closingCapital,
        equity
    );

    return {

        mode: 'OFFLINE_BASELINE_TRADE_REPLAY',

        generatedAt: new Date().toISOString(),

        config: {
            ...c,
            maxLots: 1
        },

        sourceGeneratedAt: r.generatedAt,

        baseline,

        filtered,

        candidateTrades: candidates.length,

        rejectedTrades: rejected.length,

        previouslyOverlappingSignals:
            r.metrics.overlappingSignals,

        rejectionCounts,

        days,

        equityCurve,

        accepted,

        rejected,

        limitations: [

            'Only baseline completed trades replayed; skipped overlapping signals are not reconsidered.',

            'Fixed one lot: rejects rather than creates fractional lots.',

            'Risk and allocation are checked at modeled entry fill, before using exit outcome.',

            'Daily budget based on day-opening equity and realized daily P&L; profits can replenish the budget. A halt persists for that day.',

            'Stop-risk is an estimate, not a guaranteed maximum loss. Gaps and liquidity can breach limits.',

            'Fees and slippage inherited from baseline; not actual charges.',

            'Closed-trade equity only; no intrabar or mark-to-market drawdown.',

            'Lot-size reference inherited from corrected report; not independently fetched by this script.',

            'No broker requests, orders or live trading.'
        ]
    };
}

// ==========================================
// MAIN EXECUTION
// ==========================================

function main() {

    const c = parseConfig(
        process.argv.slice(2)
    );

    const dir = path.join(
        __dirname,
        'reports'
    );

    const source = path.join(
        dir,
        'nifty-options-backtest.json'
    );

    const raw = fs.readFileSync(
        source,
        'utf8'
    ).replace(/^\uFEFF/, '');

    const report = replay(
        JSON.parse(raw),
        c
    );

    report.sourceSHA256 = crypto
        .createHash('sha256')
        .update(raw)
        .digest('hex');

    const output = path.join(
        dir,
        'nifty-risk-replay.json'
    );

    fs.writeFileSync(
        output,
        JSON.stringify(report, null, 2) + '\n'
    );

    console.log(
        '===== OFFLINE RISK-FILTERED REPLAY ====='
    );

    console.table([

        {
            mode: 'BASELINE',
            ...report.baseline
        },

        {
            mode: 'RISK FILTERED',
            ...report.filtered
        }
    ]);

    console.log(
        'Candidate trades:',
        report.candidateTrades,
        'Rejected:',
        report.rejectedTrades
    );

    console.table(report.rejectionCounts);

    console.table(report.days);

    console.log('Report:', output);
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
    replay,
    parseConfig,
    DEFAULTS
};
