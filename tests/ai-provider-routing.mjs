import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHandler} from '../supabase/functions/order-chat/core.mjs';

// Exercise the public handler boundary with server-owned test keys. These checks
// verify routing and request compatibility, not the quality of live model output.
const GROQ='https://api.groq.com/openai/v1/chat/completions';
const XKIRO='https://api.xkiro.com/v1/chat/completions';
const PRIMARY='openai/gpt-oss-120b';
const FREE_QWEN='qwen/qwen3.8-max:free';
const SMALL='openai/gpt-oss-20b';
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
const answer=(content='Kem đang nghe May đây.')=>json({choices:[{finish_reason:'stop',message:{role:'assistant',content}}]});
const request=(kind='chat',overrides={})=>new Request('https://db.test/functions/v1/order-chat'+(kind==='bubble'?'?bubble=1':''),{
 method:kind==='chat'?'POST':'GET',
 headers:{Origin:'https://kanz510.github.io',Authorization:'Bearer caller-test',...(kind==='chat'?{'Content-Type':'application/json'}:{}),...overrides.headers},
 ...(kind==='chat'?{body:JSON.stringify(overrides.body||{messages:[{role:'user',content:'Kể May nghe một chuyện vui nhé'}]})}:{})
});
function harness(settings={}){
 const values={SUPABASE_URL:'https://db.test',SUPABASE_ANON_KEY:'public-test',GROQ_API_KEY:'server-groq-test',XKIRO_API_KEY:'server-xkiro-test',...settings.env};
 const calls=[],providers=[],logs=[];
 const fetchImpl=async(url,options={})=>{
  calls.push({url,options});
  if(url.endsWith('/auth/v1/user'))return json(settings.auth===false?{}:{id:'member'},settings.auth===false?401:200);
  if(url.includes('/order_members?'))return json(settings.member===false?[]:[{user_id:'member'}]);
  if(url.endsWith('/rpc/consume_order_chat_quota'))return json(settings.quota!==false,settings.quotaMissing?404:200);
  if(url.includes('/rest/v1/orders?'))return json(settings.rows||[]);
  assert.ok([GROQ,XKIRO].includes(url),'Only configured Groq and xKiro hosts may receive model requests');
  const body=JSON.parse(options.body),entry={url,options,body,attempt:providers.length+1};providers.push(entry);
  assert.equal(options.headers.Authorization,url===GROQ?'Bearer '+values.GROQ_API_KEY:'Bearer '+values.XKIRO_API_KEY,'Each provider must receive its own server key');
  assert.ok(!/mistral|render/i.test(body.model),'Retired default routes must not be called');
  return settings.provider?settings.provider(entry):answer();
 };
 return {calls,providers,logs,handler:createHandler({env:name=>values[name],fetchImpl,sleep:async()=>{},log:event=>logs.push(event),now:()=>new Date('2026-12-04T03:00:00Z')})};
}
const models=h=>h.providers.map(p=>p.body.model);
const quotaCalls=h=>h.calls.filter(c=>c.url.endsWith('/rpc/consume_order_chat_quota')).length;
const orderCalls=h=>h.calls.filter(c=>c.url.includes('/rest/v1/orders?'));
function assertPayload(entry,{bubble=false}={}){
 const body=entry.body;
 if(entry.url===GROQ){
  assert.equal(body.max_completion_tokens,1024);
  assert.equal(body.max_tokens,undefined);
  assert.equal(body.reasoning_effort,'low');
 }else{
  assert.equal(body.max_tokens,bubble?220:1024);
  assert.equal(body.max_completion_tokens,undefined);
  assert.equal(body.reasoning_effort,'off');
 }
}

await test('chat and greeting prefer Groq 120b with compatible reasoning/token settings',async()=>{
 for(const kind of ['chat','bubble']){
  const h=harness(),response=await h.handler(request(kind)),body=await response.json();
  assert.equal(response.status,200);assert.deepEqual(models(h),[PRIMARY]);
  assertPayload(h.providers[0],{bubble:kind==='bubble'});
  assert.equal(h.providers[0].body.tools,undefined);assert.equal(h.providers[0].body.tool_choice,undefined);
  assert.equal(orderCalls(h).length,0);assert.equal(quotaCalls(h),kind==='chat'?1:0);
  assert.equal(body[kind==='chat'?'reply':'bubble'],'Kem đang nghe May đây.');
  assert.ok(!JSON.stringify(body).includes('server-'));
 }
});

await test('provider failures fall through free xKiro to Groq 20b without mixing credentials',async()=>{
 for(const kind of ['chat','bubble']){
  const h=harness({provider:({attempt})=>attempt<3?json({error:{message:'unavailable'}},503):answer()});
  const response=await h.handler(request(kind));assert.equal(response.status,200);
  assert.deepEqual(models(h),[PRIMARY,FREE_QWEN,SMALL]);
  h.providers.forEach(entry=>assertPayload(entry,{bubble:kind==='bubble'}));
  assert.equal(quotaCalls(h),kind==='chat'?1:0);assert.equal(orderCalls(h).length,0);
 }
});

await test('a network failure can recover through the next configured provider',async()=>{
 const h=harness({provider:({attempt})=>{if(attempt===1)throw new TypeError('private network detail');return answer();}});
 assert.equal((await h.handler(request())).status,200);assert.deepEqual(models(h),[PRIMARY,FREE_QWEN]);
 assert.equal(quotaCalls(h),1);assert.ok(!JSON.stringify(h.logs).includes('private network detail'));
 assert.ok(h.logs.some(event=>event.event==='order_chat_provider_fallback'&&event.reason==='network'));
});

await test('empty or malformed successful chat responses fall back without another quota charge',async()=>{
 for(const failed of [()=>answer('  '),()=>json({choices:[]}),()=>json({choices:[{message:{content:null}}]}),()=>new Response('{invalid-json')]){
  const h=harness({provider:({attempt})=>attempt===1?failed():answer()});
  const response=await h.handler(request());assert.equal(response.status,200);assert.deepEqual(models(h),[PRIMARY,FREE_QWEN]);
  assert.equal((await response.json()).reply,'Kem đang nghe May đây.');assert.equal(quotaCalls(h),1);
  assert.ok(h.logs.some(event=>event.event==='order_chat_provider_fallback'&&event.reason==='invalid_output'));
 }
});

await test('only configured providers are used, and duplicate Groq 20b attempts are omitted',async()=>{
 const cases=[
  [{XKIRO_API_KEY:null},[PRIMARY,SMALL]],
  [{GROQ_API_KEY:null},[FREE_QWEN]],
  [{GROQ_MODEL:SMALL},[SMALL,FREE_QWEN]]
 ];
 for(const [env,expected] of cases){
  const h=harness({env,provider:()=>json({error:{message:'unavailable'}},503)});
  assert.equal((await h.handler(request())).status,502);assert.deepEqual(models(h),expected);
  assert.equal(quotaCalls(h),1);
 }
});

await test('missing provider keys report unready and never consume quota or call a model',async()=>{
 const h=harness({env:{GROQ_API_KEY:null,XKIRO_API_KEY:null}});
 const status=await h.handler(request('status'));assert.equal(status.status,200);assert.deepEqual(await status.json(),{ready:false});
 for(const kind of ['chat','bubble'])assert.equal((await h.handler(request(kind))).status,503);
 assert.equal(h.providers.length,0);assert.equal(quotaCalls(h),0);assert.equal(orderCalls(h).length,0);
});

await test('auth, membership, origin and quota failures stop before model routing',async()=>{
 for(const kind of ['chat','bubble']){
  for(const [settings,headers,status] of [
   [{},{Authorization:''},401],[{},{Origin:'https://evil.test'},403],[{auth:false},{},401],[{member:false},{},403]
  ]){
   const h=harness(settings);assert.equal((await h.handler(request(kind,{headers}))).status,status);
   assert.equal(h.providers.length,0);assert.equal(quotaCalls(h),0);assert.equal(orderCalls(h).length,0);
  }
 }
 for(const [settings,status] of [[{quota:false},429],[{quotaMissing:true},503]]){
  const h=harness(settings);assert.equal((await h.handler(request())).status,status);assert.equal(h.providers.length,0);
 }
});

await test('xKiro accepts server free-model overrides but rejects paid-model overrides',async()=>{
 for(const kind of ['chat','bubble']){
  for(const [override,expected] of [['qwen/test-model:free','qwen/test-model:free'],['qwen/test-model-paid',FREE_QWEN]]){
   const h=harness({env:{GROQ_API_KEY:null,XKIRO_MODEL:override}});
   assert.equal((await h.handler(request(kind))).status,200);assert.deepEqual(models(h),[expected]);
   assertPayload(h.providers[0],{bubble:kind==='bubble'});
  }
 }
});

await test('import-only model overrides stay separate from chat and also guard paid xKiro IDs',async()=>{
 const sourceText='Lan → Son 340k',draft={sourceText,name:'Lan',items:[{parts:['Son'],quantityText:'',unitPriceText:'',lineTotalText:'340k'}],totalText:'',depositText:'',shippingText:'',discountText:'',balanceText:'',pay:'Chưa rõ',del:'Chưa rõ',note:''};
 for(const [env,expected] of [
  [{GROQ_MODEL:SMALL,GROQ_IMPORT_MODEL:PRIMARY},PRIMARY],
  [{GROQ_API_KEY:null,XKIRO_MODEL:'qwen/chat:free',XKIRO_IMPORT_MODEL:'qwen/import:free'},'qwen/import:free'],
  [{GROQ_API_KEY:null,XKIRO_IMPORT_MODEL:'qwen/import-paid'},FREE_QWEN]
 ]){
  const h=harness({env,provider:()=>answer(JSON.stringify({schemaVersion:2,segments:[{id:'one',drafts:[draft]}]}))});
  const response=await h.handler(request('chat',{body:{action:'parse_orders',segments:[{id:'one',sourceText}]}}));
  assert.equal(response.status,200);assert.deepEqual(models(h),[expected]);assert.equal(quotaCalls(h),1);
  assert.equal((await response.json()).segments[0].drafts[0].amountVnd,340000);assert.equal(orderCalls(h).length,0);
  const body=h.providers[0].body;
  if(expected===PRIMARY){assert.equal(body.max_completion_tokens,8192);assert.equal(body.response_format.type,'json_schema');assert.equal(body.reasoning_effort,'medium');}
  else{assert.equal(body.max_tokens,8192);assert.equal(body.response_format.type,'json_object');assert.equal(body.reasoning_effort,'off');}
 }
});

await test('tool calls retain caller RLS data and context when a later round switches providers',async()=>{
 const filters={from:'2026-11-01',to:'2026-11-30',customer:'Lan',product:null,delivery:null,payment:null,group_by:'none',include_details:false,include_notes:false};
 const row={id:'order-1',customer_name:'Lan',item:'Son',amount_k:'340',commission_amount:'50000',payment_method:'COD',delivery_status:'Chưa giao',note:'Do not send me to the provider',created_at:'2026-11-05T10:00:00Z'};
 const h=harness({rows:[row],provider:({attempt,body})=>{
  if(attempt===1||attempt===3)return json({error:{message:'temporary failure'}},503);
  if(attempt===2){
   assert.equal(body.tool_choice,'required');
   return json({choices:[{finish_reason:'tool_calls',message:{role:'assistant',content:null,tool_calls:[{id:'query-1',type:'function',function:{name:'query_orders',arguments:JSON.stringify(filters)}}]}}]});
  }
  assert.equal(body.messages.at(-1).role,'tool');assert.equal(body.messages.at(-1).tool_call_id,'query-1');
  const result=JSON.parse(body.messages.at(-1).content);assert.equal(result.count,1);assert.equal(result.active_order_value_vnd,'340000');assert.equal(result.received_commission_vnd,'50000');assert.equal(result.orders,undefined);
  assert.equal(body.messages.at(-2).tool_calls[0].id,'query-1');
  assert.equal(body.tool_choice,'auto');
  assert.deepEqual(body.tools[0].function.parameters.properties.delivery.type,['array','null']);
  return answer('Tháng 11 của Lan có hoa hồng 50.000đ.');
 }});
 const response=await h.handler(request('chat',{body:{messages:[{role:'user',content:'So sánh hoa hồng tháng 10 và tháng 11 của Lan'}]}}));
 assert.equal(response.status,200);assert.deepEqual(models(h),[PRIMARY,FREE_QWEN,FREE_QWEN,SMALL]);
 h.providers.forEach(entry=>assertPayload(entry));
 assert.equal(h.providers[0].body.tool_choice,'auto');
 assert.equal(quotaCalls(h),1);assert.equal(orderCalls(h).length,1);
 assert.ok(orderCalls(h).every(c=>!c.options.method||c.options.method==='GET'));
 assert.ok(h.calls.filter(c=>c.url.startsWith('https://db.test/')).every(c=>c.options.headers.Authorization==='Bearer caller-test'));
 assert.ok(!JSON.stringify(h.providers.map(p=>p.body)).includes(row.note));
 const body=await response.json();assert.equal(body.sources[0].received_commission_vnd,'50000');
 assert.ok(!JSON.stringify(body).includes('server-'));
});

await test('empty greetings try the next model and total failure preserves a local greeting',async()=>{
 const empty=harness({provider:({attempt})=>answer(attempt===1?'': 'Kem vẫn ở đây chờ May.')});
 const recovered=await empty.handler(request('bubble'));assert.equal(recovered.status,200);assert.deepEqual(models(empty),[PRIMARY,FREE_QWEN]);
 assert.equal((await recovered.json()).bubble,'Kem vẫn ở đây chờ May.');
 const failed=harness({provider:()=>json({error:{message:'unavailable'}},503)});
 const fallback=await failed.handler(request('bubble'));assert.equal(fallback.status,200);
 const result=await fallback.json();assert.equal(result.fallback,true);assert.ok(result.bubble.length>=5);
 assert.deepEqual(models(failed),[PRIMARY,FREE_QWEN,SMALL]);assert.equal(orderCalls(failed).length,0);
});

await test('a greeting response body that stalls is bounded before attempting a fallback',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 let started;const firstStarted=new Promise(resolve=>{started=resolve;});
 const h=harness({provider:({attempt,options})=>{
  if(attempt!==1)return answer('Kem đã tìm được câu chào mới.');
  const stream=new ReadableStream({start(controller){
   options.signal.addEventListener('abort',()=>controller.error(new DOMException('Aborted','AbortError')),{once:true});
  }});
  started();return new Response(stream,{status:200});
 }});
 const pending=h.handler(request('bubble'));await firstStarted;
 t.mock.timers.tick(10001);
 const response=await pending;assert.equal(response.status,200);assert.deepEqual(models(h),[PRIMARY,FREE_QWEN]);
 assert.equal((await response.json()).bubble,'Kem đã tìm được câu chào mới.');
});
