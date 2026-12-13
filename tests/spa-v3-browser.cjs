const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root=path.resolve(__dirname,'..');
const fixture=[
 {id:1,version:1,name:'Khách A',item:'Son Dior',price:340,commission:25000,createdAt:'2026-12-10T03:00:00Z',pay:'CK',del:'Chưa giao',note:''},
 {id:2,version:1,name:'Khách B',item:'Son YSL',price:550,commission:0,createdAt:'2026-12-10T03:00:00Z',pay:'COD',del:'Đã giao',note:''},
 {id:3,version:1,name:'Khách C',item:'Son',price:100,commission:0,createdAt:'2026-12-10T03:00:00Z',pay:'COD',del:'Đã hủy',note:''}
];
const mock='window.createOrdersCloud=()=>{let rows='+JSON.stringify(fixture)+';let user={id:"mock-test",email:"test@invalid"};window.testWrites=[];return {member:async()=>({role:"admin"}),list:async()=>rows.map(x=>({...x})),commissionHistory:async()=>[],update:async(o,v)=>{const i=rows.findIndex(x=>x.id===o.id&&x.version===v);if(i<0)throw Error("conflict");rows[i]={...rows[i],...o,version:v+1};window.testWrites.push("update");return {...rows[i]};},insert:async(o)=>{window.testWrites.push("insert");const row={...o,id:100,version:1,createdAt:"2026-12-10T03:00:00Z"};rows.push(row);return {...row};},importOrders:async()=>{window.testWrites.push("import");throw Error("unexpected import");},client:{auth:{onAuthStateChange(){},getSession:async()=>({data:{session:user?{user,access_token:"mock"}:null}}),signOut:async()=>{user=null;return{error:null};}},channel(){return{on(){return this},subscribe(){return this}}},removeChannel(){}}}};';
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
 const ctx=await browser.newContext({viewport:{width:440,height:956},screen:{width:440,height:956},deviceScaleFactor:3,isMobile:true,hasTouch:true});
 await ctx.route('**/*',async route=>{
   const u=new URL(route.request().url());
   if(u.origin!=='https://spa-test.invalid')return route.fulfill({status:200,contentType:'application/json',body:'{}'});
   const file=decodeURIComponent(u.pathname).replace(/^\//,'')||'index.html';
   if(file==='shared-cloud.js')return route.fulfill({contentType:'application/javascript',body:mock});
   if(file==='vendor/supabase.js')return route.fulfill({contentType:'application/javascript',body:''});
   const resolved=path.resolve(root,file);
   if(!resolved.startsWith(root+path.sep)||!fs.existsSync(resolved)||!fs.statSync(resolved).isFile())return route.fulfill({status:404,body:'not found'});
   const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.webp':'image/webp','.png':'image/png','.webmanifest':'application/manifest+json'};
   const body=file.endsWith('.html')?fs.readFileSync(resolved,'utf8').replace(/^---\s*\n[\s\S]*?\n---\s*\n/,'').replace(/\{\{\s*site\.github\.build_revision\s*\|\s*slice:\s*0,\s*8\s*\}\}/g,'test-v3'):fs.readFileSync(resolved);
   return route.fulfill({contentType:types[path.extname(file)]||'application/octet-stream',body});
 });
 const page=await ctx.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
 const entry=process.env.SPA_ENTRY??'spa-v3.html#index';
 await page.goto('https://spa-test.invalid/'+entry);
 await page.locator('#stats .card').first().waitFor({state:'visible'});
 const digits=s=>s.replace(/\D/g,'');
 const total=async()=>digits(await page.locator('#stats .card').nth(1).locator('b').innerText());
 assert.equal(await total(),'890000');
 if(process.env.SPA_ENTRY!==undefined){assert.equal(await page.locator('link[rel=manifest]').getAttribute('href'),'manifest.webmanifest');assert.equal(await page.locator('meta[name=app-version]').getAttribute('content'),'test-v3');assert.equal(await page.locator('.spa-beta-note').count(),0);}
 assert.equal(digits(await page.locator('#stats .card').nth(5).locator('b').innerText()),'25000');
 await page.evaluate(()=>window.__noReload='preserved');
 const tab=label=>page.locator('.app-nav a').filter({hasText:label});
 await tab('Đơn hàng').click();
 await page.locator('#resultCount').waitFor({state:'visible'});
 await page.locator('#q').fill('Khách A');
 await page.waitForFunction(()=>document.getElementById('resultCount').textContent==='1 / 3 đơn');
 await page.locator('#rows a[aria-label="Sửa đơn của Khách A"]').click();
 await page.locator('#fPrice').waitFor({state:'visible'});
 assert.equal(await page.locator('#fPrice').inputValue(),'340');
 assert.equal(await page.locator('.qo-mode').isVisible(),false);
 await page.locator('#fPrice').fill('400');await page.locator('#fCommission').fill('30.001');
 await page.locator('#saveButton').click();
 await page.waitForFunction(()=>document.body.dataset.page==='orders');
 assert.equal(await page.locator('#q').inputValue(),'Khách A');
 assert.deepEqual(await page.evaluate(()=>window.testWrites),['update']);
 await tab('Tổng quan').click();
 assert.equal(await total(),'950000');
 assert.equal(digits(await page.locator('#stats .card').nth(5).locator('b').innerText()),'30001');
 await tab('Thêm đơn').click();
 if(process.env.SPA_ENTRY!==undefined){
   await page.locator('#orderSheet[open]').waitFor({state:'visible'});
   assert.equal(await page.evaluate(()=>document.body.dataset.page),'index');
   assert.equal(await page.locator('#spa-index').isVisible(),true);
 }
 await page.locator('#quickOrderOpen').click();
 assert.equal(await page.locator('#quickOrderPanel').isVisible(),true);
 await page.locator('#quickOrderText').fill('Thu Kiều\n- Son Dior 029 unbox + túi hãng 380k\n- Son Dior 009 fullbox 550k\nYen Trang IG\n- Son Dior 009 unbox 340k + túi\nTổng 380k');
 await page.locator('#quickOrderScan').click();
 const quickCards=page.locator('.qo-card');
 assert.equal(await quickCards.count(),2);
 assert.equal(await quickCards.first().locator('[data-qo-field="amountVnd"]').inputValue(),'930');
 const moneyFields=await quickCards.first().locator('[data-qo-field="amountVnd"], [data-qo-field="commissionVnd"]').evaluateAll(fields=>fields.map(field=>({
   top: field.getBoundingClientRect().top,
   label: field.labels[0].textContent
 })));
 assert.deepEqual(moneyFields.map(field=>field.label),['Thành tiền','Hoa hồng']);
 assert.equal(moneyFields[0].top,moneyFields[1].top);
 assert.match(await quickCards.first().locator('.qo-calculation').innerText(),/380\.000.*550\.000.*930\.000/);
 assert.equal(await quickCards.first().locator('[data-qo-field="note"]').inputValue(),'');
 assert.equal(await quickCards.last().locator('.qo-source pre').isVisible(),true);
 assert.equal(await quickCards.last().locator('[data-qo-select]').isChecked(),false);
 await quickCards.first().locator('[data-qo-field="commissionVnd"]').fill('15');
 assert.match(await page.locator('#quickOrderSelected').innerText(),/1\/2/);
 assert.equal(digits(await page.locator('#quickOrderCommission').innerText()),'15000');
 assert.equal(await page.locator('.qo-savebar').evaluate(bar=>bar.scrollWidth<=bar.clientWidth),true);
 await page.locator('#quickOrderSelectReview').click();
 assert.equal(digits(await page.locator('#quickOrderTotal').innerText()),'1310000');
 await page.locator('#quickOrderNew').click();
 assert.deepEqual(await page.evaluate(()=>window.testWrites),['update']);
 await page.locator('#quickOrderManual').click();
 assert.equal(await page.locator('#orderForm').isVisible(),true);
 if(process.env.SPA_ENTRY!==undefined){
   await page.locator('#fName').fill('Khách thử');
   await page.locator('#fItem').fill('Son thử');await page.locator('#fPrice').fill('1');
   await page.locator('#saveButton').click();
   await page.locator('#orderSheet[open]').waitFor({state:'hidden'});
   assert.equal(await total(),'951000');assert.deepEqual(await page.evaluate(()=>window.testWrites),['update','insert']);
   await page.locator('#spa-index .quick-action[href="order.html"]').click();
   await page.locator('#orderSheet[open]').waitFor({state:'visible'});
   await page.locator('#closeOrderSheet').click();
   await page.locator('#orderSheet[open]').waitFor({state:'hidden'});
   await tab('Đơn hàng').click();await tab('Thêm đơn').click();
   assert.equal(await page.locator('#spa-order #orderForm').isVisible(),true);
 }
 await tab('Tài khoản').click();
 assert.equal(await page.locator('#accountDetails').isVisible(),true);
 assert.equal(await page.evaluate(()=>window.__noReload),'preserved');
 const sizes=await page.evaluate(()=>({width:innerWidth,scrollWidth:document.documentElement.scrollWidth,height:innerHeight}));
 console.log('Viewport:',JSON.stringify(sizes));assert(sizes.scrollWidth<=sizes.width+1,'horizontal overflow on account');
 await page.locator('#logoutButton').click();
 await page.locator('#loginForm').waitFor({state:'visible'});
 assert.equal(await page.locator('#stats .card').count(),0);
 assert.deepEqual(errors,[],'uncaught browser errors');
 console.log('PASS: Chrome iPhone-size 440x956, dashboard totals, edit, filter, four tabs, quick import toggle, logout and no document reload. All requests mocked.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
