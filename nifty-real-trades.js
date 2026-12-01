 'use strict';
// Read-only INDstocks trade capture. No order placement or mutation.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {setTimeout: sleep} = require('node:timers/promises');
const root = path.join(__dirname, 'private-data', 'real-trades');
const istDay = t => new Date(t+19800000).toISOString().slice(0,10);
const str = v => v == null ? '' : String(v);
function id(v) { return typeof v === 'number' && !Number.isSafeInteger(v) ? '' : str(v); }
function paise(v) {
  if (v == null || !/^\d+(\.\d{1,2})?$/.test(String(v))) return null;
  const n = Math.round(Number(v)*100);
  return Number.isSafeInteger(n) ? n : null;
}
async function get(endpoint) {
  if (!['/trade-book?segment=DERIVATIVE','/order-book'].includes(endpoint)) throw Error('Endpoint not permitted');
  const token = process.env.INDSTOCKS_TOKEN?.trim();
  if (!token) throw Error('INDSTOCKS_TOKEN missing');
  const res = await fetch('https://api.indstocks.com'+endpoint, {
    method:'GET', headers:{Authorization:token,Accept:'application/json'},
    redirect:'error', signal:AbortSignal.timeout(15000)
  });
  if (!res.ok) throw Error('Broker HTTP '+res.status+' at '+endpoint);
  const j = await res.json();
  if (j.status !== 'success' || !Array.isArray(j.data)) throw Error('Unexpected response schema at '+endpoint);
  return {retrievedAt:new Date().toISOString(), rows:j.data};
}
function normalize(trades, orders, day) {
  const warnings=[], fills=[], seen=new Map(), orderMap=new Map();
  for (const o of orders) {
    if (o.segment !== 'DERIVATIVE' || !id(o.exch_order_id) || !id(o.security_id)) continue;
    const k=id(o.exch_order_id)+':'+id(o.security_id);
    const a={side:o.txn_type,exchange:o.exchange,product:o.product,name:o.name,orderId:id(o.id)};
    const list=orderMap.get(k)||[];
    if (!list.some(x=>JSON.stringify(x)===JSON.stringify(a))) list.push(a);
    orderMap.set(k,list);
  }
  for (const t of trades) {
    const key=id(t.fill_id), serial=id(t.trade_serial_no), order=id(t.exch_order_id), instrument=id(t.scrip_code);
    const time=str(t.trade_date), ms=Date.parse(time), pricePaise=paise(t.price), qty=Number(t.quantity);
    if (!key || !order || !instrument || !/T.*(?:Z|[+-]\d\d:\d\d)$/.test(time) || !Number.isFinite(ms) || istDay(ms)!==day || !Number.isSafeInteger(qty) || qty<=0 || pricePaise===null || !Number.isSafeInteger(qty*pricePaise)) {
      warnings.push('Invalid fill or execution date; excluded from analytics'); continue;
    }
    const candidates=orderMap.get(order+':'+instrument)||[];
    const a=candidates.length===1?candidates[0]:null;
    const fill={fillId:key,tradeSerial:serial,exchangeOrderId:order,instrument,executionTime:time,executionUtc:new Date(ms).toISOString(),qty,pricePaise,side:a?.side??null,exchange:a?.exchange??null,product:a?.product??null,name:a?.name??null,orderId:a?.orderId??null};
    if (seen.has(key)) {
      if(JSON.stringify(seen.get(key))!==JSON.stringify(fill)) warnings.push('Conflicting duplicate fill '+key);
      continue;
    }
    seen.set(key,fill); fills.push(fill);
    if (!a || !['BUY','SELL'].includes(a.side) || !a.exchange || !a.product) warnings.push('Unresolved order metadata: '+key);
  }
  return {fills:fills.sort((a,b)=>Date.parse(a.executionUtc)-Date.parse(b.executionUtc)),warnings};
}
function analyse(fills,warnings) {
  const books=new Map(), matches=[];
  let realizedPaise=0, buyPaise=0, sellPaise=0;
  const ordering=new Set();
  for (const f of fills) {
    if (!['BUY','SELL'].includes(f.side)||!f.exchange||!f.product) continue;
    const k=[f.exchange,f.instrument,f.product].join(':');
    const tie=k+':'+f.executionUtc;
    if (ordering.has(tie)) warnings.push('Same-timestamp fills: sequence not independently verified for '+k);
    ordering.add(tie);
    const q=books.get(k)||[];
    let remaining=f.qty;
    if(f.side==='BUY') buyPaise+=f.qty*f.pricePaise; else sellPaise+=f.qty*f.pricePaise;
    while(remaining && q.length && q[0].side!==f.side){
      const e=q[0], n=Math.min(remaining,e.remaining);
      const pnl=(e.side==='BUY'?f.pricePaise-e.pricePaise:e.pricePaise-f.pricePaise)*n;
      realizedPaise+=pnl;
      matches.push({instrument:k,name:f.name,entryFill:e.fillId,exitFill:f.fillId,entryTime:e.executionTime,exitTime:f.executionTime,entrySide:e.side,quantity:n,entryPaise:e.pricePaise,exitPaise:f.pricePaise,grossPnlPaise:pnl,holdingSeconds:(Date.parse(f.executionUtc)-Date.parse(e.executionUtc))/1000});
      remaining-=n;e.remaining-=n;if(!e.remaining)q.shift();
    }
    if(remaining)q.push({...f,remaining});
    books.set(k,q);
  }
  const open=[...books.entries()].flatMap(([instrument,q])=>q.map(f=>({instrument,name:f.name,side:f.side,quantity:f.remaining,entryPaise:f.pricePaise,entryTime:f.executionTime})));
  return {status:warnings.length?'PARTIAL_OR_AMBIGUOUS':'PROVISIONAL',assumption:'Opening positions assumed flat; gross FIFO only; no fees, settlement, live marks or broker ledger reconciliation. Not verified account P&L.',fillCount:fills.length,realizedGrossPaise:realizedPaise,buyTurnoverPaise:buyPaise,sellTurnoverPaise:sellPaise,openLots:open,matchedFills:matches,warnings};
}
function writeNew(file,value){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const temp=file+'.'+process.pid+'.tmp';
  fs.writeFileSync(temp,JSON.stringify(value,null,2),{flag:'wx',mode:0o600});
  try {fs.renameSync(temp,file);} finally {if(fs.existsSync(temp))fs.unlinkSync(temp);}
}
async function capture(){
  const startedAt=new Date().toISOString(), day=istDay(Date.now());
  const trades=await get('/trade-book?segment=DERIVATIVE');
  const orders=await get('/order-book');
  if(istDay(Date.now())!==day) throw Error('Trading date changed during capture');
  const {fills,warnings}=normalize(trades.rows,orders.rows,day);
  const analytics=analyse(fills,warnings);
  const snapshot={source:'INDstocks official REST API',tradingDate:day,startedAt,tradeBookRetrievedAt:trades.retrievedAt,orderBookRetrievedAt:orders.retrievedAt,completedAt:new Date().toISOString(),rawTradeCount:trades.rows.length,fills,analytics};
  const file=path.join(root,day,snapshot.completedAt.replace(/[:.]/g,'-')+'-'+process.pid+'.json');
  writeNew(file,snapshot);
  console.log(snapshot.completedAt+' | '+analytics.status+' | fills '+fills.length+' | gross matched INR '+(analytics.realizedGrossPaise/100).toFixed(2)+' | warnings '+warnings.length+' | '+file);
  return snapshot;
}
function selfTest(){
  const day='2026-12-01', t=(i,order,qty,price,sec)=>({fill_id:i,exch_order_id:order,scrip_code:'123',quantity:qty,price,trade_date:'2026-12-01T12:00:'+sec+'+05:30'});
  const a=t(1,'a',130,118.60,'01'), b=t(2,'b',65,138.25,'02'), c=t(3,'c',65,130,'03');
  const o=(order,side)=>({segment:'DERIVATIVE',exch_order_id:order,security_id:'123',exchange:'NSE',product:'INTRADAY',txn_type:side,name:'SYNTHETIC NIFTY PE',id:order});
  const n=normalize([c,b,a,a],[o('a','BUY'),o('b','SELL'),o('c','SELL')],day);
  const result=analyse(n.fills,n.warnings);
  assert.equal(result.fillCount,3);assert.equal(result.realizedGrossPaise,201825);assert.equal(result.openLots.length,0);assert.equal(result.warnings.length,0);
  const unresolved=normalize([a],[],day);
  assert.equal(analyse(unresolved.fills,unresolved.warnings).status,'PARTIAL_OR_AMBIGUOUS');
  console.log('PASS synthetic FIFO, partial exits, duplicate fill and unresolved metadata checks');
}
async function main(){
  const mode=process.argv[2]||'once';
  if(mode==='test')return selfTest();
  if(!['once','watch'].includes(mode))throw Error('Use once, watch or test');
  if(!process.env.INDSTOCKS_TOKEN?.trim())throw Error('INDSTOCKS_TOKEN missing');
  const day=istDay(Date.now());
  do {
    try {await capture();} catch(e){console.error(new Date().toISOString()+' | capture failed | '+e.message);if(mode==='once')throw Error('Capture failed; no success snapshot written');}
    if(mode==='once')break;
    const now=new Date(Date.now()+19800000);
    if(istDay(Date.now())!==day || now.getUTCHours()*60+now.getUTCMinutes()>=15*60+40)break;
    await sleep(60000);
  }while(istDay(Date.now())===day);
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
