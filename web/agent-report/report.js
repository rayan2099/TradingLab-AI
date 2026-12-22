const palette = ['#007c69','#4164c6','#be6a23','#933cb6','#a44d60','#207683'];
const esc = s=>String(s??'').replace(/[<>&"']/g,x=>'&#'+x.charCodeAt(0)+';');
const fixed = n=>n==null||!Number.isFinite(n)?'—':n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const money = n=>'<bdi class="'+(n<0?'bad':n>0?'good':'')+'">'+(n>0?'+':'')+fixed(n)+'</bdi>';
const pct=n=>n==null?'—':fixed(n)+'%';
const uniq=a=>[...new Set(a)];
const index=r=>JSON.stringify([r.agent,r.version]);
export function stats(rows){
  const sessions=[...rows].sort((a,b)=>a.day.localeCompare(b.day)||a.id.localeCompare(b.id));
  const closed=sessions.flatMap(r=>r.trades).filter(t=>t.closed&&Number.isFinite(t.net)).sort((a,b)=>Date.parse(a.closed)-Date.parse(b.closed));
  let net=0,peak=0,dd=0,fees=0,wins=0;
  const totals=new Map();
  for(const t of closed){
    if(!totals.has(t.closed))totals.set(t.closed,0);
    totals.set(t.closed,totals.get(t.closed)+t.net);
    fees+=t.fees;wins+=Number(t.net>0);
  }
  for(const v of totals.values()){net+=v;peak=Math.max(peak,net);dd=Math.max(dd,peak-net);}
  const n=closed.length;
  return {sessions,n,net,dd,fees,win:n?wins*100/n:null,avg:n?net/n:null,
    open:sessions.flatMap(r=>r.trades).filter(t=>!t.closed).length,
    decisions:sessions.reduce((n,r)=>n+r.decisions.length,0)};
}
export function comparable(groups){
  if(groups.length<2)return false;
  const keys=groups.map(g=>g.sessions.map(s=>JSON.stringify([s.day,s.market,s.mode,s.currency,s.cohort,s.capital])).join('|'));
  return keys.every(k=>k===keys[0])&&groups.every(g=>g.n>0&&!g.open&&g.sessions.every(s=>s.agent&&s.cohort&&s.capital>0&&s.status==='done'&&s.trades.every(t=>Number.isFinite(t.net)&&t.closed)));
}
const css=`
:host{display:block;background:#f4f7fa;color:#142c43;font:15px/1.5 "IBM Plex Sans Arabic",Tahoma,Arial,sans-serif;container-type:inline-size;--line:#e1e8ed;--muted:#566d81;--green:#007360}
*{box-sizing:border-box}h1,h2,p{margin:0}h1{font-size:26px;letter-spacing:-.4px}h2{font-size:17px}button,select,input{cursor:pointer;border-radius:8px;padding:8px 12px;border:1px solid #cedae3;background:white;font:inherit;font-size:14px;color:inherit}button:hover{background:#e3f5ef}button:focus-visible,select:focus-visible,input:focus-visible{outline:3px solid #238aaa}button[aria-pressed=true],button.main{background:#006e60;color:white;border-color:#006e60}bdi{display:inline-block;direction:ltr;font-family:Arial,sans-serif;font-variant-numeric:tabular-nums}.mast,.row,.spread,.legend,.filters,.tabs{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.spread{justify-content:space-between}.mast{background:#112c44;color:white;padding:15px 24px;gap:18px}.mast strong{font-size:19px}.mast button{background:#203f57;border-color:#466277;color:white}.mast .main{background:#5bdbba;color:#0c3442;font-weight:bold}.push{margin-inline-start:auto}
main{padding:20px;max-width:1540px;margin:auto}.muted,small{color:var(--muted);font-size:13px}small{display:block;margin-top:3px}.pill{border-radius:6px;background:#eaf0f5;color:#38536b;padding:4px 9px;font-size:13px;display:inline-block}.warn{background:#fff1d7;color:#83500b}.green{background:#def5ed;color:#086049}.filters{margin:17px 0}.filters label{display:grid;gap:5px;font-size:12px;color:var(--muted)}.filters button{align-self:end}.cards{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}.box,.cards>div{background:#fff;border:1px solid var(--line);border-radius:13px;overflow:hidden;min-width:0}.box{margin-top:15px}.cards>div{padding:13px 16px}.cards strong{font-size:23px;display:block;margin-top:4px}.pad{padding:15px 18px}.line{border-bottom:1px solid var(--line)}.chart{padding:0 14px}.chart svg{display:block;width:100%;direction:ltr}.legend{padding:5px 18px 10px}.legend button{border:0;font-size:13px;padding:4px 8px}.dot{width:11px;height:11px;border-radius:50%;display:inline-block;margin-inline-end:7px}.good{color:var(--green)}.bad{color:#c03c50}.scroll{overflow:auto;max-height:505px}table{width:100%;text-align:start;border-collapse:collapse;white-space:nowrap;font-size:14px}th,td{padding:12px 14px;border-block-end:1px solid #e9eff3;text-align:start}th{position:sticky;top:0;background:#f5f8fb;color:#4e677c;font-size:13px;z-index:1}tr:hover{background:#f7fbfa}td button{border:0;padding:3px;background:none;font-weight:bold;text-align:start;color:#005f59}td input{width:17px;height:17px;accent-color:var(--green)}.message{padding:12px 18px;background:#ecf3fa;color:#334f67;font-size:13px}.empty{text-align:center;padding:40px;color:var(--muted)}.tabs{padding:10px 15px;gap:6px}.tabs button{font-size:13px}.meta{padding:10px 16px;font-size:13px;line-height:1.7}.note{padding:12px 0;font-size:13px;color:var(--muted)}
@container(max-width:800px){main{padding:12px}.cards{grid-template-columns:1fr 1fr}.mast{gap:8px;padding:11px}.mast strong{font-size:16px}h1{font-size:22px}.cards strong{font-size:19px}.filters label{flex:1;min-width:120px}.filters select,.filters input{width:100%;min-width:0;font-size:13px}.pad{padding:12px}.chart{padding:0}.legend{padding:4px}.cards>div{padding:11px}.cards{gap:7px}.scroll td,.scroll th{padding:9px}.row{gap:6px}}
`;
export function mountReport(host,source,language,preview=false){
 const root=host.shadowRoot||host.attachShadow({mode:'open'});
 let lang=language,scope='XSAU · SAR',period='',mode='',sort='net',picked=null,profile='',view='sessions',directory=false,preferred=null;
 const data=source;
 const l=(en,ar)=>lang==='ar'?ar:en;
 const title=r=>r.agent?esc(r.name):l('Unassigned history','سجل غير منسوب');
 const date=x=>x?'<bdi>'+esc(String(x).replace('T',' ').slice(0,16))+'</bdi>':'—';
 const btn=(action,text,c='')=>'<button data-a="'+esc(action)+'" class="'+c+'">'+text+'</button>';
 const table=(h,body)=>'<div class="scroll"><table><thead><tr>'+h.map(x=>'<th>'+x+'</th>').join('')+'</tr></thead><tbody>'+body+'</tbody></table></div>';
 const opts=(label,id,values,value)=>'<label>'+label+'<select data-opt="'+id+'">'+values.map(([k,v])=>'<option '+(k===value?'selected ':'')+'value="'+esc(k)+'">'+esc(v)+'</option>').join('')+'</select></label>';
 const text=(x,y,str)=>'<text x="'+x+'" y="'+y+'" fill="#597086" font-size="12" font-family="Arial">'+esc(str)+'</text>';
 const marketKey=r=>r.market+' · '+r.currency;
 const state=s=>({done:l('Completed','مكتملة'),running:l('Running','تعمل'),paused:l('Paused','متوقفة'),cancelled:l('Cancelled','ملغاة'),failed:l('Failed','فشلت')})[s]||esc(s);
 function chart(groups,days){
   if(!groups.length||!days.length)return '';
   const width=Math.max(350,Math.min(1420,host.clientWidth-60)),h=230,left=70;
   const pts=groups.map(g=>{
    let v=0;
    return [0,...days.map(d=>{
     const sessions=g.sessions.filter(s=>s.day===d);
     if(!sessions.length)return null;
     v+=stats(sessions).net;
     return v;
    })];
   });
   const vals=pts.flat().filter(Number.isFinite);
   const high=Math.max(1,...vals),low=Math.min(0,...vals),range=high-low;
   const x=i=>left+(width-left-32)*i/days.length,y=n=>17+((high-n)/range)*(h-55);
   let svg='';
   for(let i=0;i<=4;i++){
    const n=low+range*i/4;
    svg+='<path d="M'+left+' '+y(n)+' H'+(width-15)+'" stroke="#e4ecf3"/>'+text(3,y(n)+4,Math.round(n*10)/10);
   }
   svg+='<path d="M'+left+' '+y(0)+' H'+(width-15)+'" stroke="#859aac" stroke-dasharray="4 4"/>';
   const step=Math.max(1,Math.ceil(days.length/Math.max(2,width/100)));
   days.forEach((d,i)=>{if((days.length-i-1)%step===0)svg+=text(x(i+1)-18,h-9,d.slice(5));});
   pts.forEach((arr,j)=>{
    const color=groups[j].color;
    arr.forEach((n,i)=>{
     if(n==null)return;
     if(i&&arr[i-1]!=null)svg+='<path stroke="'+color+'" fill="none" stroke-width="2.6" d="M'+x(i-1)+' '+y(arr[i-1])+' L'+x(i)+' '+y(n)+'"/>';
     if(i&&(i===days.length||days.length<55||arr[i-1]==null||arr[i+1]==null))svg+='<circle cx="'+x(i)+'" cy="'+y(n)+'" r="3.5" fill="'+color+'"><title>'+title(groups[j].r)+' · '+days[i-1]+' · '+fixed(n)+'</title></circle>';
    });
   });
   return '<div class="chart" dir="ltr"><svg role="img" aria-label="'+l('Realized net by session','صافي النتائج حسب الجلسة')+'" viewBox="0 0 '+width+' '+h+'">'+svg+'</svg></div>';
 }
 function render(){
  const scopes=uniq(data.map(marketKey)).sort(),allKeys=uniq(data.map(index));
  if(!scopes.includes(scope))scope=scopes[0]||'';
  const markets=data.filter(r=>marketKey(r)===scope);
  const modes=uniq(markets.map(r=>r.mode)).sort();
  if(!modes.includes(mode))mode=modes[0]||'';
  const base=markets.filter(r=>r.mode===mode),dates=uniq(base.map(r=>r.day)).sort();
  const days=period?dates.slice(-Number(period)):dates;
  const runs=base.filter(r=>days.includes(r.day));
  const groups=uniq(runs.map(index)).map(k=>{
   const a=runs.filter(s=>index(s)===k);
   const id=allKeys.indexOf(k);
   return {key:k,id,r:a[0],color:palette[id%palette.length],...stats(a)};
  });
  groups.sort((a,b)=>Number(!!b.r.agent)-Number(!!a.r.agent)||Number(b.n>0)-Number(a.n>0)||(sort==='dd'?a.dd-b.dd:b[sort]-a[sort])||a.id-b.id);
  const g=groups.find(a=>a.key===profile);
  const selected=g?[g]:groups.filter(a=>picked?picked.has(a.key):!!a.r.agent).slice(0,6);
  const matched=comparable(selected);
  const consistent=groups.filter(a=>a.r.agent&&a.n&&!a.open).map(a=>[a,...groups.filter(b=>a!==b&&comparable([a,b]))]).sort((a,b)=>b.length-a.length)[0]||[];
  const favorite=groups.find(a=>a.key===preferred);
  const formatAgent=a=>title(a.r)+' · '+esc(a.r.version||'—');
  const currency=esc(markets[0]?.currency);
  const info=l('Realized results include fees and execution prices. Open positions are excluded. Drawdown is measured at trade closes only.','تشمل النتائج المحققة الرسوم وأسعار التنفيذ. المراكز المفتوحة مستبعدة. يُحسب التراجع من الصفقات المغلقة فقط.');
  const idcell=a=>'<span class="dot" style="background:'+a.color+'"></span>'+title(a.r)+'<small>'+esc(a.r.version||'—')+'</small>';
  let h='<style>'+css+'</style><div lang="'+lang+'" dir="'+(lang==='ar'?'rtl':'ltr')+'">';
  if(preview)h+='<div class="mast"><strong>TradingLab AI</strong>'+btn('all',l('Agents Performance','أداء الوكلاء'),'main')+'<span class="pill warn">'+l('Demo · fictional data','محاكاة · بيانات افتراضية')+'</span><div class="push">'+btn('lang',l('عربي','English'))+'</div></div>';
  h+='<main><div class="spread"><div><h1>'+(g?title(g.r)+' · '+esc(g.r.version):l('Agents Performance','أداء الوكلاء'))+'</h1><p class="muted">'+(g?l('Complete history in the selected scope','السجل الكامل ضمن الفلاتر المحددة'):l('Compare versions and inspect the sessions behind each result.','قارن الإصدارات وافتح الجلسات التي صنعت كل نتيجة.'))+'</p></div><div class="row">'+(g?btn('all',l('All agents','كل الوكلاء')):'')+btn('export',l('Export CSV','تصدير CSV'))+'</div></div>';
  if(data.length)h+='<div class="row" style="margin:14px 0">'+btn('directory',l('All agents · All markets','كل الوكلاء · جميع الأسواق'),directory?'main':'')+btn('compare',l('Compare agents','مقارنة الوكلاء'),!directory&&!g?'main':'')+'</div>';
  if(!data.length){root.innerHTML=h.replace(btn('export',l('Export CSV','تصدير CSV')),'')+'<div class="empty">'+l('No session history yet.','لا توجد جلسات مسجلة بعد.')+'</div></main></div>';return;}
  if(!directory&&favorite)h+='<div class="message spread"><span>'+l('Selected for review','المحدد للمراجعة')+' · <b>'+formatAgent(favorite)+'</b> · '+l('This selection grants no trading rights.','هذا الاختيار لا يمنح صلاحية التداول.')+'</span>'+btn('clear',l('Clear','إلغاء الاختيار'))+'</div>';
  if(directory){
    const keys=uniq(data.map(r=>JSON.stringify([index(r),marketKey(r),r.mode])));
    h+='<section class="box"><div class="pad"><h2>'+l('All recorded versions','جميع الإصدارات المسجّلة')+'</h2><small>'+l('Open any record to see every session, trade, order and decision for that market and mode.','اضغط على السجل لعرض كل الجلسات والصفقات والأوامر والقرارات في السوق ونوع الجلسة المحددين.')+'</small></div>';
    h+=table([l('Agent','الوكيل'),l('Market','السوق'),l('Mode','نوع الجلسة'),l('Sessions','جلسات'),l('Closed','مغلقة'),l('Open','مفتوحة'),l('Net','الصافي'),l('First','الأولى'),l('Latest','الأخيرة')],keys.map(k=>{
      const [id,m,kind]=JSON.parse(k);
      const history=data.filter(r=>index(r)===id&&marketKey(r)===m&&r.mode===kind);
      const a=stats(history),r=history[0];
      return '<tr><td>'+btn('go:'+data.indexOf(r),title(r)+'<small>'+esc(r.version)+'</small>')+'</td><td>'+esc(m)+'</td><td>'+(kind==='replay'?l('Replay','تاريخي'):l('Paper','ورقي'))+'</td><td>'+a.sessions.length+'</td><td>'+a.n+'</td><td>'+a.open+'</td><td>'+(a.n?money(a.net):'—')+'</td><td>'+date(a.sessions[0].day)+'</td><td>'+date(a.sessions.at(-1).day)+'</td></tr>';
    }).join(''))+'</section><div class="note">'+info+'</div>';
  }else{
  h+='<div class="filters">'+opts(l('Market','السوق'),'scope',scopes.map(k=>[k,k]),scope)+opts(l('Session type','نوع الجلسة'),'mode',modes.map(m=>[m,m==='replay'?l('Historical replay','إعادة تاريخية'):l('Paper monitoring','متابعة ورقية')]),mode)+opts(l('Trading dates','أيام التداول'),'period',[['',l('All history','كامل السجل')],['5',l('Last 5 dates','آخر ٥ أيام')],['20',l('Last 20 dates','آخر ٢٠ يوماً')]],period);
  if(!g)h+=opts(l('Sort by','ترتيب حسب'),'sort',[['net',l('Net P&L','صافي الربح')],['dd',l('Lowest drawdown','أقل تراجع')],['avg',l('Net per trade','متوسط الصفقة')],['n',l('Trade count','عدد الصفقات')]],sort)+btn('reset',l('Reset selection','إعادة التحديد'))+(consistent.length>=2?btn('match',l('Match conditions','توحيد ظروف المقارنة'),'main'):'');
  if(g&&g.r.agent&&g.key!==preferred)h+=btn('choose',l('Select for review','اختيار للمراجعة'),'main');
  h+='</div>';
  const cards=g?[[l('Net P&L','الصافي')+' · '+currency,g.n?money(g.net):'—'],[l('Closed trades','صفقات مغلقة'),g.n],[l('Win rate','نسبة الفوز'),pct(g.win)],[l('Max realized drawdown','أقصى تراجع محقق'),g.n?fixed(g.dd):'—']]:[[l('Agent versions','إصدارات الوكلاء'),groups.filter(a=>a.r.agent).length],[l('Sessions','الجلسات'),runs.length],[l('Closed trades','صفقات مغلقة'),groups.reduce((n,a)=>n+a.n,0)],[l('Open positions','مراكز مفتوحة'),groups.reduce((n,a)=>n+a.open,0)]];
  h+='<div class="cards">'+cards.map(([k,v])=>'<div><span class="muted">'+k+'</span><strong>'+v+'</strong></div>').join('')+'</div>';
  h+='<section class="box"><div class="spread pad"><h2>'+l('Cumulative net P&L','صافي الأرباح التراكمي')+' · '+currency+'</h2><span class="pill '+(matched?'green':'warn')+'">'+(g?l('By session date','حسب تاريخ الجلسة'):matched?l('Matched conditions','ظروف متطابقة'):l('Descriptive only','مقارنة وصفية فقط'))+'</span></div>';
  h+='<div class="legend">'+selected.map(a=>btn('open:'+a.id,'<span class="dot" style="background:'+a.color+'"></span>'+title(a.r)+' · '+esc(a.r.version)+'  '+(a.n?money(a.net):'—'))).join('')+'</div>';
  const visible=selected.filter(a=>a.n);
  h+=visible.length?chart(visible,days):'<div class="empty">'+l('Select an agent with closed trades.','اختر وكيلاً لديه صفقات مغلقة.')+'</div>';
  h+='<div class="message">'+(g?info:matched?l('Same dates, starting capital and test conditions. Historical results alone cannot establish a winner.','التواريخ ورأس المال وظروف التقييم متطابقة. النتائج السابقة وحدها لا تكفي لاختيار الأفضل.'):l('Compare up to six versions. Different or unknown conditions, sparse data and open positions prevent a fair ranking.','قارن حتى ستة إصدارات. اختلاف الظروف أو نقص البيانات أو وجود مراكز مفتوحة يمنع الترتيب العادل.'))+'</div></section>';
  if(matched){
    const leaders=(metric,extreme)=>{
      const best=extreme(...selected.map(a=>Math.round(a[metric]*100)));
      return selected.filter(a=>Math.round(a[metric]*100)===best).map(formatAgent).join(' / ')+' · <bdi>'+fixed(best/100)+' '+currency+'</bdi>';
    };
    h+='<section class="box pad spread"><div><small>'+l('Highest realized net','أعلى صافي ربح محقق')+'</small><b>'+leaders('net',Math.max)+'</b></div><div><small>'+l('Smallest realized drawdown','أقل تراجع محقق')+'</small><b>'+leaders('dd',Math.min)+'</b></div><div><small>'+l('Compared dates','أيام المقارنة')+'</small><b>'+uniq(selected[0].sessions.map(r=>r.day)).length+'</b></div></section>';
  }
  if(!g){
    h+='<section class="box"><div class="spread pad"><h2>'+l('Agent records','سجل الوكلاء')+'</h2><span class="muted">'+l('Select rows to compare · Click a name for history','حدّد للمقارنة · اضغط الاسم لفتح السجل')+'</span></div>'+table([l('Compare','مقارنة'),l('Agent / version','الوكيل والإصدار'),l('Sessions','جلسات'),l('Closed','مغلقة'),l('Open','مفتوحة'),l('Net','الصافي'),l('Win rate','نسبة الفوز'),l('Net / trade','متوسط الصفقة'),l('Drawdown','التراجع'),l('Fees','الرسوم'),l('Last session','آخر جلسة')],groups.map(a=>'<tr><td><input type="checkbox" aria-label="'+title(a.r)+' '+esc(a.r.version)+'" data-id="'+a.id+'" '+(selected.includes(a)?'checked':(!a.r.agent||selected.length>=6?'disabled':''))+'></td><td>'+btn('open:'+a.id,idcell(a))+'</td><td>'+a.sessions.length+'</td><td>'+a.n+'</td><td>'+a.open+'</td><td>'+(a.n?money(a.net):'—')+'</td><td>'+pct(a.win)+'</td><td>'+money(a.avg)+'</td><td>'+(a.n?fixed(a.dd):'—')+'</td><td>'+fixed(a.fees)+'</td><td>'+date(a.sessions.at(-1).day)+'</td></tr>').join(''))+'</section><p class="note">'+info+'</p>';
  }else{
    const tabs=[['sessions',l('Sessions','الجلسات')],['trades',l('Trades','الصفقات')],['orders',l('Orders','الأوامر')],['decisions',l('Decisions','القرارات')]];
    h+='<section class="box"><div class="spread pad line"><h2>'+l('Activity history','سجل النشاط')+'</h2><span class="muted">'+l('Timestamps in UTC','التوقيت UTC')+' · '+g.decisions+' '+l('decisions','قرارات')+'</span></div><div class="tabs">'+tabs.map(([k,v])=>btn('tab:'+k,v,view===k?'main':'')).join('')+'</div>';
    const contents=[...g.sessions].reverse().flatMap(s=>{
      const lead='<td>'+date(s.day)+'<small>'+esc(s.id.slice(0,8))+'</small></td>';
      const a=stats([s]);
      if(view==='sessions')return ['<tr>'+lead+'<td>'+state(s.status)+'</td><td>'+a.decisions+'</td><td>'+a.n+'</td><td>'+a.open+'</td><td>'+(a.n?money(a.net):'—')+'</td><td>'+fixed(a.fees)+'</td></tr>'];
      return s[view].map(t=>'<tr>'+lead+'<td>'+esc(t.symbol)+'</td>'+(view==='trades'?'<td>'+date(t.opened)+'</td><td>'+date(t.closed)+'</td><td>'+fixed(t.qty)+'</td><td>'+fixed(t.entry)+'</td><td>'+fixed(t.exit)+'</td><td>'+fixed(t.fees)+'</td><td>'+money(t.net)+'</td><td>'+esc(t.reason||'—')+'</td><td>'+esc(t.strategy||'—')+'</td>':view==='orders'?'<td>'+date(t.at)+'</td><td>'+esc(t.side)+'</td><td>'+esc(t.status)+'</td><td>'+fixed(t.qty)+'</td><td>'+fixed(t.price)+'</td><td>'+esc(t.reason)+'</td>':'<td>'+date(t.at)+'</td><td>'+esc(t.track)+'</td><td>'+esc(t.verdict)+'</td><td>'+esc(t.reason)+'</td><td>'+esc(t.strategy)+'</td>')+'</tr>');
    });
    const headings={sessions:['Status|الحالة','Decisions|القرارات','Closed|مغلقة','Open|مفتوحة','Net|الصافي','Fees|الرسوم'],trades:['Symbol|الرمز','Opened|الدخول','Closed|الخروج','Qty|الكمية','Entry|سعر الدخول','Exit|سعر الخروج','Fees|الرسوم','Net|الصافي','Reason|السبب','Strategy ID|معرّف الاستراتيجية'],orders:['Symbol|الرمز','Requested|الوقت','Side|النوع','Status|الحالة','Qty|الكمية','Price|السعر','Reason|السبب'],decisions:['Symbol|الرمز','Decision time|التوقيت','Track|المسار','Verdict|القرار','Reason|السبب','Strategy ID|معرّف الاستراتيجية']};
    h+=contents.length?table([l('Session','الجلسة'),...headings[view].map(s=>l(...s.split('|')))],contents.join('')):'<div class="empty">'+l('No records','لا توجد سجلات')+'</div>';
    h+='</section>';
  }
  }
  h+='<p class="note">'+l('Only sessions with verified attribution count for an agent. Unassigned history remains accessible. Amounts are in the displayed currency.','تُنسب الجلسات الموثّقة فقط إلى الوكيل. يبقى السجل غير المنسوب متاحاً. المبالغ بعملة السوق المعروضة.')+'</p></main></div>';
  root.innerHTML=h;
  root.querySelector("div[lang]").onclick=e=>{
    const b=e.target.closest('button');if(!b)return;
    const [cmd,v]=b.dataset.a.split(':');
    if(cmd==='lang')lang=l('ar','en');
    if(cmd==='open'){profile=allKeys[Number(v)];view='sessions';}
    if(cmd==='directory'||cmd==='all'){directory=true;profile='';}
    if(cmd==='compare'){directory=false;profile='';}
    if(cmd==='go'){
      const r=data[Number(v)];if(scope!==marketKey(r)||mode!==r.mode)preferred=null;directory=false;scope=marketKey(r);mode=r.mode;profile=index(r);period='';view='sessions';picked=null;
    }
    if(cmd==='match')picked=new Set(consistent.slice(0,6).map(a=>a.key));
    if(cmd==='choose'&&g?.r.agent)preferred=g.key;
    if(cmd==='clear')preferred=null;
    if(cmd==='reset')picked=null;
    if(cmd==='tab')view=v;
    if(cmd==='export'){
      const sanitize=raw=>{const v=String(raw??'');return '"'+(/^[=+@\-\t\r]/.test(v)&&!/^[-+]?[0-9.,]+$/.test(v)?"'":'')+v.replaceAll('"','""')+'"';};
      const csv=Array.from(root.querySelectorAll('tr'),(tr,i)=>[...(directory?[]:i===0?['Market','Mode']:[scope,mode]),...(g?(i===0?['Agent','Version','Table']:[g.r.name||'Unassigned',g.r.version||'',view]):[]),...Array.from(tr.children,td=>td.innerText.replaceAll('\n',' ')).slice(g||directory?0:1)].map(sanitize).join(',')).join('\r\n');
      const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'}));a.download='TradingLab-'+(g?view:'agents')+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);return;
    }
    render();if(cmd==='open'||cmd==='all'||cmd==='go')host.scrollIntoView({block:'start'});
  };
  root.querySelector("div[lang]").onchange=e=>{
    const {opt,id}=e.target.dataset,v=e.target.value;
    if(id!=null){picked=new Set(selected.map(a=>a.key));if(e.target.checked)picked.add(allKeys[+id]);else picked.delete(allKeys[+id]);}
    if(opt==='scope'){preferred=null;scope=v;profile='';picked=null;}
    if(opt==='mode'){preferred=null;mode=v;profile='';picked=null;}
    if(opt==='period'){period=v;if(profile&&!data.some(s=>index(s)===profile&&marketKey(s)===scope&&s.mode===mode&&(!v||dates.slice(-Number(v)).includes(s.day))))profile='';}
    if(opt==='sort')sort=v;
    render();
  };
 }
 render();
 let width=host.clientWidth;const size=new ResizeObserver(()=>{if(width!==host.clientWidth){width=host.clientWidth;render();}});size.observe(host);
 return ()=>{size.disconnect();root.replaceChildren();};
}
