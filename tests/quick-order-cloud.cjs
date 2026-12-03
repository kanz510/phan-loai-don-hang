/* Production adapter tests with a mocked SDK; no Supabase or provider traffic. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'shared-cloud.js'), 'utf8');
const uuid = n => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const row = (n = 1, extra = {}) => ({importId:uuid(n),name:'Ngọc',item:'Son Dior 029',price:340,commission:0,pay:'COD',del:'Chưa giao',note:'giao tối',...extra});
const copy = value => JSON.parse(JSON.stringify(value));
function setup(runtime = {}) {
  const calls = [], pages = [];
  const response = rows => rows.map((input, index) => ({...input,id:index + 11,version:1,created_at:'2026-12-03T03:00:00Z'}));
  let handler = async (_name, params) => ({data:response(params.p_orders),error:null});
  const client = {
    rpc:async (name, params) => {calls.push({name,params:copy(params)}); return handler(name,params);},
    from:table => {
      assert.equal(table,'orders');
      const query = {select:() => query,order:() => query,range:async () => pages.shift() || {data:[],error:null}};
      return query;
    }
  };
  const sandbox = {window:{supabase:{createClient:() => client}},AbortController,setTimeout,clearTimeout,...runtime};
  vm.runInNewContext(source,sandbox,{filename:'shared-cloud.js'});
  return {cloud:sandbox.window.createOrdersCloud('https://db.invalid','public-test-key'),client,calls,pages,response,setHandler:fn => {handler=fn;}};
}
let checks=0;
async function test(name,fn) {await fn();checks++;console.log('✓ '+name);}
(async () => {
  await test('one atomic RPC sends stable import IDs and known fields, then maps shuffled numeric results',async () => {
    const env=setup();
    env.setHandler(async (_name,{p_orders}) => ({data:env.response(p_orders).reverse()}));
    const saved=await env.cloud.importOrders([row(1,{name:' Ngọc ',note:' giao tối ',id:'not-a-db-id',version:999,createdAt:'forged'}),row(2,{price:4.007,commission:12001})]);
    assert.equal(env.calls.length,1);assert.equal(env.calls[0].name,'import_orders');
    assert.deepEqual(Object.keys(env.calls[0].params),['p_orders']);
    const sent=env.calls[0].params.p_orders;
    assert.equal(sent[0].customer_name,'Ngọc');assert.equal(sent[0].note,'giao tối');
    assert.ok(sent.every(value => !('id' in value) && !('version' in value) && !('created_by' in value) && !('created_at' in value)));
    assert.deepEqual(copy(saved.map(value => [value.importId,value.id,value.price,value.commission])),[[uuid(1),11,340,0],[uuid(2),12,4.007,12001]]);
  });
  await test('invalid rows, duplicate UUIDs and fractional dong fail before the request',async () => {
    const env=setup();
    for(const values of [[],Array.from({length:101},(_,i)=>row(i)),[row(),row()],[row(1,{importId:'bad'})],[row(1,{name:' '})],[row(1,{item:'x'.repeat(1001)})],[row(1,{price:0.0001})],[row(1,{price:Infinity})],[row(1,{commission:0.5})],[row(1,{pay:'invalid'})],[row(1,{del:'invalid'})],[row(1,{note:'x'.repeat(2001)})]]) {
      await assert.rejects(() => env.cloud.importOrders(values),error => error.safeToEdit===true);
    }
    assert.equal(env.calls.length,0);
    const [saved]=await env.cloud.importOrders([row(1,{price:9000000000,commission:9000000000000})]);
    assert.equal(saved.price,9000000000);assert.equal(saved.commission,9000000000000);
  });
  await test('missing commission schema allows zero only, and migration activation is detected after refresh',async () => {
    const env=setup();
    env.pages.push({error:{code:'42703',message:'column commission_amount does not exist'}},{data:[]});
    await env.cloud.list();
    await env.cloud.importOrders([row()]);
    await assert.rejects(() => env.cloud.importOrders([row(2,{commission:1000})]),error => error.safeToEdit===true && /supabase-commission.sql/.test(error.message));
    assert.equal(env.calls.length,1);
    env.pages.push({data:[]});await env.cloud.list();
    await env.cloud.importOrders([row(2,{commission:1000})]);assert.equal(env.calls.length,2);
  });
  await test('definite rejections are distinguished from ambiguous connection errors and receipt conflicts',async () => {
    const env=setup();
    for(const error of [
      {code:'PGRST202',message:'Could not find function public.import_orders'},
      {code:'22023',message:'Invalid input'},
      {code:'23514',message:'Check constraint failed'},
      {code:'42501',message:'Permission denied'},
      {code:'42703',message:'commission_amount does not exist'}
    ]) {
      env.setHandler(async () => ({error}));
      await assert.rejects(() => env.cloud.importOrders([row()]),caught => caught.safeToEdit===true);
    }
    for(const error of [{code:'P0002',message:'receipt conflict'},{code:'',message:'TypeError: Failed to fetch'},{code:'08006',message:'connection lost'}]) {
      env.setHandler(async () => ({error}));
      await assert.rejects(() => env.cloud.importOrders([row()]),caught => caught.safeToEdit===false);
    }
    env.setHandler(async () => {throw new TypeError('connection interrupted');});
    await assert.rejects(() => env.cloud.importOrders([row()]),caught => caught.safeToEdit===false);
  });
  await test('success requires a complete unique mapping with the exact saved values',async () => {
    const env=setup();
    const mutations=[
      data => data.slice(0,1),
      data => [data[0],data[0]],
      data => [data[0],{...data[1],import_id:uuid(99)}],
      data => [data[0],{...data[1],id:data[0].id}],
      data => [data[0],{...data[1],amount_k:999}],
      data => [data[0],{...data[1],commission_amount:null}],
      data => [data[0],{...data[1],id:'12'}],
      data => [data[0],{...data[1],version:0}],
      data => [data[0],{...data[1],created_at:'invalid'}],
      () => null
    ];
    for(const mutate of mutations) {
      env.setHandler(async (_name,{p_orders}) => ({data:mutate(env.response(p_orders))}));
      await assert.rejects(() => env.cloud.importOrders([row(),row(2)]),error => error.safeToEdit===false && error.code==='IMPORT_UNCONFIRMED');
    }
    env.setHandler(async (_name,{p_orders}) => ({data:env.response(p_orders).map(value=>({...value,amount_k:String(value.amount_k),commission_amount:String(value.commission_amount)}))}));
    assert.equal((await env.cloud.importOrders([row(),row(2)])).length,2);
  });
  await test('retry uses the same payload and never falls back to individual inserts',async () => {
    const env=setup(),values=[row(),row(2)];let attempts=0;
    env.setHandler(async (_name,{p_orders}) => {
      if(++attempts===1)throw new TypeError('response lost after commit');
      return {data:env.response(p_orders)};
    });
    await assert.rejects(() => env.cloud.importOrders(values),error=>error.safeToEdit===false);
    const saved=await env.cloud.importOrders(values);
    assert.equal(saved.length,2);assert.deepEqual(env.calls[0],env.calls[1]);
  });
  await test('a stalled RPC has a deadline, aborts its transport and retains an unknown outcome',async () => {
    const timers=[];let signal,cleared=false;
    const env=setup({setTimeout:(callback,ms)=>{timers.push({callback,ms});return 71;},clearTimeout:id=>{assert.equal(id,71);cleared=true;}});
    env.client.rpc=()=>({abortSignal:value=>{signal=value;return new Promise(()=>{});}});
    const pending=env.cloud.importOrders([row()]);
    assert.equal(timers.length,1);assert.equal(timers[0].ms,25000);assert.equal(signal.aborted,false);
    const rejected=assert.rejects(()=>pending,error=>error.safeToEdit===false && error.code==='IMPORT_TIMEOUT');
    timers[0].callback();await rejected;assert.equal(signal.aborted,true);assert.equal(cleared,true);
  });
  console.log(`PASS ${checks} production import adapter groups.`);
})().catch(error=>{console.error(error);process.exitCode=1;});
