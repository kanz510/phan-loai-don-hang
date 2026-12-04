/* Import backend tests use mocked providers/Auth; never call a live account or write orders. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHandler,validateImportSegments,validateImportOutput} from '../supabase/functions/order-chat/core.mjs';
import parser from '../quick-order-parser.js';
import flow from '../quick-order-flow.js';
let checks=0;
const test=async(name,run)=>{await run();checks++;console.log('✓ '+name);};
const source='Trúc ( Thread naautuu_nt ) → - Son Dior 029 unbox 340k ( SHIP COD - ĐÃ ĐẶT HÀNG )';
const segment={id:'draft-1',sourceText:source};
const raw=(overrides={})=>({sourceText:source,name:'Trúc ( Thread naautuu_nt )',item:'- Son Dior 029 unbox',amountVnd:340000,moneyEvidence:'340k',pay:'COD',del:'Chưa giao',note:'',...overrides});
const output=(drafts=[raw()],id='draft-1')=>({segments:[{id,drafts}]});
const validate=(drafts,segments=[segment])=>validateImportOutput(output(drafts),segments).segments[0];
await test('source-grounded fields, parenthetical notes, exact total and mandatory review',()=>{
 const result=validate([raw()]),draft=result.drafts[0];
 assert.equal(draft.name,'Trúc');assert.equal(draft.item,'Son Dior 029 unbox');assert.equal(draft.amountVnd,340000);
 assert.equal(draft.pay,'COD');assert.equal(draft.del,'Chưa giao');assert.equal(draft.note,'Thread naautuu_nt\nSHIP COD - ĐÃ ĐẶT HÀNG');
 assert.equal(draft.sourceText,source);assert.equal(result.remainingText,'');assert.equal(draft.priceBasis,'total');assert.equal(draft.issues[0].code,'ai_review');
 assert.equal(Object.hasOwn(draft,'quantity'),false);assert.equal(Object.hasOwn(draft,'commission'),false);
});
await test('money evidence never turns missing prices, product numbers, unit prices or note money into totals',()=>{
 const cases=[
  ['Lan → 2 Son Dior 029 30ml','2 Son Dior 029 30ml',340000,'340k'],
  ['Lan → 2 Son Dior 029 30ml','2 Son Dior 029 30ml',29000,'029'],
  ['Lan → Son (phí ship 30k)','Son',30000,'30k'],
  ['Lan → 2 Son 340k/cây','2 Son',680000,'340k'],
  ['Lan → 2 Son 340k/cây','2 Son',340000,'340k'],
  ['Lan → Son 340k + ship 30k','Son',370000,'340k'],
  ['Lan → Son 340k','Son',350000,'340k'],
  ['Lan → Son 340000','Son',340000,'340000'],
  ['Lan → Son 0.0001k','Son',1,'0.0001k'],
  ['Lan → Son -340k','Son',-340000,'-340k'],
  ['Lan → Son 9000000000001đ','Son',9000000000001,'9000000000001đ']
 ];
 for(const [sourceText,item,amountVnd,moneyEvidence] of cases){
  const result=validate([raw({sourceText,name:'Lan',item,amountVnd,moneyEvidence,note:'',pay:'Chưa rõ',del:'Chưa rõ'})],[{id:'draft-1',sourceText}]).drafts[0];
  assert.equal(result.amountVnd,null,sourceText);assert.ok(result.issues.some(issue=>issue.code==='missing_price'));
 }
});
await test('integer VND conversion follows explicit evidence without floating point loss',()=>{
 for(const [moneyEvidence,amountVnd] of [['0.125k',125],['1.001k',1001],['1tr2',1200000],['340.000đ',340000],['340 000 VND',340000],['0đ',0],['1,5 triệu',1500000]]){
  const sourceText='Lan → Son '+moneyEvidence;
  assert.equal(validate([raw({sourceText,name:'Lan',item:'Son',amountVnd,moneyEvidence})],[{id:'draft-1',sourceText}]).drafts[0].amountVnd,amountVnd,moneyEvidence);
 }
});
await test('AI cannot invent source, customer, product, notes, status, segment IDs or extra fields',()=>{
 for(const change of [{sourceText:'invented source'},{name:'Minh'},{item:'Kem dưỡng khác'},{note:'Đã chuyển khoản đầy đủ'},{quantity:2},{amountVnd:1.2},{pay:'đã trả'}])assert.throws(()=>validate([raw(change)]));
 const unknown=validate([raw({pay:'CK',del:'Đã giao'})]).drafts[0];assert.equal(unknown.pay,'Chưa rõ');assert.equal(unknown.del,'Chưa rõ');
 assert.throws(()=>validateImportOutput(output([raw()],'unknown'),[segment]));
 assert.throws(()=>validateImportOutput({segments:[{id:'draft-1',drafts:[]},{id:'draft-1',drafts:[]}]},[segment,{id:'draft-2',sourceText:source}]));
 assert.throws(()=>validateImportOutput({segments:[]},[segment]));
 assert.throws(()=>validate([raw(),raw()]));
});
await test('unsupported and partially covered source is retained verbatim',()=>{
 const empty=validate([]);assert.equal(empty.drafts.length,0);assert.equal(empty.remainingText,source);
 const sourceText=source+'\nCòn một đoạn chưa hiểu';const result=validate([raw()],[{id:'draft-1',sourceText}]);
 assert.equal(result.drafts.length,1);assert.equal(result.remainingText,'\nCòn một đoạn chưa hiểu');
 const repeated=validate([raw(),raw()],[{id:'draft-1',sourceText:source+'\n'+source}]);assert.equal(repeated.drafts.length,2);assert.equal(repeated.remainingText,'');
});
await test('input and result bounds reject oversized or conflicting work without truncating',()=>{
 assert.deepEqual(validateImportSegments({action:'parse_orders',segments:[segment]}),[segment]);
 for(const segments of [[],Array.from({length:21},(_,i)=>({...segment,id:'d'+i})),[segment,segment],[{...segment,id:'bad id'}],[{...segment,sourceText:'x'.repeat(20001)}],[{...segment,extra:true}]])assert.throws(()=>validateImportSegments({action:'parse_orders',segments}));
 const sourceText=Array.from({length:101},()=>source).join('\n');
 assert.throws(()=>validate(Array.from({length:101},()=>raw()),[{id:'draft-1',sourceText}]));
});
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
const rawV2=(overrides={})=>({sourceText:source,name:'Trúc',items:[{parts:['Son Dior 029 unbox'],quantityText:'',unitPriceText:'',lineTotalText:'340k'}],totalText:'',depositText:'',shippingText:'',discountText:'',balanceText:'',pay:'COD',del:'Chưa giao',note:'',...overrides});
const apiOutput=(drafts=[rawV2()],id='draft-1')=>({schemaVersion:2,segments:[{id,drafts}]});
function harness(settings={}){
 const calls=[],logs=[],providerBodies=[];let modelCount=0;
 const values={SUPABASE_URL:'https://db.test',SUPABASE_ANON_KEY:'public-test',XKIRO_API_KEY:'private-xkiro-test',GROQ_API_KEY:'private-groq-test',...settings.env};
 const fetchImpl=async(url,options={})=>{
  calls.push({url,options});
  if(url.endsWith('/auth/v1/user'))return json(settings.auth===false?{}:{id:'member'},settings.auth===false?401:200);
  if(url.includes('/order_members?'))return json(settings.member===false?[]:[{user_id:'member'}]);
  if(url.endsWith('/rpc/consume_order_chat_quota'))return json(settings.quota!==false,settings.quotaMissing?404:200);
  if(url.includes('/rest/v1/orders?'))return json([]);
  if(url.includes('/chat/completions')){
   modelCount++;const body=JSON.parse(options.body);providerBodies.push(body);
   assert.equal(body.tools,undefined);assert.equal(body.tool_choice,undefined);assert.equal(body.messages.length,2);
   if(settings.provider)return settings.provider({url,options,body,attempt:modelCount});
   return json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(apiOutput())}}]});
  }
  throw Error('Unexpected network request');
 };
 return {calls,logs,providerBodies,handler:createHandler({env:name=>values[name],fetchImpl,sleep:async()=>{},log:event=>logs.push(event),now:()=>new Date('2026-12-03T01:00:00Z')})};
}
const req=(body={action:'parse_orders',segments:[segment]},headers={})=>new Request('https://db.test/functions/v1/order-chat',{method:'POST',headers:{Origin:'https://kanz510.github.io',Authorization:'Bearer user-test','Content-Type':'application/json',...headers},body:JSON.stringify(body)});
await test('authorized import reuses server keys, charges one quota and never reads/writes orders',async()=>{
 const h=harness(),res=await h.handler(req());assert.equal(res.status,200);const body=await res.json();assert.equal(body.segments[0].drafts[0].amountVnd,340000);
 assert.equal(h.calls.filter(call=>call.url.includes('/consume_order_chat_quota')).length,1);assert.equal(h.calls.filter(call=>call.url.includes('/chat/completions')).length,1);
 assert.equal(h.calls.filter(call=>call.url.includes('/orders')).length,0);assert.ok(h.calls.find(call=>call.url.includes('/chat/completions')).options.headers.Authorization.includes('private-groq-test'));
 assert.equal(h.providerBodies[0].model,'openai/gpt-oss-120b');assert.equal(h.providerBodies[0].response_format.type,'json_schema');assert.equal(h.providerBodies[0].response_format.json_schema.strict,true);
 assert.deepEqual(JSON.parse(h.providerBodies[0].messages[1].content),{segments:[segment]});
 assert.ok(!JSON.stringify(body).includes('private'));assert.ok(!JSON.stringify(h.logs).includes(source));assert.ok(!JSON.stringify(h.logs).includes('private'));
 assert.ok(h.calls.filter(call=>call.url.includes('db.test')).every(call=>call.options.headers.Authorization==='Bearer user-test'));
});
await test('automatic candidate through server and frontend keeps gross total and separate deposit',async()=>{
 const sourceText='Lan lấy Dior 029 2 cây giá 340k/cây, thêm túi 50k, cọc 200k, mai ship COD.';
 const drafts=parser.parse(sourceText).drafts,requested=flow.aiCandidates(drafts).segments;
 assert.equal(requested.length,1);
 const extracted=rawV2({sourceText,name:'Lan',items:[{parts:['Dior 029'],quantityText:'2 cây',unitPriceText:'340k/cây',lineTotalText:''},{parts:['túi'],quantityText:'',unitPriceText:'',lineTotalText:'50k'}],depositText:'cọc 200k',pay:'COD',del:'Chưa rõ',note:'mai ship COD'});
 const h=harness({provider:()=>json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(apiOutput([extracted],requested[0].id))}}]})});
 const response=await h.handler(req({action:'parse_orders',segments:requested}));assert.equal(response.status,200);
 const merged=flow.mergeAI(drafts,requested,await response.json());assert.equal(merged.replaced,1);
 const result=merged.drafts[0];assert.equal(result.amountVnd,730000);assert.equal(result.pay,'COD');assert.match(result.note,/Đã cọc: 200\.000đ/);assert.match(result.note,/Còn phải thu: 530\.000đ/);
 assert.ok(result.issues.some(issue=>issue.code==='calculated_total'));assert.deepEqual(parser.validateDraft({...result,reviewed:true}),[]);
 const rows=flow.snapshotRows([{...result,importId:crypto.randomUUID(),commissionVnd:0}]);assert.equal(rows[0].price,730);assert.equal(rows[0].note,result.note);
});
await test('auth, origin, membership, missing keys and quota fail closed before any model call',async()=>{
 for(const [settings,headers,expected] of [[{}, {Authorization:''},401],[{}, {Origin:'https://evil.test'},403],[{auth:false},{},401],[{member:false},{},403],[{quota:false},{},429],[{quotaMissing:true},{},503],[{env:{XKIRO_API_KEY:null,GROQ_API_KEY:null}},{},503]]){
  const h=harness(settings),response=await h.handler(req(undefined,headers));assert.equal(response.status,expected);assert.equal(h.providerBodies.length,0);
 }
 const h=harness();assert.equal((await h.handler(req({action:'parse_orders',segments:[segment,segment]}))).status,400);assert.equal(h.calls.filter(call=>call.url.includes('/consume_order_chat_quota')).length,0);
 assert.equal((await h.handler(req(null))).status,400);assert.equal((await h.handler(req({action:'delete_orders',segments:[segment]}))).status,400);
});
await test('provider failover preserves one quota and validates every result; no unconfigured Render route',async()=>{
 const h=harness({provider:({attempt,body})=>attempt<3?json({choices:[{finish_reason:'stop',message:{content:'{"segments":[]}'}}]}):json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(apiOutput())}}]})});
 assert.equal((await h.handler(req())).status,200);assert.equal(h.providerBodies.length,3);assert.equal(h.providerBodies.at(-1).response_format.type,'json_schema');assert.equal(h.calls.filter(call=>call.url.includes('/consume_order_chat_quota')).length,1);
 assert.deepEqual(h.providerBodies.map(body=>body.model),['openai/gpt-oss-120b','qwen/qwen3.8-max:free','openai/gpt-oss-20b']);
 assert.equal(h.providerBodies[1].max_tokens,8192);assert.equal(h.providerBodies[1].reasoning_effort,'off');
 assert.ok(h.calls.every(call=>!call.url.includes('onrender.com')));
 const fail=harness({provider:()=>json({error:{message:'PRIVATE_PROVIDER_BODY'}},503)}),response=await fail.handler(req());assert.equal(response.status,502);assert.ok(!JSON.stringify(await response.json()).includes('PRIVATE'));assert.ok(!JSON.stringify(fail.logs).includes('PRIVATE'));
});
await test('valid JSON with no drafts or unverifiable money triggers semantic fallback',async()=>{
 const h=harness({provider:({attempt})=>json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(attempt===1?apiOutput([]):attempt===2?apiOutput([rawV2({items:[{parts:['Son Dior 029 unbox'],quantityText:'',unitPriceText:'',lineTotalText:''}]})]):apiOutput())}}]})});
 const res=await h.handler(req());assert.equal(res.status,200);assert.equal(h.providerBodies.length,3);
 assert.equal((await res.json()).segments[0].drafts[0].amountVnd,340000);
 assert.equal(h.logs.filter(event=>event.event==='order_import_incomplete').length,2);
 assert.equal(h.logs.filter(event=>event.event==='order_import_success').length,1);
});
await test('fallback sends only unresolved segments and cannot overwrite completed siblings',async()=>{
 const otherSource='Lan → Son 500k',other={id:'draft-2',sourceText:otherSource};
 const otherDraft=rawV2({sourceText:otherSource,name:'Lan',items:[{parts:['Son'],quantityText:'',unitPriceText:'',lineTotalText:'500k'}],pay:'Chưa rõ',del:'Chưa rõ'});
 const h=harness({provider:({attempt,body})=>{
  const inputs=JSON.parse(body.messages[1].content).segments;
  if(attempt===1){assert.deepEqual(inputs,[segment,other]);return json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({schemaVersion:2,segments:[{id:segment.id,drafts:[rawV2()]},{id:other.id,drafts:[]}]})}}]});}
  assert.deepEqual(inputs,[other]);return json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({schemaVersion:2,segments:[{id:other.id,drafts:[otherDraft]}]})}}]});
 }});
 const response=await h.handler(req({action:'parse_orders',segments:[segment,other]}));assert.equal(response.status,200);
 const result=await response.json();assert.equal(result.segments[0].drafts[0].name,'Trúc');assert.equal(result.segments[1].drafts[0].amountVnd,500000);assert.equal(h.providerBodies.length,2);
 assert.equal(h.calls.filter(call=>call.url.includes('/consume_order_chat_quota')).length,1);
});
await test('later failed providers preserve earlier grounded drafts and missing text',async()=>{
 const partialSource=source+'\nCòn một đơn chưa rõ giá';
 const h=harness({provider:({attempt})=>attempt===1?json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(apiOutput())}}]}):json({error:'private'},503)});
 const response=await h.handler(req({action:'parse_orders',segments:[{...segment,sourceText:partialSource}]}));assert.equal(response.status,200);
 const result=await response.json();assert.equal(result.segments[0].drafts[0].amountVnd,340000);assert.match(result.segments[0].remainingText,/Còn một đơn/);
 assert.equal(h.providerBodies.length,3);assert.equal(h.logs.some(event=>event.event==='order_import_success'),false);
});
await test('known missing prices stay null when every model leaves them unresolved',async()=>{
 const sourceText='Lan → Son Dior 029 (mai giao)',missing=rawV2({sourceText,name:'Lan',items:[{parts:['Son Dior 029'],quantityText:'',unitPriceText:'',lineTotalText:''}],pay:'Chưa rõ',del:'Chưa rõ'});
 const h=harness({provider:()=>json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(apiOutput([missing]))}}]})});
 const response=await h.handler(req({action:'parse_orders',segments:[{...segment,sourceText}]}));assert.equal(response.status,200);assert.equal(h.providerBodies.length,3);
 const draft=(await response.json()).segments[0].drafts[0];assert.equal(draft.amountVnd,null);assert.equal(draft.priceBasis,'missing');assert.ok(draft.issues.some(issue=>issue.code==='missing_price'));
 assert.equal(h.logs.some(event=>event.event==='order_import_success'),false);
});
await test('merged provider attempts cannot exceed the overall 100-order bound',async()=>{
 const sourceText='Lan → Son 500k',many=Array.from({length:100},()=>rawV2({sourceText,name:'Lan',items:[{parts:['Son'],quantityText:'',unitPriceText:'',lineTotalText:'500k'}],pay:'Chưa rõ',del:'Chưa rõ'}));
 const second={id:'draft-2',sourceText:many.map(draft=>draft.sourceText).join('\n')};
 const h=harness({provider:({attempt})=>json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({schemaVersion:2,segments:attempt===1?[{id:segment.id,drafts:[rawV2()]},{id:second.id,drafts:[]}]:[{id:second.id,drafts:many}]})}}]})});
 const response=await h.handler(req({action:'parse_orders',segments:[segment,second]}));assert.equal(response.status,200);
 const result=await response.json();assert.equal(result.segments[0].drafts[0].amountVnd,340000);assert.equal(result.segments[1].drafts.length,0);assert.equal(result.segments[1].remainingText,second.sourceText);
});
await test('truncated, tool-bearing and oversized AI output cannot become drafts',async()=>{
 for(const provider of [()=>json({choices:[{finish_reason:'length',message:{content:JSON.stringify(apiOutput())}}]}),()=>json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(apiOutput()),tool_calls:[{function:{name:'save_orders'}}]}}]}),()=>json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(output())}}]}),()=>new Response('x'.repeat(240001))]){
  const h=harness({provider});assert.equal((await h.handler(req())).status,502);
 }
});
await test('Vietnamese 20k-character payload is accepted without a mistaken 20k-byte ceiling',async()=>{
 const sourceText='ế'.repeat(20000),segments=[{id:'utf8',sourceText}];
 const h=harness({provider:()=>json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({schemaVersion:2,segments:[{id:'utf8',drafts:[]}]})}}]})});
 const response=await h.handler(req({action:'parse_orders',segments}));assert.equal(response.status,200);assert.equal((await response.json()).segments[0].remainingText,sourceText);
 assert.equal((await h.handler(req({action:'parse_orders',segments:[{id:'too-long',sourceText:sourceText+'ế'}]}))).status,400);
 const oversized=new Request('https://db.test/functions/v1/order-chat',{method:'POST',headers:{Authorization:'Bearer user-test'},body:'x'.repeat(150001)});assert.equal((await h.handler(oversized)).status,400);
});
await test('existing chat GET and deterministic statistics still follow their original path',async()=>{
 const h=harness(),get=new Request('https://db.test/functions/v1/order-chat',{headers:{Authorization:'Bearer user-test'}});
 const status=await h.handler(get);assert.equal(status.status,200);assert.deepEqual(await status.json(),{ready:true});
 const response=await h.handler(req({messages:[{role:'user',content:'Hôm nay có bao nhiêu đơn?'}]}));assert.equal(response.status,200);assert.equal((await response.json()).mode,'direct');assert.equal(h.providerBodies.length,0);assert.equal(h.calls.filter(call=>call.url.includes('/rest/v1/orders?')).length,1);
 assert.equal((await h.handler(req({messages:[{role:'user',content:'x'.repeat(20001)}]}))).status,400);
});
await test('Dashboard entrypoint exactly mirrors the tested runtime-neutral handler',()=>{
 const read=name=>readFileSync(new URL('../supabase/functions/order-chat/'+name,import.meta.url),'utf8');
 assert.ok(read('index.ts')==='// @ts-nocheck\n// Generated from core.mjs; deploy this single file via Supabase Dashboard.\n'+read('core.mjs')+'\nDeno.serve(createHandler({env:(name: string)=>Deno.env.get(name)}));\n','Run node scripts/build-order-chat.mjs before deploying or committing the handler.');
});
console.log(`PASS ${checks} quick-import backend groups.`);
