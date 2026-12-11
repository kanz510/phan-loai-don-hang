import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const read=p=>fs.readFileSync(new URL('../'+p,import.meta.url),'utf8');
const html=read('spa-v3.html'),nodes={};
class El {
 constructor(tag='div'){this.tagName=tag;this.children=[];this.dataset={};this.value='';this.hidden=false;this.disabled=false;this.listeners={};this.classList={add(){},toggle(){}};this.textContent='';}
 setAttribute(k,v){this[k]=v;} removeAttribute(k){delete this[k];}
 append(...n){this.children.push(...n);} prepend(...n){this.children.unshift(...n);}
 replaceChildren(...n){this.children=n;} addEventListener(k,f){this.listeners[k]=f;}
 querySelectorAll(){return [];}
 querySelector(sel){if(sel==='.filter-count')return new El();if(sel==='span:not(.stat-icon)')return this.children.find(n=>n.tagName==='span'&&n.className!=='stat-icon');return this.children.find(n=>n.tagName===sel)||null;}
 reset(){for(const id of ['fName','fItem','fPrice','fNote'])nodes[id].value='';nodes.fCommission.value='0';nodes.fPayIn.value='Chưa rõ';nodes.fDelIn.value='Chưa rõ';}
 setCustomValidity(){} reportValidity(){return true;} focus(){} scrollIntoView(){}
}
for(const [,id] of html.matchAll(/\bid="([^"]+)"/g)){assert(!nodes[id],'duplicate ID '+id);nodes[id]=new El();}
for(const [id,value] of Object.entries({fDateMode:'all',fDel:'all',fSort:'newest',fPayIn:'Chưa rõ',fDelIn:'Chưa rõ',fCommission:'0'}))nodes[id].value=value;
const body=new El();body.dataset.page='index';const mode=new El();nodes.quickOrderPanel=new El();
const document={body,hidden:false,getElementById:id=>nodes[id]||null,createElement:t=>new El(t),createElementNS:(_,t)=>new El(t),createDocumentFragment:()=>new El(),querySelectorAll:()=>[],querySelector:s=>s==='.qo-mode'?mode:null,addEventListener(){}};
const location={href:'https://test.invalid/shop/spa-v3.html',hash:'#index',origin:'https://test.invalid',pathname:'/shop/spa-v3.html',search:''};
const history={replaceState(a,b,c){location.hash=c;},pushState(a,b,c){location.hash=c;}};
const fixture=[{id:1,version:1,name:'Khách A',item:'Son Dior',price:340,commission:25000,createdAt:'2026-12-10T03:00:00Z',pay:'CK',del:'Chưa giao',note:''},{id:2,version:1,name:'Khách B',item:'Son YSL',price:550,commission:0,createdAt:'2026-12-10T03:00:00Z',pay:'COD',del:'Đã giao',note:''},{id:3,version:1,name:'Khách C',item:'Son',price:100,commission:0,createdAt:'2026-12-10T03:00:00Z',pay:'COD',del:'Đã hủy',note:''}];
let db=fixture.map(x=>({...x})),updates=0,inserts=0,reads=0,allow=true,pending=false,confirmed=true;
const cloud={member:async()=>{if(!allow)throw Error('denied');return{role:'admin'};},list:async()=>{reads++;return db.map(x=>({...x}));},commissionHistory:async()=>[],update:async(o,v)=>{const i=db.findIndex(x=>x.id===o.id);if(i<0||db[i].version!==v)throw Error('conflict');updates++;db[i]={...db[i],...o,version:v+1};return {...db[i]};},insert:async(o)=>{inserts++;const row={...o,id:100,version:1,createdAt:'2026-12-10T03:00:00Z'};db.push(row);return row;},client:{auth:{onAuthStateChange(){},getSession:async()=>({data:{session:{user:{id:'u',email:'test@invalid'}}}})},channel(){return{on(){return this;},subscribe(){return this;}};},removeChannel(){}}};
const window={createOrdersCloud:()=>cloud,scrollY:0,scrollTo(){},addEventListener(){},quickOrderState:{isBusy:()=>pending,isWorking:()=>false,hasPendingSave:()=>pending,hasPending:()=>pending,reset(){pending=false;},resetForSession(){pending=false;},syncSession(){}}};
function storage(){const m=new Map();return {getItem:k=>m.get(k)||null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k)};}
const sessionStorage=storage(),localStorage=storage();
const ctx={document,window,location,history,sessionStorage,localStorage,requestAnimationFrame:f=>f(),setTimeout:()=>1,clearTimeout(){},setInterval:()=>1,clearInterval(){},queueMicrotask,confirm:()=>confirmed,crypto:{randomUUID:()=> 'new'},URL,URLSearchParams,Intl,Date,console};
vm.createContext(ctx);
const allowed=new Set(['app-stats.js','app-orders.js']);
for(const [,path,inline] of html.matchAll(/<script(?: src="([^"]+)")?>([\s\S]*?)<\/script>/g)){if(path&&!allowed.has(path))continue;vm.runInContext(path?read(path):inline,ctx,{filename:path||'spa-v3.html'});}
const run=s=>vm.runInContext(s,ctx);
const money=id=>String(nodes.stats.children[id].children[2].textContent).replace(/\D/g,'');
await run("applySession({user:{id:'u',email:'test@invalid'}})");
await run('refreshPromise');
assert(run('authorized&&dataLoaded&&orders.length===3'));assert.equal(money(1),'890000');assert.equal(money(5),'25000');
console.log('PASS: authenticated load; total excludes cancelled orders; commission exact VND');
run("navigate('orders',new URLSearchParams('q=Khách A'))");assert.equal(nodes.resultCount.textContent,'1 / 3 đơn');
run("navigate('order',new URLSearchParams('id=1&returnTo=orders.html%3Fq%3DKh%C3%A1ch%2BA'))");assert(run('editId===1&&editVersion===1'));assert.equal(nodes.fName.value,'Khách A');assert(mode.hidden);
nodes.fPrice.value='400';nodes.fCommission.value='30.001';await run('saveOrder({preventDefault(){}})');
assert(run("page==='orders'&&orders.find(o=>o.id===1).price===400&&orders.find(o=>o.id===1).commission===30001"));assert.equal(updates,1);assert.equal(inserts,0);assert.equal(nodes.q.value,'Khách A');
await run('refreshPromise');
console.log('PASS: edit existing order/version without reload, no duplicate insert, retains filter');
run("navigate('order',new URLSearchParams('id=999'))");assert(nodes.saveButton.disabled);assert(!run('editorReady'));await run('saveOrder({preventDefault(){}})');assert.equal(inserts,0);
run("navigate('order',new URLSearchParams())");assert(!mode.hidden);assert(run('editId===null'));
nodes.fName.value='Thử';nodes.fItem.value='Son';nodes.fPrice.value='1';nodes.fCommission.value='0';await run('saveOrder({preventDefault(){}})');await run('refreshPromise');
assert.equal(inserts,1);assert(run("page==='orders'&&orders.some(o=>o.id===100)"));
run("navigate('index')");assert.equal(money(1),'951000');assert.equal(money(5),'30001');
console.log('PASS: missing edit ID cannot insert; new order; totals refreshed');
await run('applySession(null)');assert(run('!authorized&&!dataLoaded&&orders.length===0'));assert.equal(nodes.stats.children.length,0);assert.equal(nodes.rows.children.length,0);
console.log('PASS: logout removes in-memory orders and rendered totals');
const manifest=JSON.parse(read('manifest-spa-v3.webmanifest'));assert.equal(manifest.start_url,'./spa-v3.html#index');assert.equal(manifest.display,'standalone');
console.log('PASS: standalone V3 launch manifest');
