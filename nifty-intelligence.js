const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

function buildIntelligence(dir) {
    const warnings = [];
    const fingerprints = {};
    const read = name => {
        try { const raw = fs.readFileSync(path.join(dir, name)); fingerprints[name] = createHash('sha256').update(raw).digest('hex'); return JSON.parse(raw.toString('utf8')); }
        catch (e) { if (!(name in fingerprints)) fingerprints[name] = null; warnings.push(`${name}: missing or unreadable`); return null; }
    };
    const t = read('nifty-technical.json');
    if (!t || !t.tradingDate || !Number.isFinite(Date.parse(t.sessionEndExclusive))) {
        throw new Error('Valid technical report required');
    }
    const date = t.tradingDate;
    const cutoff = t.sessionEndExclusive;
    const matches = (d, c) => d === date && Number.isFinite(Date.parse(c)) && Date.parse(c) === Date.parse(cutoff);
    const aligned = (name, report, through = report?.technicalThrough) => {
        if (!report) return null;
        if (!matches(report.tradingDate, through)) {
            warnings.push(`${name}: different session or cutoff; excluded`);
            return null;
        }
        return report;
    };
    const f = aligned('Futures', read('nifty-futures.json'));
    const s = aligned('Sectors', read('nifty-sectors.json'));
    const st = aligned('Structure', read('nifty-structure.json'));
    const h0 = read('nifty-historical-multisession.json');
    const h = aligned('History', h0, h0?.sessionEndExclusive);
    if (t.latestRequestedSessionAvailable === false) warnings.push('Latest requested session unavailable; earlier session shown.');
    const candidates = fs.readdirSync(dir).filter(n => /^nifty-research-.*\.json$/.test(n)).map(name => ({ name, data: read(name) })).filter(x => Number.isFinite(Date.parse(x.data?.dataQuality?.optionChainRetrievedAt))).sort((a,b) => Date.parse(b.data.dataQuality.optionChainRetrievedAt) - Date.parse(a.data.dataQuality.optionChainRetrievedAt));
    const latest = candidates[0];
    const q = latest?.data?.dataQuality;
    const r = matches(q?.technicalTradingDate, q?.technicalThrough) ? latest.data : null;
    if (!r) warnings.push('Latest option-chain research missing or not aligned to technical cutoff; excluded.');
    const c0 = read('nifty-comparison.json');
    const currentFile = c0?.currentSnapshot || c0?.currentFile;
    const c = r && c0 && typeof currentFile === 'string' && path.basename(currentFile) === latest.name && c0.expiry === r.market?.expiry ? c0 : null;
    if (c0 && !c) warnings.push('Comparison cannot be matched to latest snapshot and expiry; excluded.');
    if (s && s.coverage !== 'COMPLETE') warnings.push(`Sector coverage: ${s.availableCount ?? '?'} / ${s.requestedCount ?? '?'} indices.`);
    warnings.push('Exchange-side option-chain freshness and time alignment remain unverified.');
    const direction = value => value === 'SIDEWAYS / MIXED' ? 'MIXED' : ['BULLISH','BEARISH','MIXED'].includes(value) ? value : 'UNAVAILABLE';
    const five = t.analysis?.['5minute'];
    const fifteen = t.analysis?.['15minute'];
    const a = direction(five?.trend), b = direction(fifteen?.trend);
    const trend = h && a !== 'UNAVAILABLE' && b !== 'UNAVAILABLE' ? (a === b ? a : 'MIXED') : 'UNAVAILABLE';
    const structure = direction(st?.overallStructure);
    const num = v => Number.isFinite(v) ? v : null;
    const futuresDirection = Number.isFinite(f?.futuresClose) && Number.isFinite(f?.vwap) && f.vwap > 0 ? (f.futuresClose > f.vwap ? 'BULLISH' : f.futuresClose < f.vwap ? 'BEARISH' : 'MIXED') : 'UNAVAILABLE';
    const evidence = { technical: trend, structure, futuresVWAP: futuresDirection };
    const values = Object.values(evidence);
    const consensus = values.includes('UNAVAILABLE') ? 'INSUFFICIENT DATA' : values.every(v => v === 'BULLISH') ? 'BULLISH AGREEMENT' : values.every(v => v === 'BEARISH') ? 'BEARISH AGREEMENT' : 'MIXED OBSERVATIONS';
    const sectors = Array.isArray(s?.sectors) ? s.sectors.filter(x => Number.isFinite(x.changePercent)) : [];
    const breadth = { advancing: sectors.filter(x => x.changePercent > 0).length, declining: sectors.filter(x => x.changePercent < 0).length, unchanged: sectors.filter(x => x.changePercent === 0).length, observed: sectors.length };
    const d = r?.derivatives;
    const report = {
        generatedAt: new Date().toISOString(), tradingDate: date,
        technicalThrough: cutoff, sessionComplete: t.sessionComplete ?? null,
        freshness: 'UNVERIFIED', consensus, evidence,
        technical: { close: num(five?.close), rsi5m: num(five?.rsi14), rsi15m: num(fifteen?.rsi14), macd5m: num(five?.macd), macd15m: num(fifteen?.macd) },
        futures: f ? { contract: f.contract, close: num(f.futuresClose), vwap: num(f.vwap), position: f.vwapPosition } : null,
        marketStructure: st ? { fiveMinute: st.analysis?.['5minute'], fifteenMinute: st.analysis?.['15minute'] } : null,
        sectors: s ? { coverage: s.coverage, breadth, niftyChangePercent: num(s.niftyChangePercent), bank: s.bank, vix: s.vix, strongest: [...sectors].sort((a,b) => b.changePercent-a.changePercent)[0] ?? null, weakest: [...sectors].sort((a,b) => a.changePercent-b.changePercent)[0] ?? null, unavailable: s.unavailable } : null,
        derivatives: r ? { snapshot: latest.name, retrievedAt: q.optionChainRetrievedAt, expiry: r.market?.expiry, atm: r.market?.atmStrike, rangePCR: num(d?.rangePCR), totalCallOI: num(d?.totalCallOI), totalPutOI: num(d?.totalPutOI), atmCallPremium: num(d?.atmCallPremium), atmPutPremium: num(d?.atmPutPremium), topCallOI: d?.topCallOI, topPutOI: d?.topPutOI } : null,
        comparison: c ? { status: c.status, expiry: c.expiry, marketSummary: c.marketSummary ?? null } : null,
        sourceResearchFile: latest?.name ?? null,
        sourceFingerprints: Object.fromEntries(Object.entries(fingerprints).filter(([name]) => !/^nifty-research-.*\.json$/.test(name) || name === latest?.name)),
        warnings,
        methodology: 'Agreement of technical trend, confirmed market structure and futures VWAP position. Not a probability, forecast or trading signal.'
    };
    return report;
}

if (require.main === module) {
    try {
        const dir = path.join(__dirname, 'reports');
        const report = buildIntelligence(dir);
        const output = path.join(dir, 'nifty-intelligence.json');
        const temp = output + '.tmp';
        fs.writeFileSync(temp, JSON.stringify(report, null, 2));
        fs.renameSync(temp, output);
        console.log('\n===== NIFTY CONSOLIDATED INTELLIGENCE =====');
        console.log('Trading date:', report.tradingDate);
        console.log('Technical through (IST):', new Date(report.technicalThrough).toLocaleString('en-IN', {timeZone:'Asia/Kolkata'}));
        console.log('Directional agreement:', report.consensus);
        console.table([report.evidence]);
        console.table([report.technical]);
        if (report.futures) console.table([report.futures]);
        if (report.sectors) console.table([report.sectors.breadth]);
        if (report.derivatives) console.log('Range PCR:', report.derivatives.rangePCR);
        console.log('Snapshot comparison:', report.comparison?.status ?? 'UNAVAILABLE');
        report.warnings.forEach(w => console.warn('WARNING:', w));
        console.log('Report saved:', output);
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
module.exports = { buildIntelligence };
