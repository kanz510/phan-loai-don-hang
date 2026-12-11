import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const root=new URL('../',import.meta.url);
const read=p=>fs.readFileSync(new URL(p,root),'utf8');
const scripts=['app-utils.js','app-auth.js','app-stats.js','app-orders.js','app-form.js','app.js'];
for(const p of scripts)new vm.Script(read(p),{filename:p});
const manifest=JSON.parse(read('manifest.webmanifest'));
assert.equal(manifest.display,'standalone');
for(const page of ['index.html','orders.html','order.html','account.html']){
 const html=read(page);
 assert(html.includes('rel="manifest" href="manifest.webmanifest"'));
 assert(html.includes('name="apple-mobile-web-app-capable" content="yes"'));
 const base=new URL('https://example.test/phan-loai-don-hang/manifest.webmanifest');
 const scope=new URL(manifest.scope,base);
 assert(new URL(page,base).href.startsWith(scope.href));
 assert(new URL(manifest.start_url,base).href.startsWith(scope.href));
}
const token='{{ site.github.build_revision | slice: 0, 8 }}';
const overview=read('legacy-index.html'),accountPage=read('account.html');
assert(!overview.includes('id="logoutButton"'));
assert(!overview.includes('id="refreshButton"'));
assert(!overview.includes('id="syncStatus"'));
for(const id of ['logoutButton','refreshButton','syncStatus'])assert(accountPage.indexOf('id="'+id+'"')>accountPage.indexOf('id="accountDetails"'));
assert(overview.includes('id="orderSheet"'));

for(const p of ['legacy-index.html','orders.html','order.html','account.html']){
 const html=read(p);
 assert(html.startsWith('---\nlayout: null\n---\n'));
 assert(html.includes('name="app-version" content="'+token+'"'));
 const assets=[...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css)\?[^"]+)"/g)];
 assert(assets.length>=9);
 for(const [,url] of assets)assert(url.endsWith('?v='+token),p+': '+url);
 assert(html.indexOf('app-utils.js')<html.indexOf('app.js?'));
}
class Element{
 constructor(tag='div'){this.tagName=tag;this.children=[];this.dataset={};this.value='';this.hidden=false;this.disabled=false;this.listeners={};this.classList={add(){}};}
 setAttribute(k,v){this[k]=v;} append(...nodes){this.children.push(...nodes);} prepend(...nodes){this.children.unshift(...nodes);}
 replaceChildren(...nodes){this.children=nodes;} addEventListener(k,f){this.listeners[k]=f;}
 querySelectorAll(){return [];} querySelector(){return new Element();}
 scrollIntoView(){} focus(){} click(){this.clicked=true;} remove(){} setCustomValidity(){} reportValidity(){return true;}
}
const fixture=Array.from({length:39},(_,i)=>({id:String(i+1),version:1,name:i===0?'Ngọc Quỳnh':'Khách '+i,item:'Son Dior',price:i===0?590:340,commission:i,del:i<6?'Chưa giao':'Đã giao',pay:'Chưa rõ',note:'',createdAt:'2026-10-'+String(i%2+29)+'T08:00:00Z'}));
async function boot(page,search=''){
 const html=read(page==='index'?'legacy-index.html':page+'.html'),nodes={};for(const [,id] of html.matchAll(/id="([^"]+)"/g))nodes[id]=new Element();
 for(const [id,value] of Object.entries({fDateMode:'all',fDel:'all',fSort:'newest',fPayIn:'Chưa rõ',fDelIn:'Chưa rõ',fCommission:'0'}))if(nodes[id])nodes[id].value=value;
 const body=new Element();body.dataset.page=page;let exported;
 const cloud={client:{auth:{onAuthStateChange(){},getSession:async()=>({data:{session:{user:{id:'u',email:'test@example.test'}}}})},channel(){return{on(){return this},subscribe(){return this}}}},member:async()=>({role:'admin'}),list:async()=>fixture.map(order=>({...order}))};
 const document={body,getElementById:id=>nodes[id]||null,createElement:t=>new Element(t),createElementNS:(_,t)=>new Element(t),createDocumentFragment:()=>new Element(),querySelectorAll:()=>[],querySelector:()=>new Element(),addEventListener(){}};
 const NativeURL=URL;class TestURL extends NativeURL{static createObjectURL(b){exported=b;return 'blob:test';}static revokeObjectURL(){}}
 const ctx={window:{createOrdersCloud:()=>cloud,addEventListener(){}},document,location:{href:'https://example.test/shop/'+page+'.html'+search,search,pathname:'/shop/'+page+'.html',assign(){},replace(){}},history:{replaceState(_state,_title,url){ctx.lastListUrl=url;}},URL:TestURL,URLSearchParams,Intl,Date,Blob,setTimeout:()=>1,clearTimeout(){},setInterval:()=>1,clearInterval(){},console,crypto:{randomUUID:()=> 'test'},confirm:()=>false};
 vm.createContext(ctx);for(const p of scripts)vm.runInContext(read(p),ctx,{filename:p});
 for(let i=0;i<12;i++)await Promise.resolve();
 return{ctx,nodes,getExport:()=>exported};
}
for(const page of ['index','orders','order','account']){
 const {ctx,nodes,getExport}=await boot(page);
 assert.equal(vm.runInContext('orders.length',ctx),39);
 if(page==='index'){assert.equal(nodes.stats.children.length,6);assert.equal(nodes.stats.children[0].children[2].textContent,39);}
 if(page==='orders'){
 assert.equal(nodes.resultCount.textContent,'39 / 39 đơn');assert.equal(nodes.rows.children[0].children.length,10);
 nodes.q.value='ngoc quynh';vm.runInContext('filterChanged()',ctx);assert.equal(nodes.resultCount.textContent,'1 / 39 đơn');
 nodes.q.value='';nodes.fDel.value='Chưa giao';vm.runInContext('filterChanged()',ctx);assert.equal(nodes.resultCount.textContent,'6 / 39 đơn');
 nodes.fDel.value='all';nodes.fSort.value='amount-desc';vm.runInContext('filterChanged()',ctx);assert.equal(vm.runInContext('filteredOrders()[0].price',ctx),590);
 vm.runInContext('currentPage=4;render()',ctx);assert.equal(nodes.rows.children[0].children.length,9);
 vm.runInContext('exportCSV()',ctx);assert.equal((await getExport().text()).split('\r\n').length,40);
 assert.equal(vm.runInContext('orders.length',ctx),39);
 }
 if(page==='order'){assert.equal(nodes.saveButton.disabled,false);assert.equal(vm.runInContext('editorReady',ctx),true);}
 if(page==='account'){assert.equal(nodes.accountGreeting.textContent,'Chào Admin');assert.equal(nodes.accountDetails.hidden,false);assert(nodes.syncStatus.textContent.startsWith('Đã đồng bộ'));assert(nodes.refreshButton.listeners.click);assert(nodes.logoutButton.listeners.click);assert.equal(nodes.logoutButton.hidden,false);}
}
console.log('PASS: syntax, unified build version, four-page auth/render, 39 fixture orders, search, filter, sorting, pagination, 39-row CSV, add form.');


fixture.push(...Array.from({length:8},(_,i)=>({...fixture[1],id:'extra-'+i,commission:1000,del:'Đã giao'})));
const extra=await boot('index');
assert.equal(vm.runInContext('orders.length',extra.ctx),47);
assert.equal(extra.nodes.stats.children[0].children[2].textContent,47);
assert.equal(extra.nodes.stats.children[1].children[2].textContent,new Intl.NumberFormat('vi-VN',{style:'currency',currency:'VND',maximumFractionDigits:0}).format(16230000));
assert.equal(extra.nodes.stats.children[5].children[2].textContent,new Intl.NumberFormat('vi-VN',{style:'currency',currency:'VND',maximumFractionDigits:0}).format(8741));
console.log('PASS: 47 fixture orders retain order-value and commission totals.');


assert.equal(extra.nodes.commissionReminder.hidden,false);
assert.equal(extra.nodes.commissionReminderCount.textContent,'1 đơn');
vm.runInContext("orders.forEach((order,index)=>order.commission=index<2?0:500);orders[1].del='Đã hủy';renderStats([],0)",extra.ctx);
assert.equal(extra.nodes.commissionReminderCount.textContent,'2 đơn');
vm.runInContext('orders.forEach(order=>order.commission=500);render()',extra.ctx);
assert.equal(extra.nodes.commissionReminderCount.textContent,'0 đơn');
vm.runInContext('dataLoaded=false;render()',extra.ctx);assert.equal(extra.nodes.commissionReminder.hidden,true);
vm.runInContext('dataLoaded=true;authorized=false;render()',extra.ctx);assert.equal(extra.nodes.commissionReminder.hidden,true);
console.log('PASS: reminder counts zero commission from the full authorized list, updates after changes, handles zero and stays hidden before authorized data loads.');



// Commission filter combines with the existing read-only filters and URL state.
fixture.forEach(o=>o.commission=500);
fixture[0].commission=fixture[1].commission=fixture[2].commission=0;
fixture[2].del='Đã hủy';
const filtered=await boot('orders','?commission=unreceived');
assert.equal(filtered.nodes.resultCount.textContent,'3 / 47 đơn');
assert.equal(filtered.nodes.unreceivedCommissionFilter['aria-pressed'],'true');
assert(filtered.ctx.lastListUrl.includes('commission=unreceived'));
filtered.nodes.fDel.value='Chưa giao';vm.runInContext('filterChanged()',filtered.ctx);
assert.equal(filtered.nodes.resultCount.textContent,'2 / 47 đơn');
filtered.nodes.q.value='ngoc quynh';vm.runInContext('filterChanged()',filtered.ctx);
assert.equal(filtered.nodes.resultCount.textContent,'1 / 47 đơn');
assert(filtered.ctx.lastListUrl.includes('commission=unreceived'));
filtered.nodes.q.value='';filtered.nodes.fDel.value='all';filtered.nodes.fDateMode.value='range';filtered.nodes.fFrom.value='2026-10-30';filtered.nodes.fTo.value='2026-10-30';
vm.runInContext('filterChanged()',filtered.ctx);assert.equal(filtered.nodes.resultCount.textContent,'1 / 47 đơn');
filtered.nodes.clearFilters.listeners.click();assert.equal(filtered.nodes.resultCount.textContent,'47 / 47 đơn');
assert.equal(filtered.nodes.unreceivedCommissionFilter['aria-pressed'],'false');assert(!filtered.ctx.lastListUrl.includes('commission='));
filtered.nodes.unreceivedCommissionFilter.listeners.click();assert.equal(filtered.nodes.resultCount.textContent,'3 / 47 đơn');
filtered.nodes.unreceivedCommissionFilter.listeners.click();assert.equal(filtered.nodes.resultCount.textContent,'47 / 47 đơn');
vm.runInContext('exportCSV()',filtered.ctx);assert.equal((await filtered.getExport().text()).split('\r\n').length,48);
assert.equal(vm.runInContext('orders.length',filtered.ctx),47);
const listHtml=read('orders.html'),css=read('styles.css');
assert.equal((listHtml.match(/id="clearFilters"/g)||[]).length,1);
assert(listHtml.indexOf('id="clearFilters"')>listHtml.indexOf('id="moreFilters"'));
assert(listHtml.indexOf('id="clearFilters"')<listHtml.indexOf('</details>',listHtml.indexOf('id="moreFilters"')));
assert(css.includes('body[data-page=orders] .status-filters{flex-wrap:wrap;overflow:visible;'));
assert(!css.includes('body[data-page=orders] .status-filters{flex-wrap:nowrap'));
console.log('PASS: zero-commission toggle, URL restore, status/search/date combinations, reset, CSV, no order changes, reset nested in filters and wrapped quick buttons.');
