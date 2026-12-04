/* DOM tests use mocked Auth/PostgREST/AI only; no network or production writes. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');
const { parseHTML } = require('linkedom');
const parser = require('../quick-order-parser.js');
const flow = require('../quick-order-flow.js');
const source = fs.readFileSync(path.join(__dirname, '../quick-order-import.js'), 'utf8');
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); await new Promise(resolve => setImmediate(resolve)); };

function boot({ storage = new Map(), aliasStorage = new Map(), fetchAI, importRows, demo = false } = {}) {
  const { window, document } = parseHTML('<!doctype html><html><body><section id="editor"><h3 id="formTitle">Thêm đơn mới</h3><span id="formMode">Đơn mới</span><p id="dialogNotice"></p><form id="orderForm"></form></section></body></html>');
  // Linkedom has no visual layout and its select.value setter is browser-only.
  window.HTMLElement.prototype.scrollIntoView = function () {};
  window.HTMLElement.prototype.focus = function () {};
  Object.defineProperty(window.HTMLSelectElement.prototype, 'value', {
    configurable: true,
    get() { return this.querySelector('option[selected]')?.value || this.firstElementChild?.value || ''; },
    set(value) { for (const option of this.querySelectorAll('option')) { if (option.value === value) option.setAttribute('selected', ''); else option.removeAttribute('selected'); } }
  });
  const calls = { ai: [], saves: [], confirms: [] };
  const ctx = {
    window, document, location: { search: '' }, navigator: {}, crypto: { randomUUID },
    Option: function (text, value) { const option = document.createElement('option'); option.textContent = text; option.value = value; return option; },
    URLSearchParams, Intl, Date, AbortController, DOMException, setTimeout, clearTimeout,
    confirm: prompt => { calls.confirms.push(prompt); return true; }, authorized: true, dataLoaded: true, activeUser: { id: 'account-one' }, authEpoch: 1,
    busy: false, orders: [], SUPABASE_URL: 'https://example.test', SUPABASE_ANON_KEY: 'public',
    localStorage: { getItem: key => aliasStorage.get(key) || null, setItem: (key, value) => aliasStorage.set(key, value) },
    sessionStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    refreshOrders: async () => {},
    fetch: async (url, options) => { calls.ai.push({ url, body: JSON.parse(options.body), signal: options.signal }); return fetchAI ? fetchAI(calls.ai.at(-1)) : { ok: false, status: 503, json: async () => ({ error: 'AI tạm gián đoạn' }) }; }
  };
  ctx.cloud = {
    client: { auth: { getSession: async () => ({ data: { session: { user: { id: ctx.activeUser.id }, access_token: 'session-token' } } }) } },
    importOrders: async rows => { calls.saves.push(JSON.parse(JSON.stringify(rows))); return importRows ? importRows(rows, calls.saves.length) : rows.map((row, index) => ({ ...row, id: index + 1 })); }
  };
  ctx.setBusy = value => { ctx.busy = value; };
  window.QuickOrderParser = parser; window.QuickOrderFlow = flow;
  if (demo) { ctx.cloud.isDemo = true; window.QuickOrderDemo = { isDemo: true, importOrders: async rows => { calls.saves.push(rows); return rows; } }; }
  vm.createContext(ctx); vm.runInContext(source, ctx, { filename: 'quick-order-import.js' });
  const byId = id => document.getElementById(id);
  const click = id => byId(id).dispatchEvent(new window.Event('click', { bubbles: true }));
  const input = (id, value) => { byId(id).value = value; byId(id).dispatchEvent(new window.Event('input', { bubbles: true })); };
  const paste = text => { click('quickOrderOpen'); input('quickOrderText', text); click('quickOrderScan'); };
  return { window, document, ctx, calls, byId, click, input, paste, storage };
}

function aiResponse(request) {
  return { ok: true, json: async () => ({ segments: request.body.segments.map(segment => ({ id: segment.id, remainingText: '', drafts: [{
    sourceText: segment.sourceText, name: 'Hoa', item: 'kem', amountVnd: 225000, candidateAmountVnd: 225000,
    priceBasis: 'total', pay: 'Chưa rõ', del: 'Chưa rõ', note: '', issues: [{ code: 'ai_review', message: 'Review' }]
  }] })) }) };
}

test('approved sample stays local, removes product markers/parentheses and saves all five real rows once', async () => {
  const app = boot();
  app.paste(`Bảo Ngọc\t- Kem dưỡng EM 30ml 225K ( SHIP COD - ĐÃ ĐẶT HÀNG )
Trúc ( Thread naautuu_nt )\t- Son Dior 029 unbox 340k ( SHIP COD - ĐÃ ĐẶT HÀNG )
Phuong Thao IG\t- Son Dior 029 fullbox + túi 590k ( SHIP COD - ĐÃ ĐẶT HÀNG )
Đoàn Lâm Anh ( Thread lamanhdoan )\t- Son dior 024 unbox 340k ( SHIP COD - ĐÃ ĐẶT HÀNG )
Diệu Linh ( Fb Lingg Dieu )\t- Son Dior 009 fullbox 550k ( SHIP COD - ĐÃ ĐẶT HÀNG )`); await flush();
  assert.equal(app.calls.ai.length, 0);
  assert.equal(app.document.querySelectorAll('.qo-card').length, 5);
  assert.equal(app.byId('quickOrderSave').disabled, false);
  assert.match(app.byId('quickOrderTotal').textContent, /2\.045\.000/);
  assert.equal(app.document.querySelectorAll('[data-qo-field="quantity"]').length, 0);
  app.click('quickOrderSave'); app.click('quickOrderSave'); await flush();
  assert.equal(app.calls.saves.length, 1);
  assert.equal(app.calls.saves[0].length, 5);
  assert.equal(app.calls.saves[0][0].item, 'Kem dưỡng EM 30ml');
  assert.equal(app.calls.saves[0][1].name, 'Trúc');
  assert.equal(app.calls.saves[0][1].note, 'Thread naautuu_nt\nSHIP COD - ĐÃ ĐẶT HÀNG');
  assert.equal(app.calls.saves[0].reduce((sum, row) => sum + row.price, 0), 2045);
  assert.equal(app.window.quickOrderState.hasPending(), false);
  assert.equal(app.storage.size, 0);
});

test('automatic AI receives only the failed paragraph and is confirmed once with the batch', async () => {
  const app = boot({ fetchAI: aiResponse });
  app.paste('Lan\tSon Dior 340k\nHoa lấy kem 225k nha'); await flush();
  assert.equal(app.calls.ai.length, 1);
  assert.equal(app.calls.ai[0].body.action, 'parse_orders');
  assert.deepEqual(app.calls.ai[0].body.segments.map(segment => segment.sourceText), ['Hoa lấy kem 225k nha']);
  assert.equal(app.document.querySelectorAll('.qo-card').length, 2);
  assert.equal(app.document.querySelectorAll('[data-qo-review]').length, 0);
  assert.equal(app.calls.confirms.length, 0);
  assert.equal(app.byId('quickOrderSelected').textContent, 'Đã chọn 2 đơn');
  app.click('quickOrderSave'); await flush();
  assert.equal(app.calls.confirms.length, 1);
  assert.match(app.calls.confirms[0], /Xác nhận đã đọc và kiểm tra 2 đơn/);
  assert.equal(app.calls.saves[0][1].name, 'Hoa');
  assert.equal(app.calls.saves[0][1].price, 225);
});

test('automatic AI keeps verified gross amount and deposit notes, with one confirmation for the batch', async () => {
  const note = '2 × 340.000đ = 680.000đ\nĐã cọc: 200.000đ\nCòn phải thu: 480.000đ\nmai ship COD';
  const app = boot({ fetchAI: request => ({ ok: true, json: async () => ({ segments: request.body.segments.map(segment => ({
    id: segment.id, remainingText: '', drafts: [{ sourceText: segment.sourceText, name: 'Ngọc', item: '2 cây Dior 029',
      amountVnd: 680000, candidateAmountVnd: 680000, priceBasis: 'total', pay: 'COD', del: 'Chưa rõ', note,
      issues: [{ code: 'calculated_total', message: 'Thành tiền được tính từ số lượng và đơn giá trong nội dung gốc.' }] }]
  })) }) }) });
  app.paste('Lan\tSon Dior 340k\nNgọc lấy 2 cây Dior 029, giá 340k/cây, em đã cọc 200k; mai ship COD nhé.'); await flush();
  assert.equal(app.calls.ai.length, 1);
  assert.equal(app.calls.ai[0].body.segments.length, 1);
  assert.equal(app.document.querySelectorAll('.qo-card').length, 2);
  const card = app.document.querySelectorAll('.qo-card')[1];
  assert.equal(card.querySelector('[data-qo-field="amountVnd"]').value, '680');
  assert.equal(card.querySelector('[data-qo-field="note"]').value, note);
  assert.equal(card.querySelector('.qo-detail').hidden, false);
  assert.match(card.querySelector('[data-qo-issues]').textContent, /đơn giá trong nội dung gốc/);
  assert.equal(app.document.querySelectorAll('[data-qo-review]').length, 0);
  assert.equal(app.calls.confirms.length, 0);
  app.click('quickOrderSave'); await flush();
  assert.equal(app.calls.confirms.length, 1);
  assert.equal(app.calls.saves[0][1].price, 680);
  assert.equal(app.calls.saves[0][1].note, note);
});

test('unresolved AI arithmetic stays unselectable even with a candidate price or batch confirmation', async () => {
  const app = boot({ fetchAI: request => ({ ok: true, json: async () => ({ segments: request.body.segments.map(segment => ({
    id: segment.id, remainingText: '', drafts: [{ sourceText: segment.sourceText, name: 'Ngọc', item: 'Dior 029',
      amountVnd: null, candidateAmountVnd: 340000, priceBasis: 'unit', pay: 'COD', del: 'Chưa rõ', note: 'cọc 200k',
      issues: [{ code: 'ambiguous_calculation', message: 'Chưa rõ số lượng để tính thành tiền.' }] }]
  })) }) }) });
  app.paste('Ngọc\tDior 029 340k/cây, cọc 200k, COD'); await flush();
  assert.equal(app.calls.ai.length, 1);
  assert.equal(app.document.querySelector('[data-qo-field="amountVnd"]').value, '');
  assert.match(app.document.querySelector('[data-qo-issues]').textContent, /Chưa rõ số lượng/);
  assert.equal(app.byId('quickOrderSelected').textContent, 'Đã chọn 0 đơn');
  assert.equal(app.byId('quickOrderSave').disabled, true);
  app.click('quickOrderSave'); await flush();
  assert.equal(app.calls.saves.length, 0);
  assert.equal(app.calls.confirms.length, 0);
});

test('AI failure preserves correct local results and leaves unresolved fields editable', async () => {
  const app = boot(); app.paste('Lan\tSon Dior 340k\nHoa lấy kem 225k nha'); await flush();
  assert.equal(app.calls.ai.length, 1);
  assert.equal(app.document.querySelectorAll('.qo-card').length, 2);
  assert.equal(app.byId('quickOrderSelected').textContent, 'Đã chọn 1 đơn');
  assert.match(app.byId('quickOrderMessage').textContent, /vẫn được giữ/);
  const field = app.document.querySelectorAll('[data-qo-field="name"]')[1];
  assert.equal(field.closest('fieldset').disabled, false);
  app.input(field.id, 'Hoa');
  assert.equal(app.byId('quickOrderSelected').textContent, 'Đã chọn 2 đơn');
});

test('session change aborts a scan and a late AI response cannot restore another account drafts', async () => {
  let resolveAI;
  const app = boot({ fetchAI: request => new Promise(resolve => { resolveAI = () => resolve(aiResponse(request)); }) });
  app.paste('Hoa lấy kem 225k nha'); await flush();
  assert.equal(app.window.quickOrderState.isBusy(), true);
  assert.equal(app.byId('quickOrderText').disabled, true);
  app.click('quickOrderScan'); await flush(); assert.equal(app.calls.ai.length, 1);
  app.window.quickOrderState.resetForSession(); app.ctx.authEpoch++; app.ctx.activeUser = { id: 'account-two' };
  assert.equal(app.calls.ai[0].signal.aborted, true);
  resolveAI(); await flush();
  assert.equal(app.document.querySelectorAll('.qo-card').length, 0);
  assert.equal(app.byId('quickOrderText').value, '');
  assert.equal(app.window.quickOrderState.isBusy(), false);
});

test('unknown save result freezes the exact payload and later definite retry rejection cannot unlock it', async () => {
  const app = boot({ importRows: async (rows, attempt) => {
    if (attempt === 1) throw new Error('network connection lost');
    if (attempt === 2) throw Object.assign(new Error('auth expired'), { safeToEdit: true });
    return rows.map((row, index) => ({ importId: row.importId, id: index + 1 }));
  } });
  app.paste('Lan\tSon Dior 340k'); await flush(); app.click('quickOrderSave'); await flush();
  assert.equal(app.window.quickOrderState.isBusy(), true);
  assert.equal(app.byId('quickOrderText').disabled, true);
  assert.equal(app.byId('quickOrderScan').disabled, true);
  assert.equal(app.byId('quickOrderSave').disabled, false);
  assert.equal(app.storage.size, 1);
  assert.equal(app.byId('quickOrderSaveHint').querySelector('a').target, '_blank');
  app.click('quickOrderSave'); await flush();
  assert.equal(app.window.quickOrderState.isBusy(), true);
  app.click('quickOrderSave'); await flush();
  assert.deepEqual(app.calls.saves[0], app.calls.saves[1]);
  assert.deepEqual(app.calls.saves[0], app.calls.saves[2]);
  assert.equal(app.window.quickOrderState.hasPending(), false);
  assert.equal(app.storage.size, 0);
});

test('pending save survives reload, restores only the same account and reconciles the same import IDs', async () => {
  const storage = new Map();
  const first = boot({ storage, importRows: async () => { throw new Error('lost response'); } });
  first.paste('Lan\tSon Dior 340k'); await flush(); first.click('quickOrderSave'); await flush();
  const second = boot({ storage });
  assert.equal(second.byId('quickOrderPanel').hidden, false);
  assert.equal(second.window.quickOrderState.isBusy(), true);
  assert.equal(second.byId('quickOrderSave').disabled, false);
  second.click('quickOrderSave'); await flush();
  assert.deepEqual(second.calls.saves[0], first.calls.saves[0]);
  assert.equal(second.storage.size, 0);
});

test('a first definite save rejection unlocks edits; a malformed success never reports saved', async () => {
  const definite = boot({ importRows: async () => { throw Object.assign(new Error('migration required'), { safeToEdit: true }); } });
  definite.paste('Lan\tSon Dior 340k'); await flush(); definite.click('quickOrderSave'); await flush();
  assert.equal(definite.window.quickOrderState.isBusy(), false);
  assert.equal(definite.byId('quickOrderText').disabled, false);
  assert.equal(definite.storage.size, 0);
  const malformed = boot({ importRows: async () => [] });
  malformed.paste('Lan\tSon Dior 340k'); await flush(); malformed.click('quickOrderSave'); await flush();
  assert.equal(malformed.byId('quickOrderSuccess').hidden, true);
  assert.equal(malformed.window.quickOrderState.isBusy(), true);
});

test('changed source requires a rescan, and a stale save result never changes a new session', async () => {
  let resolveSave;
  const app = boot({ importRows: rows => new Promise(resolve => { resolveSave = () => resolve(rows.map((row, index) => ({ ...row, id: index + 1 }))); }) });
  app.paste('Lan\tSon Dior 340k'); await flush();
  app.input('quickOrderText', 'Lan\tSon Dior 550k');
  assert.equal(app.byId('quickOrderSave').disabled, true);
  app.click('quickOrderSave'); assert.equal(app.calls.saves.length, 0);
  app.click('quickOrderScan'); await flush(); app.click('quickOrderSave'); await flush();
  app.window.quickOrderState.resetForSession(); app.ctx.authEpoch++; app.ctx.activeUser = { id: 'account-two' }; app.ctx.busy = false;
  resolveSave(); await flush();
  assert.equal(app.document.querySelectorAll('.qo-card').length, 0);
  assert.equal(app.byId('quickOrderSuccess').hidden, true);
  assert.equal(app.window.quickOrderState.hasPending(), false);
  assert.equal(app.storage.size, 1); // Original account may safely reconcile its receipt later.
});

test('demo UI stays entirely local and never calls the production save adapter or AI', async () => {
  const app = boot({ demo: true });
  app.paste('Lan\tSon Dior 340k\nHoa lấy kem 225k nha'); await flush();
  assert.equal(app.calls.ai.length, 0);
  app.click('quickOrderSave'); await flush();
  assert.equal(app.calls.saves.length, 1);
  assert.equal(app.calls.saves[0][0].id, app.calls.saves[0][0].importId);
  assert.equal(app.storage.size, 0);
  assert.match(app.byId('quickOrderSuccess').textContent, /bản demo/);
});

 test('clear input disables scan and prevents saving stale results', async () => {
 const app = boot(); app.paste('Lan\tSon Dior 340k'); await flush();
 app.click('quickOrderClear');
 assert.equal(app.byId('quickOrderText').value, '');
 assert.equal(app.byId('quickOrderScan').disabled, true);
 assert.equal(app.byId('quickOrderSave').disabled, true);
 assert.equal(app.byId('quickOrderClear').disabled, true);
 });

 test('canceling batch confirmation never writes and missing prices stay unselectable', async () => {
 const app = boot(); app.paste('Lan\tSon Dior 340k\nHoa\tKem'); await flush();
 assert.equal(app.byId('quickOrderSelected').textContent, 'Đã chọn 1 đơn');
 app.ctx.confirm = prompt => { app.calls.confirms.push(prompt); return false; };
 app.click('quickOrderSave'); await flush();
 assert.equal(app.calls.confirms.length, 1);
 assert.equal(app.calls.saves.length, 0);
 assert.equal(app.byId('quickOrderSave').disabled, false);
 });

test('V4 collapses valid cards and learns only explicitly approved whole-product aliases per account', async () => {
  const aliasStorage = new Map();
  const app = boot({aliasStorage});
  app.paste('Lan\tDior 029 ub 340k'); await flush();
  const card = app.document.querySelector('.qo-card');
  assert.equal(card.querySelector('.qo-detail').hidden, true);
  card.querySelector('[data-qo-toggle]').dispatchEvent(new app.window.Event('click', {bubbles:true}));
  assert.equal(card.querySelector('.qo-detail').hidden, false);
  const field = card.querySelector('[data-qo-field="item"]');
  app.input(field.id, 'Son Dior 029 unbox');
  assert.equal(aliasStorage.size, 0);
  card.querySelector('[data-qo-remember]').dispatchEvent(new app.window.Event('click', {bubbles:true}));
  assert.equal(aliasStorage.size, 1);
  const next = boot({aliasStorage});
  next.paste('Hoa\tDior 029 ub 350k'); await flush();
  assert.equal(next.document.querySelector('[data-qo-field="item"]').value, 'Son Dior 029 unbox');
  assert.equal(next.document.querySelector('[data-qo-field="amountVnd"]').value, '350');
  next.window.quickOrderState.resetForSession(); next.ctx.activeUser = {id:'account-two'};
  next.paste('Hoa\tDior 029 ub 350k'); await flush();
  assert.equal(next.document.querySelector('[data-qo-field="item"]').value, 'Dior 029 ub');
});
test('V4 shows arithmetic in notes and opens warning cards by default', async () => {
  const app = boot();
  app.paste('Ngọc lấy Dior 029 và 009 mỗi cây 340k, thêm túi 50k, cọc 200k, mai ship COD'); await flush();
  assert.equal(app.calls.ai.length, 0);
  assert.equal(app.document.querySelector('.qo-detail').hidden, false);
  assert.match(app.document.querySelector('[data-qo-field="note"]').value, /530\.000đ/);
  assert.match(app.byId('quickOrderTotal').textContent, /730\.000/);
  app.click('quickOrderSave'); await flush();
  assert.equal(app.calls.saves[0][0].price, 730);
});

test('one customer with four bullet products is one quick order and does not call AI', async () => {
  const app = boot();
  app.paste('Nhi Khúc\t- Son Dior 001 unbox 340k\n- Son Romand 08 165k\n- Son Dior 029 unbox 340k\n- Son dưỡng dâu 50k\nTổng 895k'); await flush();
  assert.equal(app.calls.ai.length, 0);
  assert.equal(app.document.querySelectorAll('.qo-card').length, 1);
  assert.equal(app.byId('quickOrderSelected').textContent, 'Đã chọn 1 đơn');
  assert.match(app.byId('quickOrderTotal').textContent, /895\.000/);
  assert.equal(app.document.querySelector('[data-qo-field="name"]').value, 'Nhi Khúc');
  assert.equal(app.document.querySelector('[data-qo-field="item"]').value, 'Son Dior 001 unbox + Son Romand 08 + Son Dior 029 unbox + Son dưỡng dâu');
  assert.equal(app.document.querySelector('[data-qo-field="amountVnd"]').value, '895');
  app.click('quickOrderSave'); await flush();
  assert.equal(app.calls.confirms.length, 1);
  assert.equal(app.calls.saves.length, 1);
  assert.equal(app.calls.saves[0].length, 1);
  assert.equal(app.calls.saves[0][0].price, 895);
});

test('V5 displays full order total rather than outstanding COD and saves one confirmed row', async () => {
  const app=boot(); app.paste("Ngọc Anh lấy 2 son Dior màu 001 và 029 đồng giá 340k/cây, thêm kem chống nắng DBH 1tr300k loại 50ml, son Romand 08 giá 165k, bớt khách 45k, ship 30k, khách đã cọc 500k, phần còn lại COD, hàng đã đặt."); await flush();
  assert.equal(app.calls.ai.length,0);
  assert.equal(app.document.querySelectorAll('.qo-card').length,1);
  assert.match(app.byId('quickOrderTotal').textContent,/2\.130\.000/);
  assert.match(app.document.querySelector('[data-qo-field="note"]').value,/1\.630\.000đ/);
  app.click('quickOrderSave'); await flush();
  assert.equal(app.calls.confirms.length,1);
  assert.equal(app.calls.saves[0].length,1);
  assert.equal(app.calls.saves[0][0].price,2130);
});
