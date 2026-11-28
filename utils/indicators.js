
function average(values) {
    return values.reduce((sum, value) => sum + value, 0)
        / values.length;
}

// Exponential Moving Average
function ema(values, period) {

    if (values.length < period) return [];

    const multiplier = 2 / (period + 1);

    let previousEMA = average(values.slice(0, period));

    const result = [previousEMA];

    for (let i = period; i < values.length; i++) {

        previousEMA =
            (values[i] - previousEMA) * multiplier
            + previousEMA;

        result.push(previousEMA);
    }

    return result;
}

// Wilder's smoothing
function wilder(values, period) {

    if (values.length < period) return null;

    let result = average(values.slice(0, period));

    for (let i = period; i < values.length; i++) {

        result =
            (result * (period - 1) + values[i]) / period;
    }

    return result;
}

// Relative Strength Index
function rsi(values, period = 14) {

    if (values.length <= period) return null;

    const gains = [];
    const losses = [];

    for (let i = 1; i < values.length; i++) {

        const change = values[i] - values[i - 1];

        gains.push(Math.max(change, 0));
        losses.push(Math.max(-change, 0));
    }

    const avgGain = wilder(gains, period);
    const avgLoss = wilder(losses, period);

    if (avgGain === 0 && avgLoss === 0) return 50;
    if (avgLoss === 0) return 100;

    const rs = avgGain / avgLoss;

    return 100 - (100 / (1 + rs));
}

// Moving Average Convergence Divergence
function macd(values) {

    if (values.length < 34) return null;

    const fast = ema(values, 12);
    const slow = ema(values, 26);

    const macdLine = slow.map(
        (value, index) => fast[index + 14] - value
    );

    const signalLine = ema(macdLine, 9);

    const latestMACD = macdLine.at(-1);
    const latestSignal = signalLine.at(-1);

    return {
        macd: latestMACD,
        signal: latestSignal,
        histogram: latestMACD - latestSignal
    };
}

// Average True Range
function atr(candles, period = 14) {

    if (candles.length <= period) return null;

    const trueRanges = [];

    for (let i = 1; i < candles.length; i++) {

        const current = candles[i];
        const previousClose = candles[i - 1].close;

        const trueRange = Math.max(
            current.high - current.low,
            Math.abs(current.high - previousClose),
            Math.abs(current.low - previousClose)
        );

        trueRanges.push(trueRange);
    }

    return wilder(trueRanges, period);
}

// Identify confirmed swing highs and lows
function swingLevels(candles, strength = 2) {

    const highs = [];
    const lows = [];

    for (let i = strength;
        i < candles.length - strength;
        i++) {

        const current = candles[i];

        const neighbours = candles
            .slice(i - strength, i + strength + 1)
            .filter((_, index) => index !== strength);

        if (neighbours.every(c => current.high > c.high)) {
            highs.push({
                time: current.time,
                price: current.high
            });
        }

        if (neighbours.every(c => current.low < c.low)) {
            lows.push({
                time: current.time,
                price: current.low
            });
        }
    }

    return { highs, lows };
}

module.exports = {
    ema,
    rsi,
    macd,
    atr,
    swingLevels
};
