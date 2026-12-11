/* Uses the vendored Supabase SDK. Never use a service_role/secret key here. */
window.createOrdersCloud = function (url, publicKey) {
  if (!window.supabase) throw new Error('Không tải được thư viện đăng nhập. Vui lòng tải lại trang.');
  const client = window.supabase.createClient(url, publicKey);
  const baseColumns = 'id,customer_name,item,amount_k,payment_method,delivery_status,note,version,created_at';
  let commissionAvailable = null;
  const schemaError = error => ['42703','PGRST204'].includes(error?.code) && /commission_amount/i.test(error?.message||'');
  const commissionError = () => new Error('Chưa lưu được hoa hồng: chủ cửa hàng cần chạy tệp supabase-commission.sql trong Supabase rồi tải lại danh sách. Nội dung nhập vẫn được giữ.');
  const columns = () => baseColumns + (commissionAvailable===false?'':',commission_amount');
  const toApp = r => ({id:r.id,name:r.customer_name,item:r.item,price:Number(r.amount_k),commission:Number(r.commission_amount??0),createdAt:r.created_at||null,pay:r.payment_method,del:r.delivery_status,note:r.note||'',version:r.version});
  const toRow = o => {
    const row={customer_name:o.name,item:o.item,amount_k:o.price,payment_method:o.pay,delivery_status:o.del,note:o.note||''};
    const commission=o.commission??0;
    if(commissionAvailable===false){if(commission!==0)throw commissionError();}
    else row.commission_amount=commission;
    return row;
  };
  const importFailure = (message, safeToEdit = false, code = '') => Object.assign(new Error(message), {safeToEdit, code});
  const importUuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
  function importRow(order) {
    const commission = order?.commission ?? 0, note = order?.note ?? '';
    if (!order || !importUuid(order.importId) || typeof order.name !== 'string' || !order.name.trim() || order.name.trim().length > 200 ||
        typeof order.item !== 'string' || !order.item.trim() || order.item.trim().length > 1000 ||
        typeof order.price !== 'number' || !Number.isFinite(order.price) || order.price < 0 || order.price > 9000000000 || Math.round(order.price * 1000) / 1000 !== order.price ||
        !Number.isSafeInteger(commission) || commission < 0 || commission > 9000000000000 ||
        !['Chưa rõ','CK','COD','Tiền mặt','Chưa thanh toán'].includes(order.pay) || !['Chưa rõ','Đã giao','Chưa giao','Đã hủy'].includes(order.del) ||
        typeof note !== 'string' || note.trim().length > 2000) {
      throw importFailure('Đơn chưa hợp lệ. Hãy kiểm tra tên khách, sản phẩm, số tiền, hoa hồng và trạng thái.', true, 'IMPORT_INVALID');
    }
    if (commissionAvailable === false && commission !== 0) throw importFailure(commissionError().message, true, 'IMPORT_COMMISSION');
    return {import_id:order.importId.toLowerCase(),customer_name:order.name.trim(),item:order.item.trim(),amount_k:order.price,commission_amount:commission,payment_method:order.pay,delivery_status:order.del,note:note.trim()};
  }
  function importError(error) {
    const code = String(error?.code || '');
    if (['PGRST202','42883'].includes(code) && /import_orders/i.test(error?.message || '')) {
      return importFailure('Chưa bật Thêm Đơn Nhanh trên máy chủ. Chủ cửa hàng cần chạy tệp supabase-quick-order-import.sql trong Supabase. Nội dung nhập vẫn được giữ.', true, code);
    }
    if (schemaError(error)) return importFailure(commissionError().message, true, code);
    if (code === 'P0002') return importFailure('Một đơn trong lượt này đã được lưu với nội dung khác. Giữ nguyên bản nháp và đối chiếu danh sách trước khi nhập lại.', false, code);
    // Only a definite rejection proves THIS attempt did not commit. Once a previous
    // attempt lost its response, callers must retain that snapshot until replay succeeds.
    const definite = /^(?:22|23|28|42|44)[0-9A-Z]{3}$/.test(code) || code === 'P0001' ||
      ['PGRST100','PGRST102','PGRST202','PGRST204','PGRST301','PGRST302'].includes(code);
    return importFailure(definite ? (error?.message || 'Máy chủ đã từ chối lượt thêm đơn. Nội dung vẫn được giữ.') :
      'Chưa xác nhận được kết quả lưu. Giữ nguyên các đơn và bấm Thử lại; hệ thống sẽ kiểm tra lượt đã lưu để tránh thêm trùng.', definite, code);
  }
  function check(result) { if (result.error) {if(schemaError(result.error))throw commissionError();throw result.error;} return result.data; }
  return {
    client,
    async member() { const data=check(await client.from('order_members').select('user_id,role').maybeSingle()); if(!data)throw new Error('Tài khoản chưa được cấp quyền quản lý đơn. Vui lòng liên hệ chủ cửa hàng.'); return data; },
    async list() {
      // Probe each refresh so applying the migration activates the field without signing out.
      // Count once, then download the remaining pages with bounded concurrency.
      // Preserve the full dataset: filtering, totals and CSV need every order.
      const pageSize=500;let useCommission=true;
      const fetchPage=(start,withCommission,withCount=false)=>
        client.from('orders')
          .select(baseColumns+(withCommission?',commission_amount':''),withCount?{count:'exact'}:{})
          .order('created_at',{ascending:false}).order('id',{ascending:false})
          .range(start,start+pageSize-1);
      let first=await fetchPage(0,true,true);
      if(first.error&&schemaError(first.error)){useCommission=false;first=await fetchPage(0,false,true);}
      const firstBatch=check(first);
      const rows=[...firstBatch];
      const count=first.count;
      if(Number.isSafeInteger(count)&&count>=0){
        const starts=[];
        for(let start=pageSize;start<count;start+=pageSize)starts.push(start);
        // At most four outstanding network requests, avoiding a request storm.
        for(let index=0;index<starts.length;index+=4){
          const batches=await Promise.all(starts.slice(index,index+4).map(async start=>
            check(await fetchPage(start,useCommission))));
          for(const batch of batches)rows.push(...batch);
        }
      }else{
        // Fallback if a proxy/server omits the count header.
        for(let start=pageSize;rows.length===start;start+=pageSize){
          const batch=check(await fetchPage(start,useCommission));rows.push(...batch);
          if(batch.length<pageSize)break;
        }
      }
      commissionAvailable=useCommission;
      return rows.map(toApp);
    },
    async history(start=0,limit=20) { return check(await client.from('order_history').select('id,order_id,action,actor_email,recorded_at,before_data,after_data').order('id',{ascending:false}).range(start,start+limit-1)); },
    async commissionHistory() {
      const rows=[];
      for(let start=0;;start+=500){
        const batch=check(await client.from('order_history').select('id,order_id,action,recorded_at,before_data,after_data').order('id',{ascending:false}).range(start,start+499));
        rows.push(...batch);
        if(batch.length<500)break;
      }
      return rows;
    },
    async insert(order) { return toApp(check(await client.from('orders').insert(toRow(order)).select(columns()).single())); },
    async importOrders(orders) {
      if (!Array.isArray(orders) || orders.length < 1 || orders.length > 100) throw importFailure('Mỗi lượt cần từ 1 đến 100 đơn.', true, 'IMPORT_INVALID');
      const rows = orders.map(importRow);
      if (new Set(rows.map(row => row.import_id)).size !== rows.length) throw importFailure('Mã đơn nháp bị trùng. Hãy quét lại danh sách trước khi thêm.', true, 'IMPORT_INVALID');
      let result, timer;
      const controller = new AbortController();
      try {
        let request = client.rpc('import_orders', {p_orders:rows});
        if (typeof request?.abortSignal === 'function') request = request.abortSignal(controller.signal);
        // A timeout is an unknown outcome: the transaction may already have
        // committed. Keep the exact UUIDs/payload and reconcile through replay.
        result = await Promise.race([Promise.resolve(request),new Promise((_,reject) => {
          timer = setTimeout(() => {controller.abort();reject(importFailure('Hết thời gian chờ xác nhận lưu.',false,'IMPORT_TIMEOUT'));},25000);
        })]);
      }
      catch (error) { throw importError(error); }
      finally {clearTimeout(timer);}
      if (result?.error) throw importError(result.error);
      const data = result?.data;
      const invalid = () => importFailure('Máy chủ chưa trả đủ kết quả lưu. Giữ nguyên các đơn và bấm Thử lại để đối chiếu, tránh thêm trùng.', false, 'IMPORT_UNCONFIRMED');
      if (!Array.isArray(data) || data.length !== rows.length) throw invalid();
      const expected = new Map(rows.map(row => [row.import_id,row])), saved = new Map(), ids = new Set();
      for (const row of data) {
        const source = row && expected.get(row.import_id);
        if (!source || saved.has(row.import_id) || !Number.isSafeInteger(row.id) || row.id < 1 || ids.has(row.id) ||
            !Number.isSafeInteger(row.version) || row.version < 1 || typeof row.created_at !== 'string' || !Number.isFinite(Date.parse(row.created_at)) ||
            ['customer_name','item','payment_method','delivery_status','note'].some(key => row[key] !== source[key]) ||
            !['string','number'].includes(typeof row.amount_k) || row.amount_k === '' || Number(row.amount_k) !== source.amount_k ||
            !['string','number'].includes(typeof row.commission_amount) || row.commission_amount === '' || Number(row.commission_amount) !== source.commission_amount) throw invalid();
        saved.set(row.import_id, {...toApp(row),importId:row.import_id}); ids.add(row.id);
      }
      return rows.map(row => saved.get(row.import_id));
    },
    async update(order, version) { const data=check(await client.from('orders').update(toRow(order)).eq('id',order.id).eq('version',version).select(columns())); if(data.length!==1)throw new Error('Đơn đã được người khác sửa hoặc xóa. Nội dung nhập vẫn được giữ; hãy tải lại danh sách và mở lại đơn để đối chiếu.'); return toApp(data[0]); },
    async remove(order) { const data=check(await client.from('orders').delete().eq('id',order.id).eq('version',order.version).select('id')); if(data.length!==1)throw new Error('Đơn đã thay đổi hoặc bị xóa. Hãy tải lại danh sách trước khi thử lại.'); },
  };
};

