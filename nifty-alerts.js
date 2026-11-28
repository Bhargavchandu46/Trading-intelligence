const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const DIR = path.join(__dirname, 'reports');
const read = (dir, name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
const dateOf = ms => new Date(ms + 330 * 60000).toISOString().slice(0, 10);
const expectedNames = ['nifty-historical-multisession.json','nifty-technical.json','nifty-comparison.json','nifty-futures.json','nifty-sectors.json','nifty-structure.json'];
function validate(dir, r) {
    const cutoff = Date.parse(r.technicalThrough);
    if (!Number.isFinite(cutoff) || dateOf(cutoff) !== r.tradingDate) throw Error('Invalid intelligence cutoff');
    const latest = fs.readdirSync(dir).filter(n => /^nifty-research-.*\.json$/.test(n)).sort().at(-1) || null;
    if (r.sourceResearchFile !== latest) throw Error('Intelligence does not match latest research snapshot');
    for (const name of [...expectedNames, ...(latest ? [latest] : [])]) {
        let hash = null;
        try { hash = createHash('sha256').update(fs.readFileSync(path.join(dir,name))).digest('hex'); }
        catch(e) { if(e.code !== 'ENOENT') throw e; }
        if (!Object.hasOwn(r.sourceFingerprints || {},name) || r.sourceFingerprints[name] !== hash) throw Error('Source changed: ' + name);
    }
    return cutoff;
}
function observations(r) {
    const b = r.sectors?.breadth;
    const breadth = !b || !b.observed ? 'UNAVAILABLE' : b.advancing > b.declining ? 'ADVANCING DOMINANT' : b.declining > b.advancing ? 'DECLINING DOMINANT' : 'BALANCED';
    return { consensus:r.consensus || 'UNAVAILABLE', vwap:r.evidence?.futuresVWAP || 'UNAVAILABLE', breadth, quality: [r.consensus === 'INSUFFICIENT DATA' ? 'INSUFFICIENT DATA' : 'PRIMARY INPUTS AVAILABLE', r.sectors?.coverage || 'SECTORS UNAVAILABLE', r.freshness || 'UNVERIFIED'].join(' / '), warnings: [...new Set(r.warnings || [])].sort().join(' | ') };
}
function evaluate(r, prior) {
    const current = observations(r);
    const old = prior?.tradingDate === r.tradingDate ? prior : null;
    const alerts = [];
    for (const [key,value] of Object.entries(current)) {
        if (!old || old.observations?.[key] !== value) alerts.push({type:key, before:old?.observations?.[key] ?? null, after:value});
    }
    const seen = new Set(old?.seenEvents || []);
    for (const [interval, data] of Object.entries(r.marketStructure || {})) {
        for (const e of data?.events || []) {
            if (!/BOS|CHoCH/.test(e.event || '') || !Number.isFinite(e.timestamp)) continue;
            if (dateOf(e.timestamp * 1000) !== r.tradingDate || e.timestamp * 1000 >= Date.parse(r.technicalThrough)) continue;
            const id = `${interval}:${e.timestamp}:${e.event}:${e.brokenLevel}`;
            if (!seen.has(id) && old) alerts.push({type:'structure', interval, after:e.event, level:e.brokenLevel, candleTime:e.time});
            seen.add(id);
        }
    }
    return {alerts, observations:current, seenEvents:[...seen]};
}
function run(dir, {preview=false, expectedCutoff=null} = {}) {
    const r = read(dir,'nifty-intelligence.json');
    const cutoff = validate(dir,r);
    if (!preview && (!expectedCutoff || Date.parse(expectedCutoff) !== cutoff)) throw Error('Scheduled cutoff does not match report; no market alerts emitted');
    let prior = null;
    try { prior = read(dir,'nifty-alerts.json'); } catch(e) { if(e.code !== 'ENOENT') throw e; }
    if (!preview && prior?.tradingDate === r.tradingDate && Date.parse(prior.technicalThrough) >= cutoff) {
        console.log('Alert cycle already recorded or older than last cycle.'); return prior;
    }
    const result = evaluate(r, preview ? null : prior);
    const record = {tradingDate:r.tradingDate, technicalThrough:r.technicalThrough, generatedAt:new Date().toISOString(), freshness:r.freshness || 'UNVERIFIED', ...result, recentAlerts:[...(prior?.recentAlerts || []), ...result.alerts.map(a=>({...a, technicalThrough:r.technicalThrough}))].slice(-100)};
    console.log(preview ? 'HISTORICAL PREVIEW — not a live alert' : 'RESEARCH ALERTS — exchange freshness unverified');
    console.log('Candles through:',r.technicalThrough);
    console.table(result.alerts);
    if (!result.alerts.length) console.log('No new observations.');
    if (!preview) { const file=path.join(dir,'nifty-alerts.json'); fs.writeFileSync(file+'.tmp',JSON.stringify(record,null,2)); fs.renameSync(file+'.tmp',file); }
    return record;
}
if (require.main === module) {
    try { const i=process.argv.indexOf('--expected-cutoff'); run(DIR,{preview:process.argv.includes('--preview'),expectedCutoff:i>=0?process.argv[i+1]:null}); }
    catch(e) { console.error('Alerts withheld:',e.message); process.exitCode=1; }
}
module.exports = {run,evaluate};
