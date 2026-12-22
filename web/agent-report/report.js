/* The report shows totals that the server computed over the whole history and loads details page by page.
   It never decides who may trade: selecting an agent here is a view and grants nothing. */
const palette = ['#007c69','#4164c6','#be6a23','#933cb6','#a44d60','#207683'];
const esc = s=>String(s??'').replace(/[<>&"']/g,x=>'&#'+x.charCodeAt(0)+';');
const fixed = n=>n==null||!Number.isFinite(n)?'—':n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const money = n=>'<bdi class="'+(n<0?'bad':n>0?'good':'')+'">'+(n>0?'+':'')+fixed(n)+'</bdi>';
const pct=n=>n==null?'—':fixed(n)+'%';
const index=r=>JSON.stringify([r.agent,r.version]);
/** The largest set of versions with complete results under the same conditions: same dates, candles, capital and rules. */
export function matching(groups){
  const sets=new Map();
  for(const g of groups)if(g.agent&&g.complete)sets.set(g.conditions,[...(sets.get(g.conditions)||[]),g]);
  return [...sets.values()].sort((a,b)=>b.length-a.length)[0]||[];
}
export function comparable(groups){
  return groups.length>1&&groups.every(g=>g.agent&&g.complete&&g.conditions===groups[0].conditions);
}
/** One CSV cell. A leading formula sign is made harmless, except in plain numbers. */
export const cell=raw=>{const v=String(raw??'');return '"'+(/^[=+@\-\t\r]/.test(v)&&!/^[-+]?[0-9.,]+$/.test(v)?"'":'')+v.replaceAll('"','""')+'"';};
const css=`
:host{display:block;background:#f4f7fa;color:#142c43;font:15px/1.5 "IBM Plex Sans Arabic",Tahoma,Arial,sans-serif;container-type:inline-size;--line:#e1e8ed;--muted:#566d81;--green:#007360}
*{box-sizing:border-box}h1,h2,p{margin:0}h1{font-size:26px;letter-spacing:-.4px}h2{font-size:17px}button,select,input{cursor:pointer;border-radius:8px;padding:8px 12px;border:1px solid #cedae3;background:white;font:inherit;font-size:14px;color:inherit}button:hover{background:#e3f5ef}button:focus-visible,select:focus-visible,input:focus-visible{outline:3px solid #238aaa}button[aria-pressed=true],button.main{background:#006e60;color:white;border-color:#006e60}bdi{display:inline-block;direction:ltr;font-family:Arial,sans-serif;font-variant-numeric:tabular-nums}.mast,.row,.spread,.legend,.filters,.tabs{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.spread{justify-content:space-between}.mast{background:#112c44;color:white;padding:15px 24px;gap:18px}.mast strong{font-size:19px}.mast button{background:#203f57;border-color:#466277;color:white}.mast .main{background:#5bdbba;color:#0c3442;font-weight:bold}.push{margin-inline-start:auto}
main{padding:20px;max-width:1540px;margin:auto}.muted,small{color:var(--muted);font-size:13px}small{display:block;margin-top:3px}.pill{border-radius:6px;background:#eaf0f5;color:#38536b;padding:4px 9px;font-size:13px;display:inline-block}.warn{background:#fff1d7;color:#83500b}.green{background:#def5ed;color:#086049}.filters{margin:17px 0}.filters label{display:grid;gap:5px;font-size:12px;color:var(--muted)}.filters button{align-self:end}.cards{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}.box,.cards>div{background:#fff;border:1px solid var(--line);border-radius:13px;overflow:hidden;min-width:0}.box{margin-top:15px}.cards>div{padding:13px 16px}.cards strong{font-size:23px;display:block;margin-top:4px}.pad{padding:15px 18px}.line{border-bottom:1px solid var(--line)}.chart{padding:0 14px}.chart svg{display:block;width:100%;direction:ltr}.legend{padding:5px 18px 10px}.legend button{border:0;font-size:13px;padding:4px 8px}.dot{width:11px;height:11px;border-radius:50%;display:inline-block;margin-inline-end:7px}.good{color:var(--green)}.bad{color:#c03c50}.scroll{overflow:auto;max-height:505px}table{width:100%;text-align:start;border-collapse:collapse;white-space:nowrap;font-size:14px}th,td{padding:12px 14px;border-block-end:1px solid #e9eff3;text-align:start}th{position:sticky;top:0;background:#f5f8fb;color:#4e677c;font-size:13px;z-index:1}tr:hover{background:#f7fbfa}td button{border:0;padding:3px;background:none;font-weight:bold;text-align:start;color:#005f59}td input{width:17px;height:17px;accent-color:var(--green)}.message{padding:12px 18px;background:#ecf3fa;color:#334f67;font-size:13px}.empty{text-align:center;padding:40px;color:var(--muted)}.tabs{padding:10px 15px;gap:6px}.tabs button{font-size:13px}.meta{padding:10px 16px;font-size:13px;line-height:1.7}.note{padding:12px 0;font-size:13px;color:var(--muted)}
@container(max-width:800px){main{padding:12px}.cards{grid-template-columns:1fr 1fr}.mast{gap:8px;padding:11px}.mast strong{font-size:16px}h1{font-size:22px}.cards strong{font-size:19px}.filters label{flex:1;min-width:120px}.filters select,.filters input{width:100%;min-width:0;font-size:13px}.pad{padding:12px}.chart{padding:0}.legend{padding:4px}.cards>div{padding:11px}.cards{gap:7px}.scroll td,.scroll th{padding:9px}.row{gap:6px}}
.more{text-align:center;padding:12px}main[aria-busy=true]{opacity:.65}.fail{padding:12px 18px;background:#fde8ea;color:#8d1f31;border-radius:10px;margin:12px 0}
`;
export function mountReport(host,api,lang){
 const root=host.shadowRoot||host.attachShadow({mode:'open'});
 const f={market:'',mode:'',period:'',cohort:''};
 let data=null,failed=null,busy=false,sort='net',picked=null,profile=null,view='sessions',directory=false,preferred=null,history={rows:[],next:null},ticket=0,dead=false,wantMatch=false;
 const l=(en,ar)=>lang==='ar'?ar:en;
 const title=r=>r.agent?esc(r.name):l('Unassigned history','سجل غير منسوب');
 const date=x=>x?'<bdi>'+esc(String(x).replace('T',' ').slice(0,16))+'</bdi>':'—';
 const btn=(action,text,c='')=>'<button data-a="'+esc(action)+'" class="'+c+'">'+text+'</button>';
 const table=(h,body)=>'<div class="scroll" tabindex="0"><table><thead><tr>'+h.map(x=>'<th>'+x+'</th>').join('')+'</tr></thead><tbody>'+body+'</tbody></table></div>';
 const opts=(label,id,values,value)=>'<label>'+label+'<select data-opt="'+id+'">'+values.map(([k,v])=>'<option '+(k===value?'selected ':'')+'value="'+esc(k)+'">'+esc(v)+'</option>').join('')+'</select></label>';
 const text=(x,y,str)=>'<text x="'+x+'" y="'+y+'" fill="#597086" font-size="12" font-family="Arial">'+esc(str)+'</text>';
 const code=(kind,x,params)=>x==null||x===''?'—':api.label(kind,x,params);
 function chart(groups,days){
   if(!groups.length||!days.length)return '';
   const width=Math.max(350,Math.min(1420,host.clientWidth-60)),h=230,left=70;
   const pts=groups.map(g=>{
    let v=0;
    const net=new Map(g.days||[]),had=new Set(g.dates);
    return [0,...days.map(d=>had.has(d)?(v+=net.get(d)||0):null)];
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
    let from=0;
    arr.forEach((n,i)=>{
     if(n==null||!i)return;
     // a gap means no session on those dates; the line resumes from the last total
     svg+='<path stroke="'+color+'" fill="none" stroke-width="2.6" '+(i-from>1?'stroke-dasharray="2 5" ':'')+'d="M'+x(from)+' '+y(arr[from])+' L'+x(i)+' '+y(n)+'"/>';
     from=i;
     if(days.length<55||i===days.length)svg+='<circle cx="'+x(i)+'" cy="'+y(n)+'" r="4" fill="'+color+'"><title>'+title(groups[j])+' · '+days[i-1]+' · '+fixed(n)+'</title></circle>';
    });
   });
   return '<div class="chart" dir="ltr"><svg role="img" aria-label="'+l('Realized net by session','صافي النتائج حسب الجلسة')+'" viewBox="0 0 '+width+' '+h+'">'+svg+'</svg></div>';
 }
 async function load(more){
  const mine=++ticket;
  busy=true;failed=null;render();
  try{
   if(!more){
    const got=await api.report(f);
    if(mine!==ticket||dead)return;
    data=got;
    if(got.scope){f.market=got.scope.market;f.mode=got.scope.mode;}
    if(wantMatch){const m=matching(got.groups);if(m.length>1)picked=new Set(m.slice(0,6).map(index));wantMatch=false;}
   }
   if(profile){
    const page=await api.history({...f,view,agent:profile.agent,version:profile.version,...(more?{cursor:history.next}:{})});
    if(mine!==ticket||dead)return;
    history={rows:more?[...history.rows,...page.rows]:page.rows,next:page.next};
   }
  }catch(e){if(mine===ticket)failed=api.label('error',e.message);}
  if(mine===ticket&&!dead){busy=false;render();}
 }
 const HEAD={
  sessions:['Session|الجلسة','Status|الحالة','Decisions|القرارات','Closed|مغلقة','Open|مفتوحة','Net|الصافي','Fees|الرسوم'],
  trades:['Session|الجلسة','Symbol|الرمز','Opened|الدخول','Closed|الخروج','Qty|الكمية','Entry|سعر الدخول','Exit|سعر الخروج','Fees|الرسوم','Net|الصافي','Reason|السبب','Strategy ID|معرّف الاستراتيجية'],
  orders:['Session|الجلسة','Symbol|الرمز','Requested|الوقت','Side|النوع','Status|الحالة','Qty|الكمية','Price|السعر','Reason|السبب'],
  decisions:['Session|الجلسة','Symbol|الرمز','Decision time|التوقيت','Track|المسار','Verdict|القرار','Reason|السبب','Strategy ID|معرّف الاستراتيجية']};
 /** Plain values of one history row, used by the table and by the CSV. */
 const values=(t,kind)=>kind==='sessions'?[t.day,code('status',t.status),t.decisions,t.closed,t.open,t.net,t.fees]
  :kind==='trades'?[t.day,t.symbol,t.opened_at,t.closed_at,t.qty,t.entry,t.exit,t.fees,t.net,code('reason',t.reason)+(t.closed_by?' · '+l('closed by ','أغلقه ')+t.closed_by:''),t.strategy]
  :kind==='orders'?[t.day,t.symbol,t.requested_at,code('side',t.side),code('order',t.status),t.qty,t.price,code('reason',t.reason)]
  :[t.day,t.symbol,t.decided_at,code('track',t.track),code('verdict',t.verdict),code('reason',t.reason,t.params),t.strategy];
 const NET={sessions:5,trades:8},TIME={trades:[2,3],orders:[2],decisions:[2]},COUNT={sessions:[2,3,4]};
 const show=(t,kind)=>values(t,kind).map((v,i)=>{
  if(!i)return '<td>'+date(v)+'<small>'+esc(t.run_id.slice(0,8))+(t.archived?' · '+l('from an erased sandbox','من تجربة مُسحت'):'')+'</small></td>';
  if(NET[kind]===i)return '<td>'+(v==null?'—':money(v))+'</td>';
  if(TIME[kind]?.includes(i))return '<td>'+date(v)+'</td>';
  return '<td>'+(typeof v==='number'&&!COUNT[kind]?.includes(i)?'<bdi>'+fixed(v)+'</bdi>':esc(v??'—'))+'</td>';
 }).join('');
 const info=()=>l('Realized results include fees and execution prices. Open positions are excluded. Drawdown is measured at trade closes only. Model costs are kept apart and never count as trading fees.','تشمل النتائج المحققة الرسوم وأسعار التنفيذ. المراكز المفتوحة مستبعدة. يُحسب التراجع من الصفقات المغلقة فقط. تكلفة النماذج منفصلة ولا تُحسب ضمن رسوم التداول.');
 function groupsNow(){
  const keys=[...new Set([...data.directory,...data.groups].map(index))].sort();
  const g=data.groups.map(x=>{const id=keys.indexOf(index(x));return {...x,key:index(x),id,color:palette[id%palette.length],win:x.closed?x.wins*100/x.closed:null,avg:x.closed?x.net/x.closed:null};});
  return g.sort((a,b)=>Number(!!b.agent)-Number(!!a.agent)||Number(b.closed>0)-Number(a.closed>0)||(sort==='drawdown'?a.drawdown-b.drawdown:(b[sort]??0)-(a[sort]??0))||a.id-b.id);
 }
 function chosen(groups){
  const auto=f.cohort?matching(groups):[];
  return (picked?groups.filter(a=>picked.has(a.key)):auto.length>1?auto:groups.filter(a=>a.agent)).slice(0,6);
 }
 function render(){
  if(dead)return;
  const open='<style>'+css+'</style><div lang="'+lang+'" dir="'+(lang==='ar'?'rtl':'ltr')+'"><main aria-busy="'+busy+'">';
  const heading=(name,sub,extra)=>'<div class="spread"><div><h1>'+name+'</h1><p class="muted">'+sub+'</p></div><div class="row">'+extra+'</div></div>';
  const error=failed?'<div class="fail" role="alert">'+esc(failed)+' '+btn('retry',l('Try again','إعادة المحاولة'))+'</div>':'';
  if(!data||!data.scopes.length){
   root.innerHTML=open+heading(l('Agents Performance','أداء الوكلاء'),l('Compare versions and inspect the sessions behind each result.','قارن الإصدارات وافتح الجلسات التي صنعت كل نتيجة.'),'')+error+(failed?'':'<div class="empty">'+(busy?l('Loading…','جارٍ التحميل…'):l('No session history yet.','لا توجد جلسات مسجلة بعد.'))+'</div>')+'</main></div>';
   return bind([]);
  }
  const groups=groupsNow(),g=profile&&groups.find(a=>a.key===index(profile)),selected=g?[g]:chosen(groups),matched=!!f.cohort&&comparable(selected);
  const favorite=groups.find(a=>a.key===preferred),currency=esc(data.scope.currency);
  const formatAgent=a=>title(a)+' · '+esc(a.version||'—');
  const who=profile&&(g||data.directory.find(d=>index(d)===index(profile))||profile);
  let h=open+heading(who?title(who)+' · '+esc(who.version):l('Agents Performance','أداء الوكلاء'),who?l('Complete history in the selected scope','السجل الكامل ضمن الفلاتر المحددة'):l('Compare versions and inspect the sessions behind each result.','قارن الإصدارات وافتح الجلسات التي صنعت كل نتيجة.'),(who?btn('all',l('All agents','كل الوكلاء')):'')+btn('export',l('Export CSV','تصدير CSV')))+error;
  h+='<div class="row" style="margin:14px 0">'+btn('directory',l('All agents · All markets','كل الوكلاء · جميع الأسواق'),directory?'main':'')+btn('compare',l('Compare agents','مقارنة الوكلاء'),!directory&&!profile?'main':'')+'</div>';
  if(!directory&&favorite)h+='<div class="message spread"><span>'+l('Selected for review','المحدد للمراجعة')+' · <b>'+formatAgent(favorite)+'</b> · '+l('This selection grants no trading rights.','هذا الاختيار لا يمنح صلاحية التداول.')+'</span>'+btn('clear',l('Clear','إلغاء الاختيار'))+'</div>';
  if(directory){
    h+='<section class="box"><div class="pad"><h2>'+l('All recorded versions','جميع الإصدارات المسجّلة')+'</h2><small>'+l('Open any record to see every session, trade, order and decision for that market and mode.','اضغط على السجل لعرض كل الجلسات والصفقات والأوامر والقرارات في السوق ونوع الجلسة المحددين.')+'</small></div>';
    h+=table([l('Agent','الوكيل'),l('Market','السوق'),l('Mode','نوع الجلسة'),l('Sessions','جلسات'),l('Closed','مغلقة'),l('Open','مفتوحة'),l('Net','الصافي'),l('First','الأولى'),l('Latest','الأخيرة')],data.directory.map((r,i)=>'<tr><td>'+btn('go:'+i,title(r)+'<small>'+esc(r.version)+'</small>')+'</td><td>'+esc(code('market',r.market))+' · '+esc(r.currency)+'</td><td>'+esc(code('mode',r.mode))+'</td><td>'+r.sessions+'</td><td>'+r.closed+'</td><td>'+r.open+'</td><td>'+(r.closed?money(r.net):'—')+'</td><td>'+date(r.first)+'</td><td>'+date(r.last)+'</td></tr>').join(''))+'</section><div class="note">'+info()+'</div>';
  }else{
  const markets=[...new Map(data.scopes.map(s=>[s.market,code('market',s.market)+' · '+s.currency]))],modes=data.scopes.filter(s=>s.market===f.market).map(s=>[s.mode,code('mode',s.mode)]);
  h+='<div class="filters">'+opts(l('Market','السوق'),'market',markets,f.market)+opts(l('Session type','نوع الجلسة'),'mode',modes,f.mode)+opts(l('Trading dates','أيام التداول'),'period',[['',l('All history','كامل السجل')],['5',l('Last 5 dates','آخر ٥ أيام')],['20',l('Last 20 dates','آخر ٢٠ يوماً')]],f.period)
    +opts(l('Conditions','ظروف التقييم'),'cohort',[['',l('Any (descriptive only)','أي ظروف (وصفي فقط)')],...data.cohorts.map(c=>[c.cohort,l('Comparison','مقارنة')+' '+c.first+(c.last===c.first?'':' '+l('to','إلى')+' '+c.last)+' · '+c.agents+' '+l('agents','وكلاء')+' · '+fixed(c.capital)])],f.cohort);
  if(!profile)h+=opts(l('Sort by','ترتيب حسب'),'sort',[['net',l('Net P&L','صافي الربح')],['drawdown',l('Lowest drawdown','أقل تراجع')],['avg',l('Net per trade','متوسط الصفقة')],['closed',l('Trade count','عدد الصفقات')]],sort)+btn('reset',l('Reset selection','إعادة التحديد'))+(data.cohorts.some(c=>c.agents>1)?btn('match',l('Match conditions','توحيد ظروف المقارنة'),'main'):'');
  if(g?.agent&&g.key!==preferred)h+=btn('choose',l('Select for review','اختيار للمراجعة'),'main');
  h+='</div>';
  const sum=k=>groups.reduce((n,a)=>n+a[k],0);
  const cards=g?[[l('Net P&L','الصافي')+' · '+currency,g.closed?money(g.net):'—'],[l('Closed trades','صفقات مغلقة'),g.closed],[l('Win rate','نسبة الفوز'),pct(g.win)],[l('Max realized drawdown','أقصى تراجع محقق'),g.closed?fixed(g.drawdown):'—']]:[[l('Agent versions','إصدارات الوكلاء'),groups.filter(a=>a.agent).length],[l('Sessions','الجلسات'),sum('sessions')],[l('Closed trades','صفقات مغلقة'),sum('closed')],[l('Open positions','مراكز مفتوحة'),sum('open')]];
  h+='<div class="cards">'+cards.map(([k,v])=>'<div><span class="muted">'+k+'</span><strong>'+v+'</strong></div>').join('')+'</div>';
  h+='<section class="box"><div class="spread pad"><h2>'+l('Cumulative net P&L','صافي الأرباح التراكمي')+' · '+currency+'</h2><span class="pill '+(matched?'green':'warn')+'">'+(profile?l('By session date','حسب تاريخ الجلسة'):matched?l('Matched conditions','ظروف متطابقة'):l('Descriptive only','مقارنة وصفية فقط'))+'</span></div>';
  h+='<div class="legend">'+selected.map(a=>btn('open:'+a.id,'<span class="dot" style="background:'+a.color+'"></span>'+title(a)+' · '+esc(a.version)+'  '+(a.closed?money(a.net):'—'))).join('')+'</div>';
  const visible=selected.filter(a=>a.closed);
  h+=visible.length?chart(visible,data.days):'<div class="empty">'+l('Select an agent with closed trades.','اختر وكيلاً لديه صفقات مغلقة.')+'</div>';
  h+='<div class="message">'+(profile?info():matched?l('Same dates, candles, starting capital, rules, limits and costs. Historical results alone cannot establish a winner.','التواريخ والشموع ورأس المال والقواعد والحدود والتكاليف متطابقة. النتائج السابقة وحدها لا تكفي لاختيار الأفضل.'):l('Compare up to six versions. Different or unknown conditions, sparse data and open positions prevent a fair ranking.','قارن حتى ستة إصدارات. اختلاف الظروف أو نقص البيانات أو وجود مراكز مفتوحة يمنع الترتيب العادل.'))+'</div></section>';
  if(matched){
    const leaders=(metric,extreme)=>{
      const best=extreme(...selected.map(a=>Math.round((a[metric]??0)*100)));
      return selected.filter(a=>Math.round((a[metric]??0)*100)===best).map(formatAgent).join(' / ')+' · <bdi>'+fixed(best/100)+' '+currency+'</bdi>';
    };
    h+='<section class="box pad spread"><div><small>'+l('Highest realized net','أعلى صافي ربح محقق')+'</small><b>'+leaders('net',Math.max)+'</b></div><div><small>'+l('Smallest realized drawdown','أقل تراجع محقق')+'</small><b>'+leaders('drawdown',Math.min)+'</b></div><div><small>'+l('Compared dates','أيام المقارنة')+'</small><b>'+selected[0].dates.length+'</b></div></section>';
  }
  if(!profile){
    const idcell=a=>'<span class="dot" style="background:'+a.color+'"></span>'+title(a)+'<small>'+esc(a.version||'—')+'</small>';
    h+='<section class="box"><div class="spread pad"><h2>'+l('Agent records','سجل الوكلاء')+'</h2><span class="muted">'+l('Select rows to compare · Click a name for history','حدّد للمقارنة · اضغط الاسم لفتح السجل')+'</span></div>'+table([l('Compare','مقارنة'),l('Agent / version','الوكيل والإصدار'),l('Sessions','جلسات'),l('Closed','مغلقة'),l('Open','مفتوحة'),l('Net','الصافي'),l('Win rate','نسبة الفوز'),l('Net / trade','متوسط الصفقة'),l('Drawdown','التراجع'),l('Fees','الرسوم'),l('Last session','آخر جلسة')],groups.map(a=>'<tr><td><input type="checkbox" aria-label="'+title(a)+' '+esc(a.version)+'" data-id="'+a.id+'" '+(selected.includes(a)?'checked':(!a.agent||selected.length>=6?'disabled':''))+'></td><td>'+btn('open:'+a.id,idcell(a))+'</td><td>'+a.sessions+'</td><td>'+a.closed+'</td><td>'+a.open+'</td><td>'+(a.closed?money(a.net):'—')+'</td><td>'+pct(a.win)+'</td><td>'+(a.closed?money(a.avg):'—')+'</td><td>'+(a.closed?fixed(a.drawdown):'—')+'</td><td>'+fixed(a.fees)+'</td><td>'+date(a.last)+'</td></tr>').join(''))+'</section><p class="note">'+info()+'</p>';
  }else{
    const tabs=[['sessions',l('Sessions','الجلسات')],['trades',l('Trades','الصفقات')],['orders',l('Orders','الأوامر')],['decisions',l('Decisions','القرارات')]];
    h+='<section class="box"><div class="spread pad line"><h2>'+l('Activity history','سجل النشاط')+'</h2><span class="muted">'+l('Timestamps in UTC','التوقيت UTC')+(g?' · '+g.decisions+' '+l('decisions','قرارات'):'')+'</span></div><div class="tabs">'+tabs.map(([k,v])=>btn('tab:'+k,v,view===k?'main':'')).join('')+'</div>';
    h+=history.rows.length?table(HEAD[view].map(s=>l(...s.split('|'))),history.rows.map(t=>'<tr>'+show(t,view)+'</tr>').join('')):'<div class="empty">'+(busy?l('Loading…','جارٍ التحميل…'):l('No records','لا توجد سجلات'))+'</div>';
    if(history.next)h+='<div class="more">'+btn('more',l('Load more','تحميل المزيد'))+'</div>';
    h+='</section>';
  }
  }
  h+='<p class="note">'+l('Only sessions with verified attribution count for an agent. Unassigned history remains accessible. Results stay in this history permanently, also after the sandbox is erased. Amounts are in the displayed currency.','تُنسب الجلسات الموثّقة فقط إلى الوكيل. يبقى السجل غير المنسوب متاحاً. تبقى النتائج في هذا السجل دائماً، حتى بعد مسح التجربة. المبالغ بعملة السوق المعروضة.')+'</p></main></div>';
  root.innerHTML=h;
  bind(groups,selected);
 }
 async function exportCsv(groups){
  let head,lines;
  if(directory){
   head=['Agent|الوكيل','Version|الإصدار','Market|السوق','Currency|العملة','Mode|نوع الجلسة','Sessions|جلسات','Closed|مغلقة','Open|مفتوحة','Net|الصافي','First|الأولى','Latest|الأخيرة'];
   lines=data.directory.map(r=>[r.name||l('Unassigned','غير منسوب'),r.version,r.market,r.currency,code('mode',r.mode),r.sessions,r.closed,r.open,r.net,r.first,r.last]);
  }else if(profile){
   const all=[],kind=view,who=profile;
   let cursor=null;
   do{   // every page, not only the ones on screen
    const page=await api.history({...f,view:kind,agent:who.agent,version:who.version,...(cursor?{cursor}:{})});
    all.push(...page.rows);cursor=page.next;
   }while(cursor);
   head=['Market|السوق','Mode|نوع الجلسة','Agent|الوكيل','Version|الإصدار','Session ID|معرّف الجلسة',...HEAD[kind]];
   lines=all.map(t=>[f.market,code('mode',f.mode),who.name||l('Unassigned','غير منسوب'),who.version,t.run_id,...values(t,kind)]);
  }else{
   head=['Market|السوق','Mode|نوع الجلسة','Conditions|ظروف التقييم','Agent|الوكيل','Version|الإصدار','Sessions|جلسات','Closed|مغلقة','Open|مفتوحة','Net|الصافي','Win rate %|نسبة الفوز %','Net / trade|متوسط الصفقة','Drawdown|التراجع','Fees|الرسوم','Latest|الأخيرة'];
   lines=groups.map(a=>[f.market,code('mode',f.mode),f.cohort,a.name||l('Unassigned','غير منسوب'),a.version,a.sessions,a.closed,a.open,a.net,a.win,a.avg,a.drawdown,a.fees,a.last]);
  }
  const csv=[head.map(s=>l(...s.split('|'))),...lines].map(r=>r.map(cell).join(',')).join('\r\n');
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'}));a.download='TradingLab-'+(directory?'all-agents':profile?view:'agents')+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
 }
 function bind(groups,selected=[]){
  const at=root.querySelector('div[lang]');
  at.onclick=e=>{
    const b=e.target.closest('button');if(!b)return;
    const cut=b.dataset.a.indexOf(':'),cmd=cut<0?b.dataset.a:b.dataset.a.slice(0,cut),v=b.dataset.a.slice(cut+1);
    const top=()=>host.scrollIntoView({block:'start'});
    if(cmd==='retry')return void load();
    if(cmd==='more')return void(busy||load(true));
    if(cmd==='export')return void exportCsv(groups).catch(x=>{failed=api.label('error',x.message);render();});
    if(cmd==='open'){profile=groups.find(a=>a.id===Number(v));view='sessions';history={rows:[],next:null};top();return void load();}
    if(cmd==='go'){const r=data.directory[Number(v)];if(f.market!==r.market||f.mode!==r.mode)preferred=null;Object.assign(f,{market:r.market,mode:r.mode,period:'',cohort:''});directory=false;profile=r;view='sessions';picked=null;history={rows:[],next:null};top();return void load();}
    if(cmd==='tab'){view=v;history={rows:[],next:null};return void load();}
    if(cmd==='match'){f.cohort=f.cohort&&data.cohorts.some(c=>c.cohort===f.cohort&&c.agents>1)?f.cohort:data.cohorts.find(c=>c.agents>1).cohort;wantMatch=true;return void load();}
    if(cmd==='directory'||cmd==='all'){directory=true;profile=null;top();}
    if(cmd==='compare'){directory=false;profile=null;}
    if(cmd==='choose')preferred=index(profile);
    if(cmd==='clear')preferred=null;
    if(cmd==='reset')picked=null;
    render();
  };
  at.onchange=e=>{
    const {opt,id}=e.target.dataset,v=e.target.value;
    if(id!=null){picked=new Set(selected.map(a=>a.key));const k=groups.find(a=>a.id===+id).key;if(e.target.checked)picked.add(k);else picked.delete(k);return render();}
    if(opt==='sort'){sort=v;return render();}
    f[opt]=v;
    if(opt==='market'||opt==='mode'){preferred=null;profile=null;f.cohort='';}
    if(opt!=='period')picked=null;
    history={rows:[],next:null};
    void load();
  };
 }
 void load();
 let width=host.clientWidth;const size=new ResizeObserver(()=>{if(width!==host.clientWidth){width=host.clientWidth;render();}});size.observe(host);
 return {refresh:()=>void(busy||load()),stop:()=>{dead=true;ticket++;size.disconnect();root.replaceChildren();}};
}
