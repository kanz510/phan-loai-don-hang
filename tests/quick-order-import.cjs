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

function boot({ storage = new Map(), aliasStorage = new Map(), fetchAI, importRows, parse = parser.parse, demo = false } = {}) {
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
  window.QuickOrderParser = { ...parser, parse }; window.QuickOrderFlow = flow;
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

function choose(app, card, checked = true) {
  const input = card.querySelector('[data-qo-select]');
  input.checked = checked;
  input.dispatchEvent(new app.window.Event('change', { bubbles: true }));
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
  assert.equal(app.byId('quickOrderSelected').textContent, 'Đã chọn 1/2 đơn');
  const ai = app.document.querySelectorAll('.qo-card')[1];
  assert.ok(ai.querySelector('.qo-source').hasAttribute('open'));
  assert.equal(ai.querySelector('[data-qo-select]').checked, false);
  app.click('quickOrderSelect'); app.click('quickOrderSelect');
  assert.equal(ai.querySelector('[data-qo-select]').checked, false);
  app.click('quickOrderSelectReview');
  assert.equal(app.byId('quickOrderSelected').textContent, 'Đã chọn 2/2 đơn');
  app.click('quickOrderSave'); await flush();
  assert.equal(app.calls.confirms.length, 1);
  assert.match(app.calls.confirms[0], /Đã chọn 2\/2 đơn/);
  assert.match(app.calls.confirms[0], /1 đơn có cảnh báo \(Hoa\)/);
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
  assert.equal(card.querySelector('[data-qo-select]').checked, false);
  choose(app, card);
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
  assert.equal(app.byId('quickOrderSelected').textContent, 'Đã chọn 0/1 đơn');
  assert.equal(app.byId('quickOrderSave').disabled, true);
  app.click('quickOrderSave'); await flush();
  assert.equal(app.calls.saves.length, 0);
  assert.equal(app.calls.confirms.length, 0);
});

test('AI failure preserves correct local results and leaves unresolved fields editable', async () => {
  const app = boot(); app.paste('Lan\tSon Dior 340k\nHoa lấy kem 225k nha'); await flush();
  assert.equal(app.calls.ai.length, 1);
  assert.equal(app.document.querySelectorAll('.qo-card').length, 2);
  assert.equal(app.byId('quickOrderSelected').textContent, 'Đã chọn 1/2 đơn');
  assert.match(app.byId('quickOrderMessage').textContent, /vẫn được giữ/);
  const field = app.document.querySelectorAll('[data-qo-field="name"]')[1];
  assert.equal(field.closest('fieldset').disabled, false);
  app.input(field.id, 'Hoa');
  assert.equal(app.byId('quickOrderSelected').textContent, 'Đã chọn 1/2 đơn');
  choose(app, field.closest('.qo-card'));
  assert.equal(app.byId('quickOrderSelected').textContent, 'Đã chọn 2/2 đơn');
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
 assert.equal(app.byId('quickOrderSelected').textContent, 'Đã chọn 1/2 đơn');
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
test('V4 shows arithmetic separately and keeps payment details in notes', async () => {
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
  assert.equal(app.byId('quickOrderSelected').textContent, 'Đã chọn 1/1 đơn');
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

const kieu = 'Thu Kiều\n- Son Dior 029 unbox + túi hãng 380k\n- Son Dior 009 fullbox 550k';
const yen = 'Yen Trang IG\n- Son Dior 009 unbox';

test('the two source bundles reach one batch intact, including a nonzero commission and an explicit zero', async () => {
  const app = boot();
  app.paste(kieu + '\n' + yen + ' + túi 380k'); await flush();
  assert.equal(app.calls.ai.length, 0);
  assert.equal(app.byId('quickOrderSelected').textContent, 'Đã chọn 2/2 đơn');
  const commission = app.document.querySelector('[data-qo-field="commissionVnd"]');
  app.input(commission.id, '15');
  assert.match(app.byId('quickOrderCommission').textContent, /15\.000/);
  assert.match(app.byId('quickOrderTotal').textContent, /1\.310\.000/);
  assert.match(app.byId('quickOrderRemaining').textContent, /0 chưa chọn · 0 cần xem lại/);
  assert.match(app.byId('quickOrderSaveHint').textContent, /1 đơn đã chọn có hoa hồng 0/);
  app.click('quickOrderSave'); await flush();
  assert.equal(app.calls.confirms.length, 1);
  assert.match(app.calls.confirms[0], /2\/2 đơn\nTổng tiền đơn 1\.310\.000.*\nTổng hoa hồng 15\.000/);
  assert.match(app.calls.confirms[0], /Giữ hoa hồng 0.*1 đơn/);
  assert.equal(app.calls.saves[0][0].note, '');
  assert.deepEqual(app.calls.saves[0].map(r => [r.name, r.item, r.price, r.commission]), [
    ['Thu Kiều', 'Son Dior 029 unbox + túi hãng + Son Dior 009 fullbox', 930, 15000],
    ['Yen Trang IG', 'Son Dior 009 unbox + túi', 380, 0]
  ]);
});

test('unpriced accessories and mismatched totals cannot be selected with a batch button or a synthetic change', async () => {
  const app = boot();
  app.paste(yen + ' 340k + túi\n' + kieu + '\nTổng 380k'); await flush();
  const cards = app.document.querySelectorAll('.qo-card');
  assert.equal(cards.length, 2);
  for (const card of cards) {
    assert.equal(card.querySelector('[data-qo-field="amountVnd"]').value, '');
    assert.equal(card.querySelector('[data-qo-select]').disabled, true);
    assert.ok(card.querySelector('.qo-source').hasAttribute('open'));
    choose(app, card);
  }
  app.click('quickOrderSelect'); app.click('quickOrderSelectReview'); app.click('quickOrderSave'); await flush();
  assert.equal(app.calls.confirms.length, 0);
  assert.equal(app.calls.saves.length, 0);
  app.input(cards[0].querySelector('[data-qo-field="amountVnd"]').id, '380');
  assert.equal(cards[0].querySelector('[data-qo-select]').checked, false);
  choose(app, cards[0]);
  app.click('quickOrderSave'); await flush();
  assert.equal(app.calls.saves[0].length, 1);
  assert.equal(app.calls.saves[0][0].price, 380);
  assert.match(app.calls.confirms[0], /Còn 1 đơn chưa lưu/);
  assert.equal(app.window.quickOrderState.hasPending(), true);
});

test('editing a bundle to drop an accessory or overwrite its price reopens the source and clears selection', async () => {
  const app = boot();
  app.paste(yen + ' + túi 380k'); await flush();
  const card = app.document.querySelector('.qo-card');
  app.input(card.querySelector('[data-qo-field="item"]').id, 'Son Dior 009 unbox');
  assert.match(card.querySelector('[data-qo-issues]').textContent, /thiếu túi/);
  assert.equal(card.querySelector('[data-qo-select]').checked, false);
  assert.equal(card.querySelector('.qo-detail').hidden, false);
  assert.ok(card.querySelector('.qo-source').hasAttribute('open'));
  choose(app, card);
  app.input(card.querySelector('[data-qo-field="amountVnd"]').id, '340');
  assert.equal(card.querySelector('[data-qo-select]').checked, false);
  assert.match(card.querySelector('[data-qo-issues]').textContent, /380\.000/);
  app.click('quickOrderSave'); await flush();
  assert.equal(app.calls.saves.length, 0);
});

test('one explicit opt-in can select multiple complete AI drafts, then one OK saves the whole batch', async () => {
  const app = boot({ fetchAI: aiResponse });
  app.paste('Lan\tSon 340k\nHoa lấy kem 225k nha\nHoa lấy kem 225k nhé'); await flush();
  assert.equal(app.byId('quickOrderSelected').textContent, 'Đã chọn 1/3 đơn');
  assert.match(app.byId('quickOrderSelectReview').textContent, /2 đơn có cảnh báo/);
  app.click('quickOrderSelectReview');
  assert.equal(app.byId('quickOrderSelected').textContent, 'Đã chọn 3/3 đơn');
  assert.equal(app.calls.confirms.length, 0);
  app.click('quickOrderSave'); await flush();
  assert.equal(app.calls.confirms.length, 1);
  assert.match(app.calls.confirms[0], /2 đơn có cảnh báo/);
  assert.equal(app.calls.saves[0].length, 3);
});

test('AI omissions and the 21st segment remain on screen across cancellation and partial saves', async () => {
  const app = boot({fetchAI: request => ({ok: true, json: async () => ({
    segments: request.body.segments.map(s => ({id: s.id, drafts: [], remainingText: s.sourceText}))
  })})});
  const unknown = Array.from({length: 21}, (_, i) => 'Khách ' + (i + 1) + '\tSon chưa rõ giá');
  app.paste(['Lan\tSon 340k', 'Mai\tKem 550k', ...unknown].join('\n')); await flush();
  assert.equal(app.calls.ai.length, 1);
  assert.equal(app.calls.ai[0].body.segments.length, 20);
  const cards = app.document.querySelectorAll('.qo-card');
  assert.equal(cards.length, 23);
  assert.match(cards[2].textContent, /chưa xử lý đủ/);
  assert.match(cards[22].textContent, /đã đủ 20 đoạn/);
  assert.equal(cards[22].querySelector('.qo-source pre').textContent, unknown[20]);
  choose(app, cards[1], false);
  app.input(cards[0].querySelector('[data-qo-field="commissionVnd"]').id, '15');
  app.input(cards[1].querySelector('[data-qo-field="commissionVnd"]').id, '25');
  assert.equal(app.byId('quickOrderSelected').textContent, 'Đã chọn 1/23 đơn');
  assert.match(app.byId('quickOrderRemaining').textContent, /22 chưa chọn · 21 cần xem lại · 21 chưa xử lý/);
  app.ctx.confirm = text => { app.calls.confirms.push(text); return app.calls.confirms.length > 1; };
  app.click('quickOrderSave'); await flush();
  assert.equal(app.calls.saves.length, 0);
  assert.match(app.calls.confirms[0], /1\/23 đơn\nTổng tiền đơn 340\.000.*\nTổng hoa hồng 15\.000/);
  assert.match(app.calls.confirms[0], /Còn 22 đơn chưa lưu, trong đó 21 chưa xử lý/);
  assert.doesNotMatch(app.calls.confirms[0], /25\.000|40\.000 ₫\n22 chưa chọn|Giữ hoa hồng/);
  app.click('quickOrderSave'); await flush();
  assert.equal(app.calls.saves[0].length, 1);
  assert.equal(app.calls.saves[0][0].commission, 15000);
  assert.match(app.byId('quickOrderSuccess').textContent, /Còn 22 đơn chưa lưu/);
  assert.equal(app.document.querySelectorAll('.qo-card.needs-review').length, 21);
  assert.equal(app.window.quickOrderState.hasPending(), true);
  app.click('quickOrderSelect'); app.click('quickOrderSave'); await flush();
  assert.deepEqual(app.calls.saves[1].map(r => r.name), ['Mai']);
  assert.match(app.calls.confirms.at(-1), /Đã lưu 1/);
  assert.match(app.calls.confirms.at(-1), /Tổng hoa hồng 25\.000/);
  assert.match(app.calls.confirms.at(-1), /Còn 21 đơn chưa lưu/);
});

test('a failed or partial response leaves incomplete originals visible and outside bulk selection', async () => {
  for (const fetchAI of [undefined, request => ({ ok: true, json: async () => ({ segments: [] }) }),
    request => ({ok: true, json: async () => ({segments: request.body.segments.map(segment => ({
      id: segment.id, remainingText: 'chưa rõ', drafts: []
    }))})})]) {
    const app = boot({ fetchAI });
    app.paste('Lan\tSon 340k\nHoa lấy kem 225k nha'); await flush();
    const card = app.document.querySelectorAll('.qo-card')[1];
    assert.equal(card.querySelector('[data-qo-badge]').textContent, 'Chưa xử lý');
    assert.equal(card.querySelector('.qo-source pre').textContent, 'Hoa lấy kem 225k nha');
    app.click('quickOrderSelectReview'); app.click('quickOrderSave'); await flush();
    assert.match(app.calls.confirms[0], /Còn 1 đơn chưa lưu, trong đó 1 chưa xử lý/);
    assert.deepEqual(app.calls.saves[0].map(r => r.name), ['Lan']);
  }
});

test('a partial save retry keeps the selected import IDs, pending warnings and exact commission after reload', async () => {
  const storage = new Map();
  const app = boot({ storage, importRows: async () => { throw new Error('network'); } });
  app.paste(kieu + '\n' + yen + ' 340k + túi'); await flush();
  app.input(app.document.querySelector('[data-qo-field="commissionVnd"]').id, '15');
  app.click('quickOrderSave'); await flush();
  const next = boot({ storage });
  assert.match(next.byId('quickOrderSelected').textContent, /1\/2/);
  assert.match(next.byId('quickOrderCommission').textContent, /15\.000/);
  next.click('quickOrderSave'); await flush();
  assert.deepEqual(next.calls.saves[0], app.calls.saves[0]);
  assert.equal(next.calls.saves[0].length, 1);
  assert.equal(next.calls.confirms.length, 0);
  assert.equal(next.window.quickOrderState.hasPending(), true);
  assert.equal(next.document.querySelector('.qo-card.needs-review .qo-source pre').textContent, yen + ' 340k + túi');
});

test('neither initial selection nor select-valid includes a structural warning, even with populated fields', async () => {
  const warnings = ['unparsed_text', 'multiple_money', 'ambiguous_price_scope', 'unaccounted_money', 'total_mismatch', 'ai_review'];
  const app = boot({ demo: true, parse: text => {
    const { drafts } = parser.parse(text);
    warnings.forEach((code, index) => drafts[index].issues.push({ code, message: 'Kiểm tra ' + code }));
    return { drafts };
  }});
  app.paste(Array.from({ length: warnings.length + 1 }, (_, i) => 'Khách ' + i + '\tSon 100k').join('\n')); await flush();
  app.click('quickOrderSelect'); app.click('quickOrderSelect');
  const cards = [...app.document.querySelectorAll('.qo-card')];
  for (const card of cards.slice(0, -1)) {
    assert.equal(card.querySelector('[data-qo-select]').checked, false);
    assert.ok(card.querySelector('.qo-source').hasAttribute('open'));
  }
  assert.equal(cards.at(-1).querySelector('[data-qo-select]').checked, true);
  app.click('quickOrderSave'); await flush();
  assert.equal(app.calls.confirms.length, 1);
  assert.match(app.calls.confirms[0], /6 chưa chọn · 6 cần xem lại/);
  assert.equal(app.calls.saves[0].length, 1);
});
