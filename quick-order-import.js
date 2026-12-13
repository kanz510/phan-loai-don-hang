/* Local parsing first; optional AI assistance; reviewed, idempotent batch imports. */
(() => {
  'use strict';
  const editor = document.getElementById('editor');
  const manualForm = document.getElementById('orderForm');
  const parser = window.QuickOrderParser;
  const flow = window.QuickOrderFlow;
  if (!editor || !manualForm || !parser || !flow || new URLSearchParams(location.search).has('id')) return;

  const payments = ['Chưa rõ', 'CK', 'COD', 'Tiền mặt', 'Chưa thanh toán'];
  const deliveries = ['Chưa rõ', 'Đã giao', 'Chưa giao', 'Đã hủy'];
  const money = value => new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND', maximumFractionDigits: 0 }).format(value);
  const normalizeText = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().trim().replace(/\s+/g, ' ');
  const state = { drafts: [], source: '', filter: 'all', saving: false, scanning: false, active: false, cards: new Map(), expanded: new Map(), scanEpoch: 0, controller: null, pendingSave: null, recoveredUser: null };
  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  function amountInput(value) {
    if (!Number.isSafeInteger(value) || value < 0) return '';
    const amount = BigInt(value), decimals = String(amount % 1000n).padStart(3, '0').replace(/0+$/, '');
    return String(amount / 1000n) + (decimals ? '.' + decimals : '');
  }
  function amountValue(value) {
    const text = String(value).trim().replace(',', '.');
    if (!text) return null;
    if (!/^(?:\d+(?:\.\d{1,3})?|\.\d{1,3})$/.test(text)) return NaN;
    const [whole, decimal = ''] = text.split('.');
    const amount = BigInt(whole || '0') * 1000n + BigInt(decimal.padEnd(3, '0'));
    return amount <= 9000000000000n ? Number(amount) : NaN;
  }
  function savedNote(draft) {
    return (draft.note || '').trim();
  }
  function issuesFor(draft, fieldsOnly = false) {
    const issues = parser.validateDraft({ ...draft, reviewed: fieldsOnly });
    if (!fieldsOnly && draft.originalItem?.includes('+') && draft.item !== draft.originalItem) {
      const missing = flow.missingProducts(draft.originalItem, draft.item);
      if (missing.length) issues.push({ code: 'unparsed_text', message: 'Hàng mua có thể thiếu ' + missing.join(', ') + '. Hãy đối chiếu nội dung gốc.' });
    }
    if (!fieldsOnly && Number.isSafeInteger(draft.originalAmountVnd) && draft.amountVnd !== draft.originalAmountVnd) {
      issues.push({ code: 'amount_edited', message: 'Thành tiền đã quét là ' + money(draft.originalAmountVnd) + '. Hãy kiểm tra số mới và phép tính.' });
    }
    if (!Number.isSafeInteger(draft.commissionVnd) || draft.commissionVnd < 0 || draft.commissionVnd > 9000000000000) {
      issues.push({ code: 'invalid_commission', message: 'Hoa hồng cần là số tiền hợp lệ, từ 0 trở lên.' });
    }
    if (draft.name.length > 200) issues.push({ code: 'missing_name', message: 'Tên khách tối đa 200 ký tự.' });
    if (draft.item.length > 1000) issues.push({ code: 'missing_item', message: 'Tên hàng tối đa 1.000 ký tự.' });
    if (savedNote(draft).length > 2000) issues.push({ code: 'invalid_note', message: 'Ghi chú tối đa 2.000 ký tự. Hãy rút gọn trước khi thêm.' });
    return issues;
  }
  // An exact, local sum is informational. Every other warning requires a
  // deliberate selection, and even that cannot override invalid fields.
  function needsReview(draft) { return issuesFor(draft).some(issue => issue.code !== 'calculated_total'); }
  function selectable(draft) { return !draft.saved && draft.priceBasis === 'total' && !issuesFor(draft, true).length; }
  function autoSelectable(draft) { return selectable(draft) && !needsReview(draft); }
  function unprocessed(draft) { return draft.issues.some(issue => issue.code === 'ai_unprocessed' || issue.code === 'ai_skipped'); }
  function isDemo() { return window.QuickOrderDemo?.isDemo === true && typeof cloud !== 'undefined' && cloud?.isDemo === true; }
  function canSave() { return isDemo() || (typeof cloud !== 'undefined' && typeof cloud?.importOrders === 'function' && typeof authorized !== 'undefined' && authorized && typeof dataLoaded !== 'undefined' && dataLoaded); }
  function currentUser() { return typeof activeUser !== 'undefined' ? activeUser?.id || null : null; }
  function sessionEpoch() { return typeof authEpoch === 'undefined' ? 0 : authEpoch; }
  function locked() { return state.saving || state.scanning || !!state.pendingSave; }
  // Only explicitly approved, whole-product aliases, scoped to this account
  // and browser. Never learn names, notes, prices or payment statuses.
  const aliasKey = value => String(value || '').normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('vi');
  function aliasesStorageKey() {
    const id = currentUser() || (isDemo() ? 'demo' : null);
    return id ? 'kem-may.quick-order-aliases.v1:' + id : null;
  }
  function readAliases() {
    try {
      const key = aliasesStorageKey();
      const rows = key && JSON.parse(localStorage.getItem(key) || '[]');
      return Array.isArray(rows) ? rows.filter(row => row && typeof row.from === 'string' && typeof row.to === 'string' && row.from.length <= 160 && row.to.length <= 200).slice(0, 200) : [];
    } catch { return []; }
  }
  function writeAliases(rows) {
    try {
      const key = aliasesStorageKey(); if (!key) return false;
      localStorage.setItem(key, JSON.stringify(rows.slice(0, 200))); return true;
    } catch { return false; }
  }
  function renderAliases() {
    const list = byId('quickOrderAliasList');
    list.replaceChildren();
    const rows = readAliases();
    for (const row of rows) {
      const wrap = element('div', 'qo-alias-row');
      const label = element('span', '', row.from + ' → ' + row.to);
      const remove = element('button', 'secondary qo-text-button', 'Xóa'); remove.type = 'button';
      remove.disabled = locked();
      remove.addEventListener('click', () => {
        if (locked()) return;
        if (writeAliases(readAliases().filter(r => aliasKey(r.from) !== aliasKey(row.from)))) renderAliases();
        else message('Không thể xóa quy tắc trên trình duyệt này.', true);
      });
      wrap.append(label, remove); list.append(wrap);
    }
    if (!rows.length) list.append(element('p', 'qo-subtle', 'Chưa có cách viết tắt đã ghi nhớ.'));
    byId('quickOrderAliasTitle').textContent = 'Cách viết tắt đã nhớ (' + rows.length + ')';
  }
  function applyAlias(draft) {
    const original = String(draft.item || '');
    // Do not turn an unresolved sentence into a confirmed product.
    const rule = original && !draft.issues.some(i => ['unparsed_text', 'multiple_money', 'missing_item'].includes(i.code))
      ? readAliases().find(r => aliasKey(r.from) === aliasKey(original)) : null;
    if (rule && !(original.includes('+') && flow.missingProducts(original, rule.to).length)) {
      draft.item = rule.to; draft.aliasApplied = original;
    }
    draft.originalItem = original;
    return draft;
  }
  function canLearnAlias(draft) { return !draft.issues.some(i => ['unparsed_text', 'multiple_money', 'missing_item', 'calculated_total'].includes(i.code)); }
  function rememberAlias(draft) {
    const from = String(draft.originalItem || '').trim(), to = String(draft.item || '').trim();
    if (!canLearnAlias(draft) || !from || !to || from.length > 160 || to.length > 200 || aliasKey(from) === aliasKey(to) || locked() || !selectable(draft)) return;
    if (!confirm('Ghi nhớ cách viết tắt sản phẩm?\n' + from + ' → ' + to + '\nChỉ áp dụng khi tên sản phẩm khớp hoàn toàn.')) return;
    const rows = readAliases().filter(r => aliasKey(r.from) !== aliasKey(from));
    if (!writeAliases([{from, to}, ...rows])) { message('Không thể ghi nhớ trên trình duyệt này.', true); return; }
    message('Đã ghi nhớ: ' + from + ' → ' + to);
    renderAliases(); updateCard(draft);
  }

  function recoveryKey(userId) { return 'kem-may.quick-order-pending.v1:' + userId; }
  function clearRecovery(userId = currentUser()) {
    if (!userId || isDemo()) return;
    try { sessionStorage.removeItem(recoveryKey(userId)); } catch { /* The in-memory receipt still prevents repeat writes. */ }
  }
  function persistPending() {
    if (isDemo() || !state.pendingSave) return;
    sessionStorage.setItem(recoveryKey(state.pendingSave.userId), JSON.stringify({ version: 1,
      userId: state.pendingSave.userId, source: state.source, drafts: state.drafts,
      rows: state.pendingSave.rows }));
  }
  function hasPending() {
    if (sourceInput.value.trim() && sourceInput.value !== state.source) return true;
    return state.drafts.length ? state.drafts.some(draft => !draft.saved) : !!sourceInput.value.trim();
  }

  const mode = element('div', 'qo-mode');
  mode.setAttribute('role', 'group');
  mode.setAttribute('aria-label', 'Cách thêm đơn');
  const manualButton = element('button', 'secondary qo-mode-button', 'Nhập từng đơn');
  manualButton.id = 'quickOrderManual'; manualButton.type = 'button'; manualButton.setAttribute('aria-pressed', 'true');
  const openButton = element('button', 'qo-mode-button', 'Thêm Đơn Nhanh');
  openButton.id = 'quickOrderOpen'; openButton.type = 'button'; openButton.setAttribute('aria-pressed', 'false');
  openButton.prepend(element('span', 'qo-sparkle', '✦'));
  mode.append(manualButton, openButton);
  manualForm.before(mode);

  const view = element('section', 'qo-view');
  view.id = 'quickOrderPanel'; view.hidden = true;
  view.setAttribute('aria-label', 'Thêm đơn nhanh bằng văn bản');
  // Static markup only. Every value from pasted input is inserted using textContent/value.
  view.innerHTML = `
    <div class="qo-intro">
      <img src="assets/em-kem-poodle.webp" alt="" width="72" height="76">
      <div><span class="qo-kicker">EM KEM GIÚP MAY</span><h4>Dán một lần, thêm nhiều đơn.</h4><p>Kem tách tên khách, hàng mua và số tiền. May xem lại rồi thêm nhé.</p></div>
    </div>
    <div class="qo-paste">
      <div class="qo-label-line"><label for="quickOrderText">Danh sách đơn của bạn</label><button type="button" class="secondary qo-text-button" id="quickOrderClear">Xóa nội dung</button></div>
      <textarea id="quickOrderText" rows="8" spellcheck="false" placeholder="Dán danh sách đơn hàng vào đây..." aria-describedby="quickOrderCount"></textarea>
      <div class="qo-input-meta" style="justify-content:flex-end"><span id="quickOrderCount">0 / 20.000</span></div>
      <div class="qo-paste-actions"><button type="button" class="secondary" id="quickOrderPaste">Dán từ bộ nhớ</button><button type="button" id="quickOrderScan"><span aria-hidden="true">✦</span> Quét danh sách</button></div>
      <details class="qo-aliases"><summary id="quickOrderAliasTitle">Cách viết tắt đã nhớ (0)</summary><div id="quickOrderAliasList"></div></details>
    </div>
    <p class="qo-message" id="quickOrderMessage" role="status" aria-live="polite" hidden></p>
    <div class="qo-success" id="quickOrderSuccess" role="status" aria-live="polite" hidden></div>
    <section class="qo-results" id="quickOrderResults" aria-labelledby="quickOrderResultsTitle" hidden>
      <div class="qo-results-head"><div><span class="qo-kicker">KIỂM TRA TRƯỚC KHI THÊM</span><h4 id="quickOrderResultsTitle" tabindex="-1">Đơn đã quét</h4></div><button type="button" class="secondary qo-text-button" id="quickOrderNew">Nhập đợt mới</button></div>
      <div class="qo-summary" id="quickOrderSummary" aria-live="polite"></div>
      <div class="qo-results-tools"><div class="qo-filters" role="group" aria-label="Lọc đơn nháp"><button type="button" class="secondary" data-qo-filter="all" aria-pressed="true">Tất cả</button><button type="button" class="secondary" data-qo-filter="review" aria-pressed="false">Cần xem lại</button></div><button type="button" class="secondary qo-text-button" id="quickOrderSelect">Chọn đơn hợp lệ</button></div>
      <button type="button" class="secondary qo-review-select" id="quickOrderSelectReview" hidden></button>
      <div class="qo-cards" id="quickOrderCards"></div>
      <div class="qo-savebar">
        <div><span id="quickOrderSelected"></span><strong id="quickOrderTotal"></strong><span id="quickOrderCommission"></span></div>
        <button type="button" id="quickOrderSave" disabled>Thêm đơn</button>
        <p id="quickOrderRemaining" aria-live="polite"></p>
        <p id="quickOrderSaveHint"></p>
      </div>
    </section>`;
  manualForm.after(view);
  const byId = id => document.getElementById(id);
  const sourceInput = byId('quickOrderText');
  const cards = byId('quickOrderCards');
  const saveButton = byId('quickOrderSave');
  const initialTitle = byId('formTitle')?.textContent;
  const initialMode = byId('formMode')?.textContent;
  function message(text, error = false) {
    const node = byId('quickOrderMessage');
    node.textContent = text; node.hidden = !text; node.classList.toggle('is-error', error);
  }
  function switchMode(quick) {
    if (locked()) return;
    state.active = quick;
    manualForm.hidden = quick; view.hidden = !quick;
    mode.classList.toggle('is-quick', quick);
    editor.classList.toggle('has-quick-order', quick);
    openButton.setAttribute('aria-pressed', String(quick));
    manualButton.setAttribute('aria-pressed', String(!quick));
    if (byId('formTitle')) byId('formTitle').textContent = quick ? 'Thêm Đơn Nhanh' : initialTitle;
    if (byId('formMode')) byId('formMode').textContent = quick ? (isDemo() ? 'Bản demo' : 'Nhập nhiều đơn') : initialMode;
    if (byId('dialogNotice')) byId('dialogNotice').hidden = true;
    if (quick && !state.drafts.length) sourceInput.focus({ preventScroll: true });
  }
  openButton.addEventListener('click', () => switchMode(true));
  manualButton.addEventListener('click', () => switchMode(false));

  function draftField(draft, key, label, type = 'text', options = null) {
    const wrap = element('div', 'qo-field' + (['name', 'item', 'note'].includes(key) ? ' qo-wide' : ''));
    const id = 'qo-' + draft.id + '-' + key;
    const title = element('label', '', label); title.htmlFor = id;
    const input = element(options ? 'select' : key === 'note' ? 'textarea' : 'input');
    input.id = id; input.dataset.qoField = key; input.dataset.qoDraft = draft.id;
    if (options) for (const option of options) input.append(new Option(option, option));
    else if (key !== 'note') input.type = type;
    if (key === 'name') input.maxLength = 200;
    if (key === 'item') input.maxLength = 1000;
    if (key === 'note') { input.maxLength = 2000; input.rows = 2; }
    if (key === 'amountVnd' || key === 'commissionVnd') {
      input.type = 'text'; input.inputMode = 'decimal'; input.placeholder = key === 'amountVnd' ? 'Nhập số tiền' : '0';
      input.value = amountInput(draft[key]);
    } else input.value = draft[key] ?? '';
    wrap.append(title, input);
    if (key === 'amountVnd') { const hint = element('small', 'qo-subtle', '340 = 340.000 ₫'); hint.id = id + '-hint'; input.setAttribute('aria-describedby', hint.id); wrap.append(hint); }
    return wrap;
  }

  function makeCard(draft, index) {
    const card = element('article', 'qo-card'); card.dataset.qoCard = draft.id;
    const heading = element('div', 'qo-card-heading');
    const choiceLabel = element('label', 'qo-choice');
    const checkbox = element('input'); checkbox.type = 'checkbox'; checkbox.dataset.qoSelect = draft.id;
    checkbox.setAttribute('aria-label', 'Chọn đơn ' + (index + 1) + ' của ' + (draft.name || 'khách chưa rõ'));
    choiceLabel.append(checkbox, element('span', '', 'Đơn ' + String(index + 1).padStart(2, '0')));
    const badge = element('span', 'qo-badge'); badge.dataset.qoBadge = '';
    const toggle = element('button', 'secondary qo-expand', 'Chi tiết ▾'); toggle.type = 'button'; toggle.dataset.qoToggle = draft.id;
    toggle.setAttribute('aria-controls', 'qo-detail-' + draft.id);
    heading.append(choiceLabel, badge, toggle); card.append(heading);
    const summary = element('div', 'qo-card-preview'); summary.dataset.qoPreview = '';
    const previewText = element('div', 'qo-preview-text');
    previewText.append(element('strong', 'qo-preview-name'), element('span', 'qo-preview-item'));
    summary.append(previewText, element('strong', 'qo-preview-price')); card.append(summary);
    const detail = element('div', 'qo-detail'); detail.id = 'qo-detail-' + draft.id; card.append(detail);
    if (!state.expanded.has(draft.id)) state.expanded.set(draft.id, !draft.saved && !!issuesFor(draft).length);
    const problems = element('ul', 'qo-issues'); problems.dataset.qoIssues = ''; detail.append(problems);
    const calculation = element('p', 'qo-calculation qo-subtle', draft.calculation);
    calculation.setAttribute('aria-label', 'Phép tính từ nội dung gốc');
    calculation.hidden = !draft.calculation || !!draft.saved;
    detail.append(calculation);
    const source = element('details', 'qo-source'); source.append(element('summary', '', 'Xem nội dung gốc'), element('pre', '', draft.sourceText)); detail.append(source);
    const fields = element('fieldset', 'qo-fields'); fields.disabled = !!draft.saved;
    fields.append(draftField(draft, 'name', 'Tên khách'), draftField(draft, 'item', 'Hàng mua'),
      draftField(draft, 'amountVnd', 'Thành tiền'), draftField(draft, 'commissionVnd', 'Hoa hồng'),
      draftField(draft, 'pay', 'Thanh toán', 'text', payments), draftField(draft, 'del', 'Giao hàng', 'text', deliveries),
      draftField(draft, 'note', 'Ghi chú'));
    detail.append(fields);
    const remember = element('button', 'secondary qo-remember', 'Ghi nhớ cách viết tắt'); remember.type = 'button'; remember.dataset.qoRemember = draft.id; detail.append(remember);
    const aliasInfo = element('p', 'qo-subtle qo-alias-info'); detail.append(aliasInfo);
    state.cards.set(draft.id, card);
    return card;
  }

  function updateCard(draft) {
    const card = state.cards.get(draft.id); if (!card) return;
    const issues = issuesFor(draft), review = needsReview(draft);
    const eligible = selectable(draft);
    if (!eligible) draft.selected = false;
    const checkbox = card.querySelector('[data-qo-select]'); checkbox.checked = !!draft.selected; checkbox.disabled = !eligible || locked();
    const badge = card.querySelector('[data-qo-badge]');
    badge.textContent = draft.saved ? (isDemo() ? 'Đã thêm vào demo' : 'Đã thêm') :
      unprocessed(draft) ? 'Chưa xử lý' : review ? 'Cần xem lại' : issues.length ? 'Đã tính tổng' : 'Đủ thông tin';
    if (review && !draft.saved && !card.classList.contains('needs-review')) {
      card.querySelector('.qo-source').setAttribute('open', '');
      state.expanded.set(draft.id, true);
    }
    card.classList.toggle('needs-review', review && !draft.saved); card.classList.toggle('is-saved', !!draft.saved);
    const opened = !!state.expanded.get(draft.id);
    card.querySelector('.qo-detail').hidden = !opened;
    const toggle = card.querySelector('[data-qo-toggle]');
    toggle.setAttribute('aria-expanded', String(opened)); toggle.textContent = opened ? 'Thu gọn ▴' : 'Chi tiết ▾';
    card.querySelector('.qo-preview-name').textContent = draft.name || 'Chưa rõ khách';
    card.querySelector('.qo-preview-item').textContent = draft.item || 'Chưa rõ sản phẩm';
    card.querySelector('.qo-preview-price').textContent = Number.isSafeInteger(draft.amountVnd) && draft.amountVnd >= 0 ? money(draft.amountVnd) : 'Thiếu giá';
    const remember = card.querySelector('[data-qo-remember]');
    const from = String(draft.originalItem || '').trim(), to = String(draft.item || '').trim();
    remember.hidden = draft.saved || !canLearnAlias(draft) || !from || !to || from.length > 160 || to.length > 200 || aliasKey(from) === aliasKey(to) || readAliases().some(r => aliasKey(r.from) === aliasKey(from) && r.to === to);
    remember.disabled = locked() || !eligible;
    const info = card.querySelector('.qo-alias-info'); info.textContent = draft.aliasApplied ? 'Đã áp dụng cách viết tắt: ' + draft.aliasApplied : ''; info.hidden = !info.textContent;
    const problems = card.querySelector('[data-qo-issues]');
    problems.replaceChildren(...issues.map(issue => element('li', '', issue.message))); problems.hidden = !issues.length || !!draft.saved;
    card.querySelector('fieldset').disabled = !!draft.saved || locked();
    for (const control of card.querySelectorAll('[data-qo-field]')) {
      const key = control.dataset.qoField;
      const invalid = issues.some(issue => (key === 'amountVnd' && ['missing_price', 'invalid_amount'].includes(issue.code)) ||
        (key === 'name' && issue.code === 'missing_name') || (key === 'item' && issue.code === 'missing_item') ||
        (key === 'note' && issue.code === 'invalid_note') || (key === 'commissionVnd' && issue.code === 'invalid_commission'));
      control.setAttribute('aria-invalid', String(invalid));
    }
  }

  function batchSummary() {
    const pending = state.drafts.filter(draft => !draft.saved);
    const eligible = pending.filter(selectable);
    const ready = eligible.filter(draft => !needsReview(draft));
    const reviewable = eligible.filter(draft => !ready.includes(draft) && !unprocessed(draft) && !draft.selected);
    const selected = eligible.filter(draft => draft.selected);
    const flagged = selected.filter(draft => !ready.includes(draft));
    const unselected = pending.length - selected.length;
    const review = pending.length - ready.length;
    const unresolved = pending.filter(draft => !eligible.includes(draft) || (unprocessed(draft) && !draft.selected)).length;
    const saved = state.drafts.length - pending.length;
    const zero = selected.filter(draft => draft.commissionVnd === 0).length;
    return {
      ready, selected, reviewable, review, flagged, unselected, unresolved, zero,
      count: 'Đã chọn ' + selected.length + '/' + state.drafts.length + ' đơn' + (saved ? ' · Đã lưu ' + saved : ''),
      total: money(selected.reduce((sum, draft) => sum + draft.amountVnd, 0)),
      commission: money(selected.reduce((sum, draft) => sum + draft.commissionVnd, 0)),
      remaining: unselected + ' chưa chọn · ' + review + ' cần xem lại' + (unresolved ? ' · ' + unresolved + ' chưa xử lý' : '')
    };
  }

  function confirmation(batch) {
    const lines = [batch.count, 'Tổng tiền đơn ' + batch.total, 'Tổng hoa hồng ' + batch.commission, batch.remaining];
    if (batch.unselected) lines.push('Chỉ lưu phần đã chọn. Còn ' + batch.unselected + ' đơn chưa lưu, trong đó ' + batch.unresolved + ' chưa xử lý.');
    if (batch.flagged.length) {
      const names = batch.flagged.slice(0, 5).map(draft => draft.name.slice(0, 35)).join(', ');
      lines.push('Đã chọn ' + batch.flagged.length + ' đơn có cảnh báo (' + names + (batch.flagged.length > 5 ? '…' : '') + ').');
    }
    if (batch.zero) lines.push('Giữ hoa hồng 0 ₫ cho ' + batch.zero + ' đơn đã chọn?');
    lines.push('Bấm OK để xác nhận và thêm ' + batch.selected.length + ' đơn.');
    return lines.join('\n');
  }

  function updateSummary() {
    const batch = batchSummary();
    const { ready, selected, reviewable } = batch;
    const changed = state.drafts.length && sourceInput.value !== state.source;
    byId('quickOrderSummary').replaceChildren(
      element('span', 'qo-summary-total', state.drafts.length + ' đơn tìm thấy'),
      element('span', 'qo-summary-ready', ready.length + ' đủ thông tin'),
      element('span', 'qo-summary-review', batch.review + ' cần xem lại')
    );
    byId('quickOrderSelected').textContent = batch.count;
    byId('quickOrderTotal').textContent = batch.total;
    byId('quickOrderCommission').textContent = 'Hoa hồng ' + batch.commission;
    byId('quickOrderRemaining').textContent = batch.remaining;
    saveButton.textContent = state.saving ? 'Đang thêm…' : state.pendingSave ? 'Kiểm tra và thử lưu lại' : 'Thêm ' + selected.length + ' đơn' + (isDemo() ? ' vào demo' : '');
    saveButton.disabled = state.saving || state.scanning || (!selected.length && !state.pendingSave) || !!changed || !canSave();
    const saveHint = byId('quickOrderSaveHint');
    saveHint.textContent = (isDemo() ? 'Chỉ lưu trong bản demo. ' : '') + (batch.zero ? batch.zero + ' đơn đã chọn có hoa hồng 0 ₫.' : '');
    if (state.pendingSave && !isDemo()) {
      saveHint.textContent = 'Đợt này đang chờ xác nhận. ';
      const link = element('a', '', 'Đối chiếu danh sách ở tab mới');
      link.href = 'orders.html'; link.target = '_blank'; link.rel = 'noopener'; saveHint.append(link);
    }
    byId('quickOrderSelect').textContent = selected.length && ready.every(draft => draft.selected) ? 'Bỏ chọn tất cả' : 'Chọn đơn hợp lệ';
    byId('quickOrderSelect').disabled = locked() || (!ready.length && !selected.length);
    const includeWarnings = byId('quickOrderSelectReview');
    includeWarnings.hidden = !reviewable.length;
    includeWarnings.disabled = locked();
    includeWarnings.textContent = 'Chọn thêm ' + reviewable.length + ' đơn có cảnh báo';
    byId('quickOrderScan').disabled = locked() || !sourceInput.value.trim();
    byId('quickOrderScan').textContent = state.scanning ? 'Em Kem đang hỗ trợ…' : '✦ Quét danh sách';
    for (const id of ['quickOrderPaste', 'quickOrderNew']) byId(id).disabled = locked();
    byId('quickOrderClear').disabled = locked() || !sourceInput.value;
    manualButton.disabled = openButton.disabled = locked();
    sourceInput.disabled = locked();
    renderAliases();
    view.setAttribute('aria-busy', String(state.scanning || state.saving));
    if (changed) message('Nội dung đã thay đổi. Bấm Quét danh sách để cập nhật các đơn.', false);
  }
  function renderCards() {
    state.cards.clear(); cards.replaceChildren();
    const ids = new Set(state.drafts.map(d => d.id)); for (const id of state.expanded.keys()) if (!ids.has(id)) state.expanded.delete(id);
    state.drafts.forEach((draft, index) => {
      if (state.filter === 'review' && (draft.saved || !needsReview(draft))) return;
      cards.append(makeCard(draft, index)); updateCard(draft);
    });
    if (!cards.children.length) cards.append(element('p', 'qo-empty', 'Không còn đơn nào cần xem lại.'));
    updateSummary();
  }
  function updateCount() {
    const count = sourceInput.value.length;
    byId('quickOrderCount').textContent = count.toLocaleString('vi-VN') + ' / 20.000';
    byId('quickOrderCount').classList.toggle('is-over', count > 20000);
    updateSummary();
  }
  sourceInput.addEventListener('input', updateCount);
  byId('quickOrderClear').addEventListener('click', () => {
    if (locked()) return;
    sourceInput.value = ''; updateCount(); sourceInput.focus();
  });
  byId('quickOrderPaste').addEventListener('click', async () => {
    if (locked()) return;
    const epoch = state.scanEpoch, identity = currentUser();
    try {
      if (!navigator.clipboard?.readText) throw new Error('clipboard unavailable');
      const text = await navigator.clipboard.readText();
      if (locked() || epoch !== state.scanEpoch || identity !== currentUser()) return;
      if (!text.trim()) { message('Bộ nhớ đang trống. Hãy sao chép danh sách đơn trước.'); return; }
      if (sourceInput.value.trim() && !confirm('Thay nội dung đang nhập bằng văn bản vừa sao chép?')) return;
      sourceInput.value = text; updateCount(); sourceInput.focus();
    } catch { sourceInput.focus(); message('Chạm giữ trong ô nhập và chọn Dán, hoặc dùng Ctrl/Cmd + V.'); }
  });
  function prepareDraft(draft) {
    const next = applyAlias({ ...draft, id: crypto.randomUUID(), importId: crypto.randomUUID(), commissionVnd: 0, saved: false, reviewed: false, issues: [...(draft.issues || [])] });
    next.originalAmountVnd = draft.amountVnd;
    const currentOrders = typeof orders !== 'undefined' && (isDemo() || canSave()) ? orders : [];
    if (currentOrders.some(order => normalizeText(order.name) === normalizeText(next.name) && normalizeText(order.item) === normalizeText(next.item) && Math.round(order.price * 1000) === next.amountVnd)) {
      next.issues.push({ code: 'existing_duplicate', message: 'Đã có đơn cùng khách, sản phẩm và số tiền trong danh sách. Hãy kiểm tra trước khi thêm lại.' });
    }
    next.selected = autoSelectable(next);
    return next;
  }
  function markUnprocessed(ids, skipped = false) {
    for (const draft of state.drafts) {
      if (!ids.has(draft.id)) continue;
      draft.selected = false;
      draft.issues.push(skipped
        ? { code: 'ai_skipped', message: 'Chưa xử lý vì đã đủ 20 đoạn hỗ trợ. Hãy đối chiếu hoặc bổ sung đơn này.' }
        : { code: 'ai_unprocessed', message: 'Em Kem chưa xử lý đủ đoạn này. Hãy đối chiếu từng món và số tiền với nội dung gốc.' });
    }
  }
  async function askAI(segments, signal, identity, epoch) {
    const { data, error } = await cloud.client.auth.getSession();
    if (error || !data.session || data.session.user?.id !== identity) throw new Error('Phiên đăng nhập đã thay đổi. Hãy đăng nhập lại để Em Kem hỗ trợ.');
    if (epoch !== state.scanEpoch || signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    const response = await fetch(SUPABASE_URL + '/functions/v1/order-chat', {
      method: 'POST', headers: { apikey: SUPABASE_ANON_KEY, Authorization: 'Bearer ' + data.session.access_token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'parse_orders', segments }), signal
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new Error(response.status === 404 ? 'Em Kem chưa hỗ trợ quét tự động trên máy chủ.' : payload?.error || 'Chưa kết nối được Em Kem.');
    return payload;
  }
  byId('quickOrderScan').addEventListener('click', async () => {
    if (locked()) return;
    if (state.drafts.some(draft => !draft.saved) && !confirm('Quét lại sẽ thay danh sách đơn nháp và các chỉnh sửa bên dưới. Tiếp tục?')) return;
    const epoch = ++state.scanEpoch, identity = currentUser(), auth = sessionEpoch();
    let timer, plan;
    try {
      const result = parser.parse(sourceInput.value);
      state.drafts = result.drafts.map(prepareDraft);
      state.source = sourceInput.value; state.filter = 'all';
      for (const filter of view.querySelectorAll('[data-qo-filter]')) filter.setAttribute('aria-pressed', String(filter.dataset.qoFilter === 'all'));
      byId('quickOrderResults').hidden = false; byId('quickOrderSuccess').hidden = true;
      const warnings = (result.warnings || []).map(warning => typeof warning === 'string' ? warning : warning.message).filter(Boolean);
      message(warnings.join(' ')); renderCards();
      byId('quickOrderResultsTitle').focus({ preventScroll: true });
      byId('quickOrderResultsTitle').scrollIntoView({ block: 'start', behavior: 'smooth' });
      plan = flow.aiCandidates(state.drafts);
      if (isDemo() || !plan.segments.length) return;
      markUnprocessed(new Set(plan.skippedIds), true);
      if (!canSave()) {
        markUnprocessed(new Set(plan.segments.map(segment => segment.id)));
        message('Đã quét trên thiết bị. Hãy đăng nhập để Em Kem hỗ trợ phần chưa rõ.'); return;
      }
      state.scanning = true; state.controller = new AbortController();
      const controller = state.controller;
      timer = setTimeout(() => controller.abort(), 45000);
      message('Đã giữ các đơn đọc được. Em Kem đang hỗ trợ ' + plan.segments.length + ' đoạn chưa rõ…'); renderCards();
      const payload = await askAI(plan.segments, controller.signal, identity, epoch);
      if (epoch !== state.scanEpoch || auth !== sessionEpoch() || identity !== currentUser()) return;
      const merged = flow.mergeAI(state.drafts, plan.segments, payload);
      state.drafts = merged.drafts.map(draft => draft.importId ? draft : prepareDraft(draft));
      const unresolved = new Set(merged.unresolvedIds);
      for (const draft of state.drafts) if (draft.aiAssisted && !selectable(draft)) unresolved.add(draft.id);
      markUnprocessed(unresolved);
      message('Em Kem đã hỗ trợ ' + merged.replaced + ' đoạn. Còn ' + (unresolved.size + plan.skipped) + ' bản nháp chưa xử lý.' +
        (plan.skipped ? ' Có ' + plan.skipped + ' đoạn vượt giới hạn 20 đoạn.' : '') + ' Kiểm tra các thẻ được đánh dấu trước khi thêm.');
    } catch (error) {
      if (epoch !== state.scanEpoch || auth !== sessionEpoch() || identity !== currentUser()) return;
      if (state.scanning) markUnprocessed(new Set(plan.segments.map(segment => segment.id)));
      message(state.scanning ? (error.name === 'AbortError' ? 'Em Kem phản hồi chậm.' : (error.message || 'Em Kem chưa hỗ trợ được.')) + ' Các đơn đã quét vẫn được giữ; bạn có thể sửa phần cần xem lại.' : error.message || 'Chưa đọc được danh sách. Hãy kiểm tra lại nội dung.', true);
    } finally {
      clearTimeout(timer);
      if (epoch === state.scanEpoch) { state.scanning = false; state.controller = null; renderCards(); }
    }
  });
  view.addEventListener('input', event => {
    const control = event.target.closest('[data-qo-field]'); if (!control || locked()) return;
    const draft = state.drafts.find(row => row.id === control.dataset.qoDraft); if (!draft || draft.saved) return;
    const wasValid = autoSelectable(draft), key = control.dataset.qoField;
    if (key === 'amountVnd') {
      draft.amountVnd = amountValue(control.value); draft.candidateAmountVnd = draft.amountVnd;
      draft.priceBasis = draft.amountVnd === null ? 'missing' : 'total';
    } else if (key === 'commissionVnd') draft.commissionVnd = amountValue(control.value) ?? 0;
    else draft[key] = control.value;
    if (key !== 'commissionVnd' && needsReview(draft)) draft.selected = false;
    if (!wasValid && autoSelectable(draft)) draft.selected = true;
    updateCard(draft); updateSummary();
  });
  view.addEventListener('change', event => {
    if (locked()) return;
    const select = event.target.closest('[data-qo-select]');
    if (select) { const draft = state.drafts.find(row => row.id === select.dataset.qoSelect); if (draft && selectable(draft)) draft.selected = select.checked; updateSummary(); }
  });
  view.addEventListener('click', event => {
    const toggle = event.target.closest('[data-qo-toggle]');
    if (toggle) { const draft = state.drafts.find(row => row.id === toggle.dataset.qoToggle); if (draft) { state.expanded.set(draft.id, !state.expanded.get(draft.id)); updateCard(draft); } return; }
    const remember = event.target.closest('[data-qo-remember]');
    if (remember) { const draft = state.drafts.find(row => row.id === remember.dataset.qoRemember); if (draft) rememberAlias(draft); return; }
    const filter = event.target.closest('[data-qo-filter]');
    if (filter) { state.filter = filter.dataset.qoFilter; for (const button of view.querySelectorAll('[data-qo-filter]')) button.setAttribute('aria-pressed', String(button === filter)); renderCards(); }
  });
  byId('quickOrderSelect').addEventListener('click', () => {
    if (locked()) return;
    const { ready, selected } = batchSummary();
    const clear = selected.length && ready.every(draft => draft.selected);
    for (const draft of clear ? selected : ready) { draft.selected = !clear; updateCard(draft); }
    updateSummary();
  });
  byId('quickOrderSelectReview').addEventListener('click', () => {
    if (locked()) return;
    for (const draft of batchSummary().reviewable) { draft.selected = true; updateCard(draft); }
    updateSummary();
  });
  byId('quickOrderNew').addEventListener('click', () => {
    if (locked() || (hasPending() && !confirm('Bỏ các đơn chưa thêm để nhập đợt mới?'))) return;
    state.drafts = []; state.source = ''; sourceInput.value = ''; state.expanded.clear(); state.cards.clear(); state.expanded.clear(); cards.replaceChildren();
    byId('quickOrderResults').hidden = true; byId('quickOrderSuccess').hidden = true; message(''); updateCount(); sourceInput.focus();
  });
  saveButton.addEventListener('click', async () => {
    if (state.saving || state.scanning || !canSave() || sourceInput.value !== state.source || (typeof busy !== 'undefined' && busy)) return;
    const identity = currentUser(), auth = sessionEpoch(), epoch = state.scanEpoch;
    const batch = batchSummary();
    const { selected } = batch;
    if (!selected.length) return;
    if (!state.pendingSave) {
      if (!confirm(confirmation(batch))) return;
      state.pendingSave = { rows: flow.snapshotRows(selected), userId: identity, uncertain: false, createdAt: new Date().toISOString() };
      try { persistPending(); }
      catch { state.pendingSave = null; message('Chưa chuẩn bị được bản lưu chống trùng trên trình duyệt. Hãy cho phép lưu dữ liệu trang rồi thử lại; chưa có đơn nào được gửi.', true); renderCards(); return; }
    }
    const snapshot = state.pendingSave;
    state.saving = true; message(''); renderCards();
    if (typeof setBusy === 'function') setBusy(true);
    try {
      if (isDemo()) {
        await window.QuickOrderDemo.importOrders(snapshot.rows.map(row => ({ ...row, id: row.importId, version: 1, createdAt: snapshot.createdAt })));
      } else {
        const saved = await cloud.importOrders(snapshot.rows);
        if (!flow.receiptMatches(snapshot.rows, saved)) throw new Error('Máy chủ chưa trả đủ xác nhận lưu đơn.');
      }
      if (epoch !== state.scanEpoch || auth !== sessionEpoch() || identity !== currentUser()) return;
      clearRecovery(identity); state.pendingSave = null;
      for (const draft of selected) { draft.saved = true; draft.selected = false; }
      const success = byId('quickOrderSuccess'); success.replaceChildren(
        element('strong', '', 'Đã thêm ' + selected.length + ' đơn' + (isDemo() ? ' vào bản demo.' : ' vào danh sách.')),
        element('span', '', 'Tổng tiền ' + batch.total + ' · Hoa hồng ' + batch.commission + '.'),
        element('span', '', batch.unselected ? 'Còn ' + batch.unselected + ' đơn chưa lưu, trong đó ' + batch.unresolved + ' chưa xử lý.' : 'Đã lưu hết danh sách.')
      );
      const link = element('a', '', 'Xem danh sách đơn'); link.href = 'orders.html'; success.append(link); success.hidden = false;
      if (typeof refreshOrders === 'function') await refreshOrders({ silent: true });
      success.scrollIntoView({ block: 'center', behavior: 'smooth' });
    } catch (error) {
      if (epoch !== state.scanEpoch || auth !== sessionEpoch() || identity !== currentUser()) return;
      if (!isDemo() && flow.keepSnapshot(error, snapshot.uncertain)) {
        snapshot.uncertain = true;
        message('Chưa xác nhận được kết quả lưu. ' + (error.message || '') + ' Nội dung đợt này được giữ nguyên. Bấm “Kiểm tra và thử lưu lại”; đơn đã nhận sẽ không được tạo thêm lần nữa.', true);
      } else {
        state.pendingSave = null; clearRecovery(identity);
        message('Chưa thêm được đơn. ' + (error.message || 'Hãy thử lại. Nội dung vẫn được giữ.'), true);
      }
    } finally {
      if (epoch === state.scanEpoch && auth === sessionEpoch()) {
        state.saving = false;
        if (typeof setBusy === 'function') setBusy(false);
        renderCards();
      }
    }
  });
  function reset() {
    state.scanEpoch++; state.controller?.abort(); state.controller = null;
    state.scanning = state.saving = false; state.pendingSave = null;
    state.drafts = []; state.source = ''; state.filter = 'all'; sourceInput.value = '';
    state.cards.clear(); cards.replaceChildren();
    byId('quickOrderResults').hidden = true; byId('quickOrderSuccess').hidden = true;
    message(''); switchMode(false); updateCount();
  }
  function syncSession() {
    const identity = currentUser();
    if (!isDemo() && canSave() && identity && state.recoveredUser !== identity) {
      state.recoveredUser = identity;
      let raw;
      try { raw = sessionStorage.getItem(recoveryKey(identity)); } catch { /* Checked again before any write. */ }
      if (raw) {
        let saved;
        try { if (raw.length <= 1000000) saved = JSON.parse(raw); } catch { /* Preserve unreadable recovery data. */ }
        if (flow.validRecovery(saved, identity)) {
          state.drafts = saved.drafts; state.source = saved.source; sourceInput.value = saved.source;
          const pendingIds = new Set(saved.rows.map(row => row.importId));
          for (const draft of state.drafts) draft.selected = pendingIds.has(draft.importId);
          switchMode(true);
          state.pendingSave = { rows: saved.rows, userId: identity, uncertain: true };
          byId('quickOrderResults').hidden = false;
          message('Đã khôi phục đợt chưa có xác nhận lưu. Bấm “Kiểm tra và thử lưu lại” để đối chiếu với máy chủ; các đơn đã nhận sẽ không bị tạo trùng.');
          renderCards(); updateCount();
        } else {
          message('Có đợt nhập trước chưa đọc lại được. Hãy đối chiếu danh sách đơn trước khi nhập lại cùng nội dung.', true);
        }
      }
    }
    updateSummary();
  }
  window.quickOrderState = Object.freeze({ hasPending, isBusy: locked,
    isWorking: () => state.saving || state.scanning, hasPendingSave: () => !!state.pendingSave, reset,
    resetForSession() { reset(); state.recoveredUser = null; }, syncSession });
  window.addEventListener('beforeunload', event => {
    if (locked() || hasPending()) { event.preventDefault(); event.returnValue = ''; }
  });
  updateCount(); syncSession();
})();
