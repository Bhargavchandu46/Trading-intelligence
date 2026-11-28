import {useEffect,useState} from 'react';
import type {FormEvent} from 'react';
import {createRoot} from 'react-dom/client';
import './style.css';
type Candle={timestamp:number;open:number;high:number;low:number;close:number};
type Metrics={trades?:number;netINR?:number;winRate?:number;profitFactor?:number;maxClosedTradeDrawdownINR?:number};
type Overview={mode:string;warnings:string[];market:{date?:string;through?:string;close?:number;trend?:string;rsi?:number;ema9?:number;ema21?:number;candles:Candle[]};options:Metrics|null;risk:Metrics|null;filters:{name:string;status:string;metrics:Metrics|null}[];paper:{capital?:number;equity?:number;position:boolean;completed?:number;lastTime?:string}|null};
const num=(n?:number)=>typeof n==='number'&&Number.isFinite(n)?n.toLocaleString('en-IN',{maximumFractionDigits:2}):'—';
const money=(n?:number)=>typeof n==='number'&&Number.isFinite(n)?n.toLocaleString('en-IN',{style:'currency',currency:'INR'}):'—';
function Chart({bars}:{bars:Candle[]}){
 const [selected,setSelected]=useState<number|null>(null);
 if(!bars.length)return <p>No aligned candle data available.</p>;
 const hi=Math.max(...bars.map(b=>b.high)),lo=Math.min(...bars.map(b=>b.low)),span=hi-lo||1;
 const x=(i:number)=>55+(i+.5)*700/bars.length,y=(v:number)=>20+(hi-v)*230/span,w=Math.max(1,Math.min(12,500/bars.length));
 const b=bars[selected??bars.length-1]??bars[bars.length-1];
 return <><p className="muted">{new Date(b.timestamp*1000).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})} IST · O {num(b.open)} · H {num(b.high)} · L {num(b.low)} · C {num(b.close)}</p><svg viewBox="0 0 780 280" role="img" aria-label="Historical five-minute candlestick chart">{Array.from({length:5},(_,i)=><g key={i}><line x1="55" x2="755" y1={20+i*57.5} y2={20+i*57.5} stroke="#293849"/><text x="48" y={24+i*57.5} textAnchor="end">{num(hi-i*span/4)}</text></g>)}{bars.map((b,i)=><g key={i} onMouseEnter={()=>setSelected(i)} onClick={()=>setSelected(i)}><rect x={x(i)-350/bars.length} y="10" width={700/bars.length} height="250" fill="transparent"/><line x1={x(i)} x2={x(i)} y1={y(b.high)} y2={y(b.low)} stroke={b.close>=b.open?'#35d2a0':'#f87983'}/><rect x={x(i)-w/2} y={Math.min(y(b.open),y(b.close))} width={w} height={Math.max(1,Math.abs(y(b.open)-y(b.close)))} fill={b.close>=b.open?'#35d2a0':'#f87983'}/></g>)}</svg><label>Inspect candle <input type="range" min="0" max={bars.length-1} value={Math.min(selected??bars.length-1,bars.length-1)} onChange={e=>setSelected(Number(e.target.value))}/></label></>;
}
function Workspace({user,onExpired,onLogout}:{user:User;onExpired:()=>void;onLogout:()=>void}){
 const [data,setData]=useState<Overview|null>(null),[error,setError]=useState(''),[page,setPage]=useState('Overview');
 useEffect(()=>{let active=true;let busy=false;const refresh=async()=>{if(busy)return;busy=true;try{const r=await fetch('/api/overview',{cache:'no-store',signal:AbortSignal.timeout(10000)});if(r.status===401){if(active)onExpired();return;}if(!r.ok)throw Error('Report API unavailable');const d=await r.json();if(active){setData(d);setError('')}}catch{if(active)setError('Report refresh failed. Any displayed data is from the previous successful read.')}finally{busy=false}};void refresh();const id=setInterval(refresh,15000);return()=>{active=false;clearInterval(id)}},[]);
 const m=data?.market,p=data?.paper;
 const metric=(label:string,value:string)=><div className="metric" key={label}><small>{label}</small><strong>{value}</strong></div>;
 const metrics=(label:string,x:Metrics|null|undefined)=><section><h2>{label}</h2><div className="grid">{metric('Net P&L',money(x?.netINR))}{metric('Trades',num(x?.trades))}{metric('Win rate',x?.winRate==null?'—':num(x.winRate)+'%')}{metric('Closed drawdown',money(x?.maxClosedTradeDrawdownINR))}</div></section>;
 return <div className="shell"><aside><div className="brand">NI <span>Nifty Intelligence</span></div><small>RESEARCH WORKSPACE</small>{['Overview','Market','Backtesting','Paper Trading','My Trades','Settings'].map(s=><button key={s} aria-current={page===s?'page':undefined} onClick={()=>setPage(s)}>{s}</button>)}<p className="muted">Local development<br/>No real orders</p></aside><main><header><div><small>RESEARCH / {page.toUpperCase()}</small><h1>{page}</h1></div><div><span className="pill">{user.email}</span> <button className="action" onClick={onLogout}>Sign out</button></div></header><p className="notice">Historical reports • Exchange freshness unverified • Local test authentication only; database isolation pending. Do not expose publicly.</p>{error&&<p role="alert" className="notice">{error}</p>}{!data&&!error&&<p>Loading local reports…</p>}{data?.warnings.length? <details><summary>{data.warnings.length} report warnings</summary>{data.warnings.map((w,i)=><p key={i}>{w}</p>)}</details>:null}
 {(page==='Overview'||page==='Market')&&<><div className="grid">{metric('Nifty 50 close',num(m?.close))}{metric('Technical trend',m?.trend??'—')}{metric('RSI 14',num(m?.rsi))}{metric('Session date',m?.date??'—')}</div><section><h2>Nifty 50 · 5-minute candles</h2><p className="muted">Report cutoff: {m?.through??'Unavailable'}</p><Chart bars={m?.candles??[]}/></section><div className="grid">{metric('EMA 9',num(m?.ema9))}{metric('EMA 21',num(m?.ema21))}</div></>}
 {(page==='Overview'||page==='Backtesting')&&<>{metrics('Options baseline · historical simulation',data?.options)}{metrics('Risk replay · historical simulation',data?.risk)}<section><h2>Strategy comparison</h2><p className="muted">Exploratory results; reports shown independently, not cross-reconciled.</p><div className="scroll"><table><thead><tr>{['Strategy','Coverage','Trades','Net P&L','Win rate','Profit factor'].map(v=><th key={v}>{v}</th>)}</tr></thead><tbody>{data?.filters.map((f,i)=><tr key={i}><td>{f.name}</td><td>{f.status}</td><td>{num(f.metrics?.trades)}</td><td>{money(f.metrics?.netINR)}</td><td>{f.metrics?.winRate==null?'—':num(f.metrics.winRate)+'%'}</td><td>{num(f.metrics?.profitFactor)}</td></tr>)}</tbody></table></div>{!data?.filters.length&&<p>No strategy report available.</p>}</section></>}
 {(page==='Overview'||page==='Paper Trading')&&<section><h2>Personal paper account — planned</h2><p>The original shared paper account is deliberately withheld until per-user storage is implemented.</p><div className="grid">{metric('Starting capital',money(p?.capital))}{metric('Realized capital',money(p?.equity))}{metric('Open position',p?p.position?'Yes':'No':'—')}{metric('Closed trades',num(p?.completed))}</div><p className="muted">Last supplied observation: {p?.lastTime??'—'}</p></section>}
 {page==='My Trades'&&<section><h2>Personal trade analytics</h2><p>Planned: historical import and reconciliation after authentication and per-user database isolation.</p></section>}
 {page==='Settings'&&<section><h2>Environment</h2><p>Local read-only development. Broker credentials are not requested or returned by this UI. Test sessions expire on server restart. Persistent accounts and cloud deployment are not implemented.</p></section>}
 </main></div>;
}
type User={id:string;email:string};
function App(){
 const [user,setUser]=useState<User|null>(null),[loading,setLoading]=useState(true),[register,setRegister]=useState(false),[email,setEmail]=useState(''),[password,setPassword]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 useEffect(()=>{let active=true;fetch('/api/auth/me',{cache:'no-store'}).then(async r=>{if(r.ok&&active)setUser((await r.json()).user);else if(r.status!==401&&active)setError('Authentication service unavailable.')}).catch(()=>{if(active)setError('Authentication service unavailable.')}).finally(()=>{if(active)setLoading(false)});return()=>{active=false}},[]);
 async function submit(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(busy)return;setBusy(true);setError('');
  try{const r=await fetch('/api/auth/'+(register?'register':'login'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});const d=await r.json();if(!r.ok)throw Error(d.error||'Authentication failed');setUser(d.user);setPassword('')}
  catch(e){setError(e instanceof Error?e.message:'Authentication failed')}finally{setBusy(false)}
 }
 async function logout(){
  try{const r=await fetch('/api/auth/logout',{method:'POST'});if(!r.ok)throw Error();setUser(null);setError('')}
  catch{setError('Sign out failed. Retry before leaving.')}
 }
 if(loading)return <main>Checking session…</main>;
 if(user)return <>{error&&<p role="alert" className="notice">{error}</p>}<Workspace user={user} onExpired={()=>{setUser(null);setError('Session expired. Sign in again.')}} onLogout={()=>void logout()}/></>;
 return <main className="auth"><section><div className="brand">NI <span>Nifty Intelligence</span></div><h1>{register?'Create test account':'Sign in'}</h1><p className="muted">Local development only. Use a unique test password; accounts disappear on server restart.</p><form onSubmit={submit}><label>Email<input type="email" required maxLength={254} autoComplete="username" value={email} onChange={e=>setEmail(e.target.value)}/></label><label>Password<input type="password" required minLength={12} maxLength={128} autoComplete={register?'new-password':'current-password'} value={password} onChange={e=>setPassword(e.target.value)}/></label>{error&&<p role="alert" className="notice">{error}</p>}<button className="action" disabled={busy} type="submit">{busy?'Processing…':register?'Register':'Sign in'}</button></form><button className="switch" disabled={busy} onClick={()=>{setRegister(!register);setError('');setPassword('')}}>{register?'Already registered? Sign in':'Create a test account'}</button></section></main>;
}
createRoot(document.getElementById('root')!).render(<App/>);
