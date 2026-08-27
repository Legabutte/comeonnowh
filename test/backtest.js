/* Accuracy backtest for Forecast Studio.
 *
 * Fits the full pipeline on a training history and scores it against a tail the
 * pipeline never saw, alongside three references fitted on exactly the same
 * training data: the (seasonal) naive benchmark, the best AICc-selected ETS, and
 * auto-ARIMA. Differences against ETS and ARIMA are paired per replication,
 * which is far more sensitive than comparing group means.
 *
 * Run with:  node test/backtest.js        (REPS=32 node test/backtest.js for a
 *                                          tighter estimate; the default is 16)
 */
require('../src/js/00-core.js');require('../src/js/30-stats.js');require('../src/js/40-models.js');require('../src/js/50-select.js');
const N=NUM, ST=STATS, MD=MODELS, SEL=SELECT;
function mkg(seed){const r=N.rng(seed);return()=>{let u=0,v=0;while(u===0)u=r();while(v===0)v=r();return Math.sqrt(-2*Math.log(u))*Math.cos(2*Math.PI*v);};}
const Q=[0.86,0.94,0.96,1.24], MO=[0.93,0.88,1.02,0.99,1.05,1.08,0.82,0.74,1.06,1.10,1.12,1.21];
const worlds={
 'infra revenue (quarterly)': {m:4, n:48,h:8, gen:(g,n)=>{const y=[];for(let i=0;i<n;i++)y.push(3200*Math.pow(1.012,i)*Q[i%4]*(1+0.035*g()));return y;}},
 'retail sales (monthly)':    {m:12,n:84,h:12,gen:(g,n)=>{const y=[];for(let i=0;i<n;i++)y.push(880*Math.pow(1.004,i)*MO[i%12]*(1+0.045*g()));return y;}},
 'orders, damped growth':     {m:12,n:84,h:12,gen:(g,n)=>{const y=[];for(let i=0;i<n;i++)y.push((600+260*(1-Math.exp(-i/26)))*MO[i%12]*(1+0.05*g()));return y;}},
 'volume + cycle downturn':   {m:4, n:56,h:8, gen:(g,n)=>{const y=[];for(let i=0;i<n;i++){const c=1+0.14*Math.sin(2*Math.PI*i/24);y.push(2400*c*Q[i%4]*(1+0.04*g()));}return y;}},
 'price index (near RW)':     {m:1, n:80,h:10,gen:(g,n)=>{const y=[100];for(let i=1;i<n;i++)y.push(y[i-1]*(1+0.012*g()));return y;}},
 'headcount (slow trend)':    {m:1, n:60,h:8, gen:(g,n)=>{const y=[];for(let i=0;i<n;i++)y.push(1200+9*i+18*g());return y;}},
};
const REPS = +(process.env.REPS||16);
function se(a){ return N.sd(a)/Math.sqrt(a.length); }
(async()=>{
 console.log('Paired backtest, '+REPS+' replications per world. MASE on a truly held-out tail.\n');
 console.log('world'.padEnd(28)+'ours'.padStart(7)+'snaive'.padStart(8)+'ETSaic'.padStart(8)+'ARIMA'.padStart(8)+
   '   ours-ETS(±se)      ours-ARIMA(±se)   c80   c95');
 const allOurs=[],allBench=[],dE=[],dA=[],c80=[],c95=[];
 for (const [name,cfg] of Object.entries(worlds)) {
  const o=[],b=[],e=[],a=[],p80=[],p95=[];
  for (let rep=0; rep<REPS; rep++) {
    const full=cfg.gen(mkg(9100+rep*37), cfg.n+cfg.h);
    const train=full.slice(0,cfg.n), test=full.slice(cfg.n);
    const scale=SEL.scaleFactor(train,cfg.m).value;
    const mase=(pred)=>N.mean(test.map((x,i)=>Math.abs(x-pred[i])))/scale;
    const run=await SEL.run(train,cfg.m,{horizon:cfg.h,transform:'auto',levels:[80,95]});
    o.push(mase(run.forecast.mean));
    const sn=cfg.m>=2?MD.fitSeasonalNaive(train,cfg.m):MD.fitNaive(train);
    b.push(mase(sn.forecast(cfg.h).mean));
    let eb=null; MD.etsCandidates(train,cfg.m,N.min(train)>0).forEach(c=>{const f=MD.fitETSModel(train,cfg.m,c); if(f&&isFinite(f.aicc)&&(!eb||f.aicc<eb.aicc))eb=f;});
    e.push(eb?mase(eb.forecast(cfg.h).mean):NaN);
    const ar=MD.autoArima(train,cfg.m,{}); a.push(ar?mase(ar.forecast(cfg.h).mean):NaN);
    p80.push(SEL.coverage(test,run.forecast.levels[80].lower,run.forecast.levels[80].upper));
    p95.push(SEL.coverage(test,run.forecast.levels[95].lower,run.forecast.levels[95].upper));
  }
  const pe=o.map((v,i)=>v-e[i]).filter(isFinite), pa=o.map((v,i)=>v-a[i]).filter(isFinite);
  allOurs.push(...o); allBench.push(...b); dE.push(...pe); dA.push(...pa); c80.push(...p80); c95.push(...p95);
  console.log(name.padEnd(28)+N.mean(o).toFixed(3).padStart(7)+N.mean(b).toFixed(3).padStart(8)+
    N.mean(e.filter(isFinite)).toFixed(3).padStart(8)+N.mean(a.filter(isFinite)).toFixed(3).padStart(8)+
    ('  '+(N.mean(pe)>=0?'+':'')+N.mean(pe).toFixed(3)+' ±'+se(pe).toFixed(3)).padEnd(20)+
    ((N.mean(pa)>=0?'+':'')+N.mean(pa).toFixed(3)+' ±'+se(pa).toFixed(3)).padEnd(18)+
    (Math.round(100*N.mean(p80))+'%').padStart(5)+(Math.round(100*N.mean(p95))+'%').padStart(6));
 }
 console.log('\nPOOLED  ours='+N.mean(allOurs).toFixed(3)+'  snaive='+N.mean(allBench).toFixed(3)+
   '  ('+(100*(1-N.mean(allOurs)/N.mean(allBench))).toFixed(0)+'% better)');
 console.log('  ours - bestETS  = '+(N.mean(dE)>=0?'+':'')+N.mean(dE).toFixed(4)+' ± '+se(dE).toFixed(4)+'   (negative = we win)  t='+(N.mean(dE)/se(dE)).toFixed(2));
 console.log('  ours - autoARIMA= '+(N.mean(dA)>=0?'+':'')+N.mean(dA).toFixed(4)+' ± '+se(dA).toFixed(4)+'   t='+(N.mean(dA)/se(dA)).toFixed(2));
 console.log('  interval coverage: 80% band = '+(100*N.mean(c80)).toFixed(1)+'%   95% band = '+(100*N.mean(c95)).toFixed(1)+'%');
})();
