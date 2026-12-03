/* Isolated PostgreSQL/PGlite validation. Does not connect to the live project. */
const {PGlite}=require('@electric-sql/pglite');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const sql=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8');
const member='00000000-0000-0000-0000-000000000001',other='00000000-0000-0000-0000-000000000002',stranger='00000000-0000-0000-0000-000000000003';
const uuid=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');
const row=(n,extra={})=>({import_id:uuid(n),customer_name:'Ngọc '+n,item:'Son Dior 029',amount_k:340,commission_amount:0,payment_method:'COD',delivery_status:'Chưa giao',note:'SHIP COD - ĐÃ ĐẶT HÀNG',...extra});
(async()=>{
 const db=new PGlite();let groups=0;
 const use=async actor=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[actor||'']);await db.exec('set role authenticated');};
 const call=async values=>(await db.query('select public.import_orders($1::jsonb) as result',[JSON.stringify(values)])).rows[0].result;
 const counts=async()=>{
  await db.exec('reset role');
  const result=(await db.query('select (select count(*)::int from public.orders) as orders,(select count(*)::int from order_import_private.receipts) as receipts,(select count(*)::int from public.order_history) as history')).rows[0];
  await use(member);return result;
 };
 const check=label=>{groups++;console.log('✓ '+label);};
 try {
  await db.exec(`create role anon;create role authenticated;create schema auth;create table auth.users(id uuid primary key);
   create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
   create function auth.jwt() returns jsonb language sql stable as $$select jsonb_build_object('email','test@example.invalid')$$;
   grant usage on schema auth to authenticated;grant execute on function auth.uid(),auth.jwt() to authenticated;`);
  await db.exec(sql('supabase-schema.sql'));await db.exec(sql('supabase-order-history.sql'));
  await db.query('insert into auth.users values ($1),($2),($3)',[member,other,stranger]);
  await db.query("insert into public.order_members(user_id,role) values($1,'editor'),($2,'admin')",[member,other]);
  await db.exec("insert into public.orders(customer_name,item,amount_k) values('Đơn có sẵn','Kem',225)");
  const before=(await db.query('select to_jsonb(o) as value from public.orders o')).rows;
  const policies=(await db.query("select policyname,cmd,qual,with_check from pg_policies where tablename='orders' order by policyname")).rows;
  const migration=sql('supabase-quick-order-import.sql');
  await db.exec(migration);await db.exec(migration);
  assert.deepEqual((await db.query('select to_jsonb(o) as value from public.orders o')).rows,before);
  assert.deepEqual((await db.query("select policyname,cmd,qual,with_check from pg_policies where tablename='orders' order by policyname")).rows,policies);
  const functions=(await db.query("select n.nspname,p.prosecdef,p.proconfig from pg_proc p join pg_namespace n on n.oid=p.pronamespace where p.proname='import_orders' order by n.nspname")).rows;
  assert.deepEqual(functions.map(value=>[value.nspname,value.prosecdef]),[['order_import_private',true],['public',false]]);
  assert.ok(functions.every(value=>value.proconfig.some(setting=>setting.startsWith('search_path='))));
  check('repeatable migration preserves existing rows, RLS, and an invoker-only public entry point');

  await db.exec('set role anon');
  await assert.rejects(()=>call([row(1)]),error=>error.code==='42501');
  await assert.rejects(()=>db.query('select * from order_import_private.receipts'),error=>error.code==='42501');
  await use(stranger);await assert.rejects(()=>call([row(1)]),error=>error.code==='42501');
  await use(null);await assert.rejects(()=>call([row(1)]),error=>error.code==='42501');
  await use(member);
  await assert.rejects(()=>db.query('select * from order_import_private.receipts'),error=>error.code==='42501');
  await assert.rejects(()=>db.exec("insert into order_import_private.receipts(created_by,import_id,request_data,response_data) values(auth.uid(),'"+uuid(1)+"','{}','{}')"),error=>error.code==='42501');
  await assert.rejects(()=>db.exec('update public.orders set version=99'),error=>error.code==='42501');
  await assert.rejects(()=>db.exec("insert into public.orders(customer_name,item,created_by) values('Spoof','Son',auth.uid())"),error=>error.code==='42501');
  check('anonymous users, nonmembers and direct receipt writes are blocked; protected order grants stay unchanged');

  const values=[row(1,{amount_k:4.007,commission_amount:12001}),row(2,{amount_k:9000000000,commission_amount:9000000000000})];
  const saved=await call(values);
  assert.deepEqual(saved.map(value=>value.import_id),[uuid(1),uuid(2)]);
  assert.ok(saved.every(value=>typeof value.id==='number' && value.id>0 && value.version===1));
  assert.equal(Number(saved[0].amount_k),4.007);assert.equal(Number(saved[0].commission_amount),12001);
  const stored=(await db.query('select created_by,commission_amount from public.orders where id=$1',[saved[0].id])).rows[0];
  assert.equal(stored.created_by,member);assert.equal(Number(stored.commission_amount),12001);
  assert.equal((await db.query("select actor_id from public.order_history where order_id=$1 and action='INSERT'",[String(saved[0].id)])).rows[0].actor_id,member);
  const after=await counts();
  assert.deepEqual(await call(values),saved);assert.deepEqual(await counts(),after);
  await db.exec('reset role');await db.exec(migration);await use(member);
  assert.deepEqual(await call(values),saved);assert.deepEqual(await counts(),after);
  check('atomic inserts use numeric database IDs, caller ownership and audit triggers; exact replay makes no new writes');

  const invalid=[null,{},[],Array.from({length:101},(_,i)=>row(1000+i)),[row(3),row(3)],
   [row(3,{import_id:'bad'})],[row(3,{customer_name:' '})],[row(3,{item:'x'.repeat(1001)})],
   [row(3,{amount_k:'340'})],[row(3,{amount_k:-1})],[row(3,{amount_k:0.0001})],
   [row(3,{commission_amount:0.5})],[row(3,{commission_amount:null})],[row(3,{commission_amount:9000000000001})],
   [row(3,{payment_method:'invalid'})],[row(3,{delivery_status:'invalid'})],[row(3,{note:'x'.repeat(2001)})],
   [row(3,{created_by:other})],[row(3,{id:42})]];
  for(const input of invalid){await assert.rejects(()=>call(input),error=>error.code==='22023');assert.deepEqual(await counts(),after);}
  check('all rows and limits are validated before writes, including forbidden columns and fractional dong');

  await assert.rejects(()=>call([row(3),row(1,{amount_k:999})]),error=>error.code==='P0002');
  assert.deepEqual(await counts(),after);
  await db.exec('reset role');await db.exec("alter table public.orders add constraint test_import_reject check(customer_name<>'Reject me') not valid");await use(member);
  await assert.rejects(()=>call([row(3),row(4,{customer_name:'Reject me'})]),error=>error.code==='23514');
  assert.deepEqual(await counts(),after);
  await db.exec('reset role');await db.exec('alter table public.orders drop constraint test_import_reject');await use(member);
  check('a later receipt conflict or database constraint rolls back all earlier inserts, receipts and history in the same batch');

  await db.query('update public.orders set item=$1 where id=$2',['Đã sửa sau khi lưu',saved[0].id]);
  await db.query('delete from public.orders where id=$1',[saved[1].id]);
  const edited=await counts();
  assert.deepEqual(await call(values),saved);assert.deepEqual(await counts(),edited);
  assert.equal((await db.query('select item from public.orders where id=$1',[saved[0].id])).rows[0].item,'Đã sửa sau khi lưu');
  assert.equal((await db.query('select * from public.orders where id=$1',[saved[1].id])).rows.length,0);
  const mixed=await call([values[0],row(3)]);
  assert.deepEqual(mixed[0],saved[0]);assert.equal((await counts()).orders,edited.orders+1);
  check('durable receipts preserve the first response across later edits/deletes and mixed old/new retries');

  await use(other);const otherSaved=await call([values[0]]);
  assert.notEqual(otherSaved[0].id,saved[0].id);
  assert.equal((await db.query('select created_by from public.orders where id=$1',[otherSaved[0].id])).rows[0].created_by,other);
  await db.exec('reset role');await db.query('delete from public.order_members where user_id=$1',[other]);await use(other);
  await assert.rejects(()=>call([values[0]]),error=>error.code==='42501');await use(member);
  check('both member roles can import, receipts are scoped to caller identity, and revoked membership cannot replay');

  await db.exec('reset role');await db.exec('alter table public.orders drop column commission_amount');await db.exec(migration);await use(member);
  const oldSchema=await call([row(5)]);assert.equal(Number(oldSchema[0].commission_amount),0);
  const preCommission=await counts();
  await assert.rejects(()=>call([row(6),row(7,{commission_amount:1000})]),error=>error.code==='42703');
  assert.deepEqual(await counts(),preCommission);
  await db.exec('reset role');await db.exec(sql('supabase-commission.sql'));await use(member);
  assert.deepEqual(await call([row(5)]),oldSchema);
  assert.equal(Number((await call([row(7,{commission_amount:1000})]))[0].commission_amount),1000);
  check('old schemas accept zero commission; nonzero batches fail atomically until the existing commission migration is applied');
  console.log(`PASS ${groups} production import SQL groups.`);
 } finally {await db.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
