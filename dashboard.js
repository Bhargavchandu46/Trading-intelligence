const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

// Place this file in the Playwright project root.
const REPORTS = path.join(__dirname, 'reports');
const PORT = 3000;
const HOST = '127.0.0.1';
const names = {
  history: 'nifty-historical-multisession.json', technical: 'nifty-technical.json',
  comparison: 'nifty-comparison.json', futures: 'nifty-futures.json',
  sectors: 'nifty-sectors.json', structure: 'nifty-structure.json', intelligence: 'nifty-intelligence.json'
};
const esc = x => String(x ?? '—').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num = (x, d = 2) => Number.isFinite(x) ? x.toLocaleString('en-IN', {minimumFractionDigits:d,maximumFractionDigits:d}) : '—';
const sign = (x, d = 2) => Number.isFinite(x) ? `${x > 0 ? '+' : ''}${num(x,d)}` : '—';
const time = x => x && Number.isFinite(Date.parse(x)) ? new Date(x).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'}) + ' IST' : 'Unknown';
const tone = x => Number.isFinite(x) ? x > 0 ? 'up' : x < 0 ? 'down' : '' : '';
const arr = x => Array.isArray(x) ? x : [];
const cell = x => `<td>${esc(x)}</td>`;
function table(headers, rows) {
  if (!rows.length) return '<p class="muted">No observations available.</p>';
  return `<div class="scroll"><table><thead><tr>${headers.map(x=>`<th>${esc(x)}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr>${r.map(cell).join('')}</tr>`).join('')}</tbody></table></div>`;
}
function card(title, body, note='') { return `<section class="panel"><h2>${esc(title)}</h2>${note?`<p class="muted">${esc(note)}</p>`:''}${body}</section>`; }
function metric(label, value, note='', cls='') { return `<div class="metric"><div class="muted">${esc(label)}</div><strong class="${cls}">${esc(value)}</strong><small>${esc(note)}</small></div>`; }
function load() {
  const errors = [];
  const fingerprints = {};
  function read(file) {
    try { const raw=fs.readFileSync(path.join(REPORTS,file)); fingerprints[file]=createHash('sha256').update(raw).digest('hex'); const x=JSON.parse(raw.toString('utf8')); if (!x || typeof x !== 'object' || Array.isArray(x)) throw Error('Invalid report'); return x; }
    catch(e) { if (!(file in fingerprints)) fingerprints[file]=null; errors.push(`${file}: ${e.code === 'ENOENT' ? 'not found' : 'unreadable or invalid JSON'}`); return null; }
  }
  const data = Object.fromEntries(Object.entries(names).map(([k,v])=>[k,read(v)]));
  let files=[];
  try { files=fs.readdirSync(REPORTS).filter(f=>/^nifty-research-.*\.json$/.test(f)).sort().reverse(); } catch {}
  // Filenames contain UTC ISO timestamps, so descending order selects the latest run.
  data.researchFile=files[0] || null;
  data.research=files.length ? read(files[0]) : null;
  if (!files.length) errors.push('No timestamped research report found');
  data.errors=errors;
  data.fingerprints=fingerprints;
  return data;
}
function priceChart(candles) {
  const list=arr(candles).filter(c=>Number.isFinite(c.close)&&Number.isFinite(c.timestamp));
  if(list.length<2) return '<p class="muted">Not enough candles for a chart.</p>';
  const lo=Math.min(...list.map(c=>c.close)), hi=Math.max(...list.map(c=>c.close));
  const span=hi-lo || 1, X=i=>65+i*695/(list.length-1), Y=v=>20+(hi-v)*185/span;
  const line=list.map((c,i)=>`${X(i).toFixed(2)},${Y(c.close).toFixed(2)}`).join(' ');
  const grid=Array.from({length:5},(_,i)=>{const y=20+i*185/4,v=hi-i*(hi-lo)/4;return `<line x1="65" y1="${y}" x2="760" y2="${y}" stroke="#28364b"/><text x="57" y="${y+4}" text-anchor="end">${num(v,0)}</text>`;}).join('');
  const labels=[0,Math.floor((list.length-1)/2),list.length-1].map(i=>`<text x="${X(i)}" y="230" text-anchor="${i===0?'start':i===list.length-1?'end':'middle'}">${esc(new Date(list[i].timestamp*1000).toLocaleTimeString('en-IN',{timeZone:'Asia/Kolkata',hour:'2-digit',minute:'2-digit',hour12:false}))}</text>`).join('');
  return `<svg viewBox="0 0 780 245" role="img" aria-label="Latest session five-minute closing prices">${grid}<polyline points="${line}" fill="none" stroke="#72b7ff" stroke-width="2.7" stroke-linejoin="round"/>${labels}</svg>`;
}
function oiChart(strikes) {
  const rows=arr(strikes).filter(s=>[s.strike,s.callOI,s.putOI].every(Number.isFinite)&&s.callOI>=0&&s.putOI>=0).sort((a,b)=>b.strike-a.strike);
  if(!rows.length) return '<p class="muted">No option-chain observations.</p>';
  const max=Math.max(1,...rows.flatMap(s=>[s.callOI,s.putOI]));
  return '<div class="legend"><span class="down">● Call OI</span> <span class="up">● Put OI</span></div>'+rows.map(s=>`<div class="oirow"><div class="barbox left" title="Call OI ${num(s.callOI,0)}"><i class="call" style="width:${s.callOI/max*100}%"></i></div><span>${esc(s.strike)}</span><div class="barbox" title="Put OI ${num(s.putOI,0)}"><i class="put" style="width:${s.putOI/max*100}%"></i></div></div>`).join('');
}
function intelligenceCard(d) {
  const intel=d.intelligence;
  if(!intel) return card('Market intelligence','<p class="muted">Run node nifty-intelligence.js to generate the summary.</p>');
  const expected=Object.values(names).filter(n=>n!==names.intelligence);
  if(d.researchFile) expected.push(d.researchFile);
  const aligned=Boolean(d.technical?.tradingDate && Number.isFinite(Date.parse(d.technical?.sessionEndExclusive))) &&
    intel.tradingDate===d.technical.tradingDate && Date.parse(intel.technicalThrough)===Date.parse(d.technical.sessionEndExclusive) &&
    intel.sourceResearchFile===d.researchFile && expected.every(n=>Object.hasOwn(intel.sourceFingerprints||{},n) && intel.sourceFingerprints[n]===d.fingerprints[n]);
  if(!aligned) return card('Market intelligence','<p class="warning">Summary not synchronized with current input reports. Directional classification withheld. Finish the research pipeline or run node nifty-intelligence.js again.</p>');
  const evidence=intel.evidence||{}, b=intel.sectors?.breadth||{};
  const consensus=intel.consensus||'UNAVAILABLE';
  const cls=consensus==='BULLISH AGREEMENT'?'up':consensus==='BEARISH AGREEMENT'?'down':'';
  return card('Market intelligence',`<div class="metrics intelmetrics">${metric('Directional agreement',consensus,'Descriptive only',cls)}${metric('Technical trend',evidence.technical)}${metric('Market structure',evidence.structure)}${metric('Futures VWAP direction',evidence.futuresVWAP)}</div>`+
    table(['Context','Observation'],[['Advancing / declining sectors',`${b.advancing??'—'} / ${b.declining??'—'}`],['Sector coverage',intel.sectors?.coverage],['Strongest sector',intel.sectors?.strongest?.index],['Weakest sector',intel.sectors?.weakest?.index],['India VIX change %',sign(intel.sectors?.vix?.changePercent)],['Range PCR',num(intel.derivatives?.rangePCR)],['Snapshot comparison',intel.comparison?.status]])+
    `<p class="muted">Generated ${esc(time(intel.generatedAt))} · exchange freshness ${esc(intel.freshness)}</p><p class="muted">${esc(intel.methodology)}</p>`+
    (arr(intel.warnings).length?`<div class="warning"><ul>${arr(intel.warnings).map(w=>`<li>${esc(w)}</li>`).join('')}</ul></div>`:''));
}
function render(d) {
  const r=d.research||{}, q=r.dataQuality||{}, m=r.market||{}, der=r.derivatives||{};
  const t=d.technical||{}, h=d.history||{}, f=d.futures||{}, s=d.sectors||{}, st=d.structure||{}, c=d.comparison||{};
  const a=t.analysis||{}, five=a['5minute']||{}, fifteen=a['15minute']||{};
  const date=t.tradingDate, cutoff=t.sessionEndExclusive;
  const notes=[...d.errors];
  if(d.technical && d.history && (h.tradingDate!==date || h.sessionEndExclusive!==cutoff)) notes.push('Historical and technical report cutoffs differ.');
  for(const [name,x] of [['Futures',d.futures],['Sectors',d.sectors],['Structure',d.structure]]) {
    if(x && (!cutoff || x.tradingDate!==date || x.technicalThrough!==cutoff)) notes.push(`${name} report is not aligned to the technical session; do not combine these observations.`);
  }
  if(d.research && (!cutoff || q.technicalTradingDate!==date || q.technicalThrough!==cutoff)) notes.push('Research snapshot technical cutoff differs from the technical report.');
  const comparisonFile=c.currentSnapshot || c.currentFile;
  if(d.comparison && (!d.researchFile || comparisonFile!==d.researchFile)) notes.push('Snapshot comparison does not refer to the newest research file.');
  if(t.latestRequestedSessionAvailable===false) notes.push('Latest requested session unavailable; earlier session shown.');
  if(s.coverage==='PARTIAL') notes.push(`Sector coverage partial: ${s.availableCount ?? '?'} / ${s.requestedCount ?? '?'}`);
  if(arr(h.cache?.reusedDates).length) notes.push(`History reused ${h.cache.reusedDates.length} validated completed sessions; cached candles may not reflect later provider corrections.`);
  const rows=arr(h.candles?.['5minute']).filter(x=>date && x.timestamp>=Date.parse(`${date}T09:15:00+05:30`)/1000 && x.timestamp<Date.parse(cutoff)/1000);
  const ind=[['RSI 14','rsi14'],['EMA 9','ema9'],['EMA 21','ema21'],['EMA 50','ema50'],['MACD','macd'],['MACD signal','signal'],['MACD histogram','histogram'],['ATR 14','atr14'],['Swing support','swingSupport'],['Swing resistance','swingResistance'],['Trend','trend'],['EMA alignment','emaAlignment']];
  const field=(o,k)=>typeof o[k]==='string'?o[k]:num(o[k]);
  const structureKeys=[['Structure','structure'],['Last event','latestEvent'],['Previous day high','previousDayHigh'],['Previous day low','previousDayLow'],['Previous day close','previousDayClose'],['Opening range high','openingRangeHigh'],['Opening range low','openingRangeLow'],['Opening range position','openingRangePosition'],['Bullish BOS','bullishBOS'],['Bearish BOS','bearishBOS'],['Bullish CHoCH','bullishCHoCH'],['Bearish CHoCH','bearishCHoCH']];
  const cs=c.marketSummary||{};
  const sectorRows=arr(s.sectors);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="30"><title>Nifty Research | Local dashboard</title><style>
  *{box-sizing:border-box} body{margin:0;background:#0b1220;color:#e8eef9;font:14px/1.55 system-ui,sans-serif} main{max-width:1280px;margin:auto;padding:25px} header{display:flex;justify-content:space-between;align-items:center;gap:15px;flex-wrap:wrap;margin-bottom:18px} h1{font-size:26px;margin:0} h2{font-size:17px;margin:0 0 10px} p{margin:6px 0} .muted,small{color:#a1b0c8} .up{color:#55dba7}.down{color:#ff898d}.warning{border:1px solid #8a6a32;background:#271f13;border-radius:12px;padding:12px 16px;margin-bottom:14px}.warning ul{margin:6px 0;padding-left:20px}.metrics,.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin:14px 0}.metrics{grid-template-columns:repeat(4,minmax(0,1fr))}.metric,.panel{background:#121d2e;border:1px solid #26354a;border-radius:12px;padding:16px;min-width:0}.metric strong{font-size:24px;display:block;font-variant-numeric:tabular-nums}.metric small{display:block}.intelmetrics .metric strong{font-size:18px;overflow-wrap:anywhere}.scroll{overflow-x:auto} table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums} th,td{text-align:right;padding:7px 8px;border-bottom:1px solid #28364b;white-space:nowrap} th:first-child,td:first-child{text-align:left} th{color:#a1b0c8;font-size:12px} svg{width:100%;height:auto} svg text{fill:#a1b0c8;font-size:11px}.oirow{display:grid;grid-template-columns:1fr 55px 1fr;align-items:center;gap:8px;margin:5px 0;text-align:center;font-variant-numeric:tabular-nums}.barbox{display:flex;background:#1e2b3e;height:10px;border-radius:3px;overflow:hidden}.left{justify-content:flex-end}.call{background:#ff777f}.put{background:#43c999}.legend{display:flex;gap:16px;margin:8px 0}.button{background:#20324a;color:#e8eef9;border:1px solid #43546c;padding:8px 12px;border-radius:8px;text-decoration:none}.footer{color:#a1b0c8;font-size:12px;margin-top:18px}@media(max-width:850px){.metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.grid{grid-template-columns:1fr}}@media(max-width:440px){main{padding:12px}.metrics{grid-template-columns:1fr}}
  </style></head><body><main><header><div><div class="muted">LOCAL RESEARCH / NSE</div><h1>Nifty Market Dashboard</h1><p class="muted">Session ${esc(date)} · candles through ${esc(time(cutoff))}</p></div><nav><a class="button" href="/backtest">Backtesting</a> <a class="button" href="/">Refresh reports</a></nav></header>
  <div class="warning"><strong>Data freshness: UNVERIFIED — not a live exchange feed</strong><p>Option chain retrieved ${esc(time(q.optionChainRetrievedAt))}. Retrieval time is not exchange time. Reports may have been generated separately. No order placement or trading signals.</p>${notes.length?`<ul>${notes.map(n=>`<li>${esc(n)}</li>`).join('')}</ul>`:'<p>Available report cutoffs agree; this does not verify market-data freshness.</p>'}</div>
  ${intelligenceCard(d)}
  <div class="metrics">${metric('Nifty spot (reported)',num(m.reportedSpot),'Option-chain snapshot')}${metric('Technical close',num(five.close),`${sign(five.sessionChangePercent)}% from open`,tone(five.sessionChangePercent))}${metric('Range PCR',num(der.rangePCR),`Expiry ${m.expiry??'—'}`)}${metric('Technical trend',t.overallTrend??r.technicalAnalysis?.trend??'—',t.sessionComplete===true?'Completed session':t.sessionComplete===false?'Partial session':'Session status unknown')}${metric('Nifty futures',num(f.futuresClose),f.contract??'—')}${metric('Futures VWAP (approx.)',num(f.vwap),f.vwapPosition??'—')}${metric('Bank Nifty',num(s.bank?.close),`${sign(s.bank?.changePercent)}% vs prev close`,tone(s.bank?.changePercent))}${metric('India VIX',num(s.vix?.close),`${sign(s.vix?.changePercent)}% vs prev close`,tone(s.vix?.changePercent))}</div>
  ${card('Nifty 5-minute price',priceChart(rows),'Historical candle closes, IST · latest technical session only (no interpolation across missing dates).')}
  <div class="grid">${card('Technical indicators',table(['Indicator','5 min','15 min'],ind.map(([label,k])=>[label,field(five,k),field(fifteen,k)])))}${card('Option-chain open interest',oiChart(der.strikeWiseData),`Expiry ${m.expiry??'—'} · ATM ${m.atmStrike??'—'} · equal bar scale`)}</div>
  <div class="grid">${card('Option-chain summary',table(['Metric','Value'],[['Call OI',num(der.totalCallOI,0)],['Put OI',num(der.totalPutOI,0)],['ATM CE premium',num(der.atmCallPremium)],['ATM PE premium',num(der.atmPutPremium)],['ATM CE IV',num(der.atmCallIV)],['ATM PE IV',num(der.atmPutIV)]]))}${card('Snapshot comparison',table(['Metric','Value'],[['Status',c.status],['Elapsed minutes',num(c.elapsedMinutes)],['Matched strikes',num(c.matchedStrikeCount,0)],['Spot change',sign(cs.spotChange)],['PCR change',sign(cs.pcrChange,4)],['Call OI change',sign(cs.totalCallOIChange,0)],['Put OI change',sign(cs.totalPutOIChange,0)]]),`Expiry ${c.expiry??'—'} · comparison freshness unverified`)}</div>
  <div class="grid">${card('Sector strength',table(['Index','Close','Change %','Relative pp'],sectorRows.map(x=>[x.index,num(x.close),sign(x.changePercent),sign(x.relativeToNiftyPP)]))+`<p class="muted">Unavailable: ${esc(arr(s.unavailable).map(x=>x.index).join(', ')||'None listed')}</p>`,`${s.tradingDate??'Unknown date'} · versus previous close`)}${card('Market structure',table(['Metric','5 min','15 min'],structureKeys.map(([label,k])=>[label,field(st.analysis?.['5minute']||{},k),field(st.analysis?.['15minute']||{},k)])),`${st.tradingDate??'Unknown date'} · ${time(st.technicalThrough)}`)}</div>
  ${card('Report timestamps',table(['Report','Time (IST)'],[['History retrieved',time(h.retrievedAt)],['Technical generated',time(t.generatedAt)],['Option chain retrieved',time(q.optionChainRetrievedAt)],['Comparison generated',time(c.generatedAt)],['Futures generated',time(f.generatedAt)],['Sectors generated',time(s.generatedAt)],['Structure generated',time(st.generatedAt)],['Intelligence generated',time(d.intelligence?.generatedAt)]]))}
  <div class="footer">Rendered ${esc(time(new Date().toISOString()))} · refreshes every 30 seconds · read-only local dashboard</div></main></body></html>`;
}
// Historical reports are separate from live research fingerprints.
function renderBacktest() {
  const options = [ ['nifty-archive-backtest.json','Expanded archive'], ['nifty-strategy-comparison.json','Recent strategy comparison'], ['nifty-backtest.json','Initial baseline'] ];
  let report=null, source=null, issues=[];
  for (const [file,label] of options) {
    try {
      const candidate=JSON.parse(fs.readFileSync(path.join(REPORTS,file),'utf8'));
      if (!candidate || typeof candidate !== 'object' || (!Array.isArray(candidate.results) && !candidate.metrics)) throw Error('Invalid report schema');
      if (!report) { report=candidate; source={file,label}; }
    } catch(e) { issues.push(`${file}: ${e.code==='ENOENT'?'not found':'invalid or unreadable'}`); }
  }
  const r=report||{};
  const strategies=Array.isArray(r.results)?r.results.filter(x=>x&&typeof x==='object'):(r.metrics?[{name:r.strategy||'Baseline',overall:{...r.metrics,equityCurve:r.equityCurve},trades:r.trades}]:[]);
  const colors=['#72b7ff','#55dba7','#eab75a','#c4a7ff'];
  const pf=m=>Number.isFinite(m?.profitFactor)?num(m.profitFactor):m?.profitFactorStatus==='NO LOSING TRADES'?'No losing trades':'—';
  const dates=x=>arr(x).length?`${arr(x).length} sessions · ${arr(x)[0]} to ${arr(x).at(-1)}`:'Not available';
  function metricsTable(period) {
    return table(['Strategy','Trades','Win %','Net pts','Profit factor','Max drawdown pts','Avg pts'],strategies.filter(x=>x[period]).map(x=>{const m=x[period];return [x.name,num(m.totalTrades,0),num(m.winRatePercent),sign(m.netPoints),pf(m),num(m.maxClosedTradeDrawdownPoints),sign(m.averageNetPoints)];}));
  }
  function equityChart() {
    const series=strategies.map((x,i)=>({name:x.name,color:colors[i%colors.length],points:[0,...arr(x.overall?.equityCurve).map(p=>p?.netPoints)]})).filter(x=>x.points.length>1&&x.points.every(Number.isFinite));
    if(!series.length)return '<p class="muted">No simulated trades with a valid equity curve.</p>';
    const values=series.flatMap(x=>x.points), lo=Math.min(0,...values), hi=Math.max(0,...values), span=hi-lo||1;
    const maxTrades=Math.max(...series.map(x=>x.points.length-1));
    const X=i=>75+i*670/maxTrades,Y=v=>22+(hi-v)*190/span;
    const grid=Array.from({length:5},(_,i)=>{const v=hi-(hi-lo)*i/4,y=22+i*190/4;return `<line x1="75" x2="745" y1="${y}" y2="${y}" stroke="#28364b"/><text x="66" y="${y+4}" text-anchor="end">${num(v,1)}</text>`;}).join('');
    const paths=series.map(x=>`<polyline points="${x.points.map((v,i)=>`${X(i).toFixed(2)},${Y(v).toFixed(2)}`).join(' ')}" stroke="${x.color}" stroke-width="2.5" fill="none"/>`).join('');
    return `<div class="legend">${series.map(x=>`<span style="color:${x.color}">● ${esc(x.name)}</span>`).join(' ')}</div><svg viewBox="0 0 770 255" role="img" aria-label="Cumulative net index points by closed trade count">${grid}<line x1="75" x2="745" y1="${Y(0)}" y2="${Y(0)}" stroke="#a1b0c8" stroke-dasharray="4 4"/>${paths}<text x="75" y="237">0 trades</text><text x="745" y="237" text-anchor="end">${maxTrades} trades</text></svg><p class="muted">Horizontal axis is closed trade number, not time. Strategies may trade at different times.</p>`;
  }
  function tradeTable(x) {
    const trades=arr(x.trades).filter(t=>t&&typeof t==='object');
    return card(`${x.name||'Strategy'} — simulated trades`, `<details><summary>Show ${trades.length} trades</summary>${table(['Date','Side','Entry','Exit','Exit reason','Net pts'],trades.map(t=>[t.date,t.side,num(t.entry),num(t.exit),t.exitReason,sign(t.netPoints)]))}</details>`);
  }
  const missing=arr(r.unavailable??r.sourceSkippedDates);
  let archiveChanged=false;
  if(source?.file==='nifty-archive-backtest.json') {
    try {const a=JSON.parse(fs.readFileSync(path.join(REPORTS,'nifty-history-archive.json'),'utf8')); archiveChanged=a.updatedAt!==r.archiveUpdatedAt||a.lastRequest?.status!=='FINISHED';} catch {archiveChanged=true;}
  }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Nifty Backtesting</title><style>
  *{box-sizing:border-box}body{margin:0;background:#0b1220;color:#e8eef9;font:14px/1.55 system-ui,sans-serif}main{max-width:1280px;margin:auto;padding:25px}header{display:flex;justify-content:space-between;align-items:center;gap:15px;flex-wrap:wrap;margin-bottom:18px}h1{font-size:26px;margin:0}h2{font-size:17px;margin:0 0 10px}p{margin:6px 0}.muted,small{color:#a1b0c8}.warning{border:1px solid #8a6a32;background:#271f13;border-radius:12px;padding:12px 16px;margin-bottom:14px}.panel{background:#121d2e;border:1px solid #26354a;border-radius:12px;padding:16px;margin:14px 0;min-width:0}.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{text-align:right;padding:7px 8px;border-bottom:1px solid #28364b;white-space:nowrap}th:first-child,td:first-child{text-align:left}th{color:#a1b0c8;font-size:12px}svg{width:100%;height:auto}svg text{fill:#a1b0c8;font-size:11px}.legend{display:flex;gap:16px;flex-wrap:wrap}.button{display:inline-block;background:#20324a;color:#e8eef9;border:1px solid #43546c;padding:8px 12px;border-radius:8px;text-decoration:none}summary{cursor:pointer;color:#72b7ff} @media(max-width:440px){main{padding:12px}}
  </style></head><body><main><header><div><div class="muted">LOCAL RESEARCH / HISTORICAL SIMULATION</div><h1>Strategy backtesting</h1><p class="muted">${esc(source?.label||'No report available')} · ${esc(time(r.generatedAt))}</p></div><nav><a class="button" href="/">Market dashboard</a> <a class="button" href="/backtest">Refresh</a></nav></header>
  <div class="warning"><strong>Hypothetical index points — not executable options or futures P&amp;L.</strong><p>Costs are assumed; drawdown is based on closed trades. Historical results do not establish future profitability. No strategy is automatically selected.</p>${archiveChanged?'<p>Archive has changed or cannot be verified. Rerun node nifty-archive-backtest.js before comparing results.</p>':''}</div>
  ${!report?card('No backtest report','<p>Run node nifty-archive-backtest.js after completing the archive download.</p>'):card('Dataset',table(['Field','Value'],[['Report',source.file],['Warm-up',dates(r.warmupDates)],['Development',dates(r.developmentDates)],['Holdout',dates(r.holdoutDates)],['Baseline tested dates',dates(r.testedDates)],['Unverified missing dates',missing.length?missing.join(', '):'None listed']]))}
  ${strategies.length?card('Overall performance',metricsTable('overall'))+ (strategies.some(x=>x.development)?card('Development results',metricsTable('development')):'')+(strategies.some(x=>x.holdout)?card('Chronological holdout',metricsTable('holdout'),'Exploratory later sessions; repeated review can compromise independence.'):'')+card('Cumulative net points',equityChart())+strategies.map(tradeTable).join(''):''}
  ${card('Limitations and report availability',`<ul>${[...arr(r.limitations),...issues].map(x=>`<li>${esc(x)}</li>`).join('')||'<li>No additional notes.</li>'}</ul>`)}
  </main></body></html>`;
}

const server=http.createServer((req,res)=>{
  if(req.method!=='GET' || (req.url!=='/' && req.url!=='/index.html' && req.url!=='/backtest')) {res.writeHead(404);res.end('Not found');return;}
  try {const html=req.url==='/backtest'?renderBacktest():render(load());res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(html);}
  catch {if(!res.headersSent)res.writeHead(500);res.end('Unable to render reports. Check local report files.');}
});
server.on('error',e=>{console.error('Dashboard server:',e.message);process.exitCode=1;});
server.listen(PORT,HOST,()=>console.log(`Nifty dashboard: http://${HOST}:${PORT} — Ctrl+C to stop`));
