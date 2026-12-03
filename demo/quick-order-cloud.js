/* Demo-only replacement for shared-cloud.js. Never include this file in production pages. */
(() => {
  'use strict';

  const STORAGE_KEY = 'kem-may.quick-order-demo.v1';
  const PAYMENTS = ['Chưa rõ', 'CK', 'COD', 'Tiền mặt', 'Chưa thanh toán'];
  const DELIVERIES = ['Chưa rõ', 'Đã giao', 'Chưa giao', 'Đã hủy'];
  const listeners = new Set();
  let writeQueue = Promise.resolve();
  const copy = value => JSON.parse(JSON.stringify(value));
  const storageError = () => new Error('Chưa lưu được đơn demo. Hãy cho phép trình duyệt lưu dữ liệu hoặc giải phóng dung lượng rồi thử lại.');

  function canonicalRow(value, { existing = false } = {}) {
    if (!value || typeof value !== 'object' || typeof value.id !== 'string' ||
        !value.id.trim() || value.id.length > 200 ||
        typeof value.name !== 'string' || !value.name.trim() || value.name.trim().length > 200 ||
        typeof value.item !== 'string' || !value.item.trim() || value.item.trim().length > 1000 ||
        typeof value.price !== 'number' || !Number.isFinite(value.price) || value.price < 0 || value.price > 9000000000 ||
        !Number.isSafeInteger(value.commission ?? 0) || (value.commission ?? 0) < 0 || (value.commission ?? 0) > 9000000000000 ||
        !PAYMENTS.includes(value.pay) || !DELIVERIES.includes(value.del) ||
        (value.note !== undefined && (typeof value.note !== 'string' || value.note.length > 2000))) {
      throw new Error('Đơn demo chưa hợp lệ. Hãy kiểm tra tên khách, sản phẩm, số tiền và trạng thái.');
    }
    const amount = value.price * 1000;
    if (!Number.isSafeInteger(Math.round(amount)) || Math.abs(amount - Math.round(amount)) > 0.001) {
      throw new Error('Số tiền cần là số đồng nguyên.');
    }
    const version = value.version ?? 1;
    if (!Number.isSafeInteger(version) || version < 1) throw new Error('Phiên bản đơn demo không hợp lệ.');
    const createdAt = value.createdAt || (!existing ? new Date().toISOString() : null);
    if (!createdAt || !Number.isFinite(Date.parse(createdAt))) throw new Error('Ngày tạo đơn demo không hợp lệ.');
    return {
      id: value.id,
      name: value.name.trim(),
      item: value.item.trim(),
      price: Math.round(amount) / 1000,
      commission: value.commission ?? 0,
      pay: value.pay,
      del: value.del,
      note: value.note || '',
      version,
      createdAt
    };
  }

  function readRows() {
    let raw;
    try { raw = window.localStorage.getItem(STORAGE_KEY); }
    catch { throw storageError(); }
    if (raw === null) return [];
    try {
      const data = JSON.parse(raw);
      if (!data || data.schema !== 1 || !Array.isArray(data.orders)) throw new Error('schema');
      const rows = data.orders.map(row => canonicalRow(row, { existing: true }));
      if (new Set(rows.map(row => row.id)).size !== rows.length) throw new Error('duplicate');
      return rows;
    } catch {
      throw new Error('Dữ liệu demo trên trình duyệt này không đọc được. Dùng “Xóa đơn demo” để bắt đầu lại.');
    }
  }

  function emitChange() {
    for (const listener of listeners) {
      try { listener(); } catch { /* A view error must not change a committed save. */ }
    }
    if (typeof window.CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('quick-order-demo-change'));
    }
  }

  function writeRows(rows) {
    try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ schema: 1, orders: rows })); }
    catch { throw storageError(); }
    emitChange();
  }

  function mutate(operation) {
    const execute = () => operation(readRows());
    const run = () => window.navigator?.locks?.request
      ? window.navigator.locks.request(STORAGE_KEY, execute)
      : execute();
    const result = writeQueue.then(run, run);
    writeQueue = result.catch(() => {});
    return result;
  }

  const equivalent = (a, b) => ['name', 'item', 'price', 'commission', 'pay', 'del', 'note']
    .every(key => a[key] === b[key]);

  async function importOrders(values) {
    if (!Array.isArray(values) || !values.length || values.length > 100) {
      throw new Error('Mỗi lượt cần từ 1 đến 100 đơn demo.');
    }
    const incoming = values.map(value => canonicalRow(value));
    if (new Set(incoming.map(row => row.id)).size !== incoming.length) {
      throw new Error('Có mã đơn bị lặp trong lượt thêm. Hãy quét lại danh sách.');
    }
    return mutate(rows => {
      const byId = new Map(rows.map(row => [row.id, row]));
      let changed = false;
      for (const row of incoming) {
        const existing = byId.get(row.id);
        if (existing && !equivalent(existing, row)) {
          throw new Error('Một đơn trong lượt này đã được lưu với nội dung khác. Hãy mở danh sách demo để đối chiếu.');
        }
        if (!existing) { byId.set(row.id, row); changed = true; }
      }
      if (changed) writeRows([...byId.values()]);
      return copy(incoming.map(row => byId.get(row.id)));
    });
  }

  async function resetOrders() {
    const result = writeQueue.then(() => {
      try { window.localStorage.removeItem(STORAGE_KEY); } catch { throw storageError(); }
      emitChange();
    });
    writeQueue = result.catch(() => {});
    return result;
  }

  window.QuickOrderDemo = Object.freeze({
    isDemo: true,
    storageKey: STORAGE_KEY,
    importOrders,
    listOrders: async () => copy(readRows()),
    resetOrders
  });

  window.createOrdersCloud = function () {
    const user = Object.freeze({ id: 'kem-may-local-demo', email: 'demo@kem-may.local' });
    const session = { user };
    const unavailable = async () => ({ error: new Error('Chức năng tài khoản thật không dùng trong bản demo.') });
    return {
      isDemo: true,
      client: {
        auth: {
          getSession: async () => ({ data: { session }, error: null }),
          onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
          signInWithPassword: unavailable,
          signOut: unavailable,
          updateUser: unavailable
        },
        channel() {
          let callback = () => {};
          const channel = {
            on(_kind, _filter, listener) { callback = listener; return channel; },
            subscribe() { listeners.add(callback); return channel; },
            unsubscribe() { listeners.delete(callback); }
          };
          return channel;
        },
        removeChannel(channel) { channel?.unsubscribe(); },
        functions: { invoke: unavailable }
      },
      member: async () => ({ user_id: user.id, role: 'member' }),
      list: async () => copy(readRows()),
      history: async () => [],
      commissionHistory: async () => [],
      async insert(value) {
        const id = window.crypto.randomUUID();
        const saved = await importOrders([{ ...value, id, version: 1, createdAt: new Date().toISOString() }]);
        return saved[0];
      },
      async update(value, version) {
        return mutate(rows => {
          const index = rows.findIndex(row => row.id === value.id);
          if (index < 0 || rows[index].version !== version) {
            throw new Error('Đơn demo đã thay đổi hoặc bị xóa. Hãy tải lại danh sách.');
          }
          const saved = canonicalRow({ ...value, version: version + 1, createdAt: rows[index].createdAt });
          rows[index] = saved;
          writeRows(rows);
          return copy(saved);
        });
      },
      async remove(value) {
        return mutate(rows => {
          const row = rows.find(row => row.id === value.id);
          if (!row || row.version !== value.version) {
            throw new Error('Đơn demo đã thay đổi hoặc bị xóa. Hãy tải lại danh sách.');
          }
          writeRows(rows.filter(row => row.id !== value.id));
        });
      }
    };
  };

  window.addEventListener('storage', event => {
    if (event.key === STORAGE_KEY || event.key === null) emitChange();
  });

  function showBanner() {
    if (!document.body || document.getElementById('quickOrderDemoBanner')) return;
    document.body.dataset.quickOrderDemo = 'true';
    const banner = document.createElement('aside');
    banner.id = 'quickOrderDemoBanner';
    banner.setAttribute('aria-label', 'Bản demo');
    banner.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;justify-content:center;padding:10px 16px;background:#eaf5ef;border-bottom:1px solid #cce3d7;color:#315f4d;font:14px/1.5 system-ui;';
    const message = document.createElement('span');
    message.textContent = 'Bản demo · Đơn chỉ lưu trên trình duyệt này';
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.textContent = 'Xóa đơn demo';
    reset.className = 'secondary';
    reset.style.cssText = 'min-height:36px;padding:6px 11px;font-size:13px;background:transparent;border-color:#b5d4c4;color:#315f4d;';
    reset.addEventListener('click', async () => {
      if (!window.confirm('Xóa tất cả đơn đã lưu trong bản demo trên trình duyệt này?')) return;
      reset.disabled = true;
      try { await resetOrders(); window.location.assign('order.html'); }
      catch (error) { message.textContent = error.message; reset.disabled = false; }
    });
    banner.append(message, reset);
    document.body.prepend(banner);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', showBanner, { once: true });
  else showBanner();
})();
