-- Run as project owner after supabase-schema.sql / supabase-security-migration.sql.
-- Atomic imports with durable per-draft receipts. Safe to rerun; no existing order
-- changes. Receipt snapshots survive later edits/deletes, so a lost response can
-- be retried without recreating a deleted order or overwriting an edited one.
begin;
-- Keep this schema out of Supabase's exposed API schemas.
create schema if not exists order_import_private;
revoke all on schema order_import_private from public,anon,authenticated;
grant usage on schema order_import_private to authenticated;
create table if not exists order_import_private.receipts (
 created_by uuid not null references auth.users(id) on delete cascade,
 import_id uuid not null,
 request_data jsonb not null,
 response_data jsonb not null,
 created_at timestamptz not null default now(),
 primary key(created_by,import_id)
);
alter table order_import_private.receipts enable row level security;
revoke all on order_import_private.receipts from public,anon,authenticated;

create or replace function order_import_private.import_orders(p_orders jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 actor uuid := auth.uid();
 entry jsonb;
 normalized jsonb;
 all_rows jsonb := '[]'::jsonb;
 result_rows jsonb := '[]'::jsonb;
 import_key uuid;
 seen uuid[] := '{}'::uuid[];
 receipt order_import_private.receipts%rowtype;
 saved jsonb;
 amount numeric;
 commission numeric;
 has_commission boolean;
begin
 -- Same authorization as orders INSERT RLS, with the caller's identity only.
 -- Keep the membership row until commit so revocation cannot race the batch.
 if actor is null then raise exception 'Vui lòng đăng nhập lại.' using errcode='42501'; end if;
 perform 1 from public.order_members where user_id=actor for key share;
 if not found then raise exception 'Tài khoản chưa được cấp quyền thêm đơn.' using errcode='42501'; end if;
 if p_orders is null or jsonb_typeof(p_orders)<>'array' then
  raise exception 'Danh sách đơn không hợp lệ.' using errcode='22023';
 end if;
 if jsonb_array_length(p_orders) not between 1 and 100 or octet_length(p_orders::text)>1500000 then
  raise exception 'Mỗi lượt cần từ 1 đến 100 đơn, tối đa 1,5 MB.' using errcode='22023';
 end if;
 select exists(select 1 from pg_catalog.pg_attribute where attrelid='public.orders'::regclass and attname='commission_amount' and not attisdropped) into has_commission;
 -- Validate the complete request before any INSERT or receipt is created.
 for entry in select value from jsonb_array_elements(p_orders) loop
  if jsonb_typeof(entry)<>'object' or
     (entry - array['import_id','customer_name','item','amount_k','commission_amount','payment_method','delivery_status','note'])<>'{}'::jsonb or
     jsonb_typeof(entry->'import_id') is distinct from 'string' or
     (entry->>'import_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' or
     jsonb_typeof(entry->'customer_name') is distinct from 'string' or length(btrim(entry->>'customer_name')) not between 1 and 200 or
     jsonb_typeof(entry->'item') is distinct from 'string' or length(btrim(entry->>'item')) not between 1 and 1000 or
     jsonb_typeof(entry->'amount_k') is distinct from 'number' or
     (entry ? 'commission_amount' and jsonb_typeof(entry->'commission_amount') is distinct from 'number') or
     jsonb_typeof(entry->'payment_method') is distinct from 'string' or
     (entry->>'payment_method') not in ('Chưa rõ','CK','COD','Tiền mặt','Chưa thanh toán') or
     jsonb_typeof(entry->'delivery_status') is distinct from 'string' or
     (entry->>'delivery_status') not in ('Chưa rõ','Đã giao','Chưa giao','Đã hủy') or
     (entry ? 'note' and (jsonb_typeof(entry->'note') is distinct from 'string' or length(btrim(entry->>'note'))>2000)) then
   raise exception 'Đơn chưa hợp lệ. Kiểm tra tên khách, sản phẩm, số tiền và trạng thái.' using errcode='22023';
  end if;
  import_key := (entry->>'import_id')::uuid;
  if import_key=any(seen) then raise exception 'Mã đơn nháp bị trùng trong cùng lượt.' using errcode='22023'; end if;
  seen := array_append(seen,import_key);
  amount := (entry->>'amount_k')::numeric;
  commission := coalesce((entry->>'commission_amount')::numeric,0);
  if amount<0 or amount>9000000000 or amount<>round(amount,3) or
     commission<0 or commission>9000000000000 or commission<>trunc(commission) then
   raise exception 'Số tiền hoặc hoa hồng không hợp lệ; cần số đồng nguyên.' using errcode='22023';
  end if;
  if not has_commission and commission<>0 then
   raise exception 'Chưa lưu được hoa hồng: cần chạy supabase-commission.sql (commission_amount).' using errcode='42703';
  end if;
  normalized := jsonb_build_object('import_id',import_key,'customer_name',btrim(entry->>'customer_name'),
   'item',btrim(entry->>'item'),'amount_k',amount,'commission_amount',commission,
   'payment_method',entry->>'payment_method','delivery_status',entry->>'delivery_status','note',btrim(coalesce(entry->>'note','')));
  all_rows := all_rows || jsonb_build_array(normalized);
 end loop;
 -- Serialize concurrent imports by this member. Every write and receipt belongs
 -- to this RPC's transaction; a conflict/error rolls back the complete request.
 perform pg_catalog.pg_advisory_xact_lock(719511,pg_catalog.hashtext(actor::text));
 for entry in select value from jsonb_array_elements(all_rows) loop
  import_key := (entry->>'import_id')::uuid;
  select * into receipt from order_import_private.receipts where created_by=actor and import_id=import_key;
  if found then
   if receipt.request_data<>entry then
    raise exception 'Mã đơn nháp đã được lưu với nội dung khác. Hãy đối chiếu danh sách.' using errcode='P0002';
   end if;
   result_rows := result_rows || jsonb_build_array(receipt.response_data);
   continue;
  end if;
  if has_commission then
   insert into public.orders as o (customer_name,item,amount_k,commission_amount,payment_method,delivery_status,note,created_by)
   values(entry->>'customer_name',entry->>'item',(entry->>'amount_k')::numeric,(entry->>'commission_amount')::numeric,
    entry->>'payment_method',entry->>'delivery_status',entry->>'note',actor)
   returning to_jsonb(o) into saved;
  else
   insert into public.orders as o (customer_name,item,amount_k,payment_method,delivery_status,note,created_by)
   values(entry->>'customer_name',entry->>'item',(entry->>'amount_k')::numeric,
    entry->>'payment_method',entry->>'delivery_status',entry->>'note',actor)
   returning to_jsonb(o) into saved;
  end if;
  saved := jsonb_build_object('import_id',import_key,'id',saved->'id','customer_name',saved->'customer_name',
   'item',saved->'item','amount_k',saved->'amount_k','commission_amount',coalesce(saved->'commission_amount','0'::jsonb),
   'payment_method',saved->'payment_method','delivery_status',saved->'delivery_status','note',saved->'note',
   'version',saved->'version','created_at',saved->'created_at');
  insert into order_import_private.receipts(created_by,import_id,request_data,response_data) values(actor,import_key,entry,saved);
  result_rows := result_rows || jsonb_build_array(saved);
 end loop;
 return result_rows;
end $$;
revoke all on function order_import_private.import_orders(jsonb) from public,anon;
grant execute on function order_import_private.import_orders(jsonb) to authenticated;

-- The exposed entry point runs as its caller. Only the private implementation
-- has the narrowly scoped privilege needed to protect immutable receipts.
create or replace function public.import_orders(p_orders jsonb) returns jsonb
language sql security invoker set search_path='' as $$
 select order_import_private.import_orders(p_orders);
$$;
revoke all on function public.import_orders(jsonb) from public,anon;
grant execute on function public.import_orders(jsonb) to authenticated;
commit;
