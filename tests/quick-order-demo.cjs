/* Exercise money/data isolation rather than implementation details or live services. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'demo/quick-order-cloud.js'), 'utf8');
const KEY = 'kem-may.quick-order-demo.v1';

function harness() {
  const values = new Map([['existing-real-app-key', 'do not change']]);
  const writes = [];
  let failWrites = false;
  const sandbox = {
    document: { readyState: 'loading', addEventListener() {} },
    crypto: { randomUUID },
    navigator: {},
    addEventListener() {},
    dispatchEvent() {},
    localStorage: {
      getItem(key) { return values.get(key) ?? null; },
      setItem(key, value) {
        if (failWrites) throw new Error('quota');
        writes.push(key);
        values.set(key, value);
      },
      removeItem(key) {
        if (failWrites) throw new Error('denied');
        writes.push(key);
        values.delete(key);
      }
    }
  };
  sandbox.window = sandbox;
  vm.runInNewContext(source, sandbox, { filename: 'quick-order-cloud.js' });
  return {
    api: sandbox.QuickOrderDemo,
    cloud: sandbox.createOrdersCloud(),
    values,
    writes,
    setFail(value) { failWrites = value; }
  };
}

const order = (patch = {}) => ({
  id: 'draft-1', name: 'Trúc', item: 'Son Dior 029 unbox', price: 340,
  commission: 0, pay: 'COD', del: 'Chưa giao', note: '', version: 1,
  createdAt: '2026-12-03T12:00:00.000Z', ...patch
});

test('demo starts empty and writes only its own key', async () => {
  const { api, cloud, writes, values } = harness();
  assert.equal(api.isDemo, true);
  assert.equal(cloud.isDemo, true);
  assert.equal((await api.listOrders()).length, 0);
  await api.importOrders([order()]);
  assert.equal((await cloud.list())[0].price, 340);
  assert.deepEqual(writes, [KEY]);
  assert.equal(values.get('existing-real-app-key'), 'do not change');
});

test('replaying a stable batch, including concurrent clicks, stores each ID once', async () => {
  const { api, writes } = harness();
  await Promise.all([api.importOrders([order()]), api.importOrders([order()])]);
  await api.importOrders([order()]);
  assert.equal((await api.listOrders()).length, 1);
  assert.equal(writes.length, 1);
  await assert.rejects(api.importOrders([order({ price: 400 })]), /nội dung khác/);
  assert.equal((await api.listOrders())[0].price, 340);
});

test('batch validation is atomic and duplicate IDs are rejected', async () => {
  const { api, writes } = harness();
  await assert.rejects(api.importOrders([order(), order({ id: 'draft-2', name: ' ' })]), /chưa hợp lệ/);
  await assert.rejects(api.importOrders([order(), order()]), /bị lặp/);
  assert.equal((await api.listOrders()).length, 0);
  assert.equal(writes.length, 0);
});

test('failed persistence never reports success or retains an in-memory ghost order', async () => {
  const state = harness();
  state.setFail(true);
  await assert.rejects(state.api.importOrders([order()]), /Chưa lưu được/);
  assert.equal((await state.api.listOrders()).length, 0);
  state.setFail(false);
  await state.api.importOrders([order()]);
  assert.equal((await state.api.listOrders()).length, 1);
});

test('original annotations and exact VND amounts survive persistence', async () => {
  const { api } = harness();
  await api.importOrders([order({ price: 340.001, note: 'Thread naautuu_nt\nSHIP COD - ĐÃ ĐẶT HÀNG' })]);
  const saved = (await api.listOrders())[0];
  assert.equal(saved.price, 340.001);
  assert.equal(saved.note, 'Thread naautuu_nt\nSHIP COD - ĐÃ ĐẶT HÀNG');
  await assert.rejects(api.importOrders([order({ id: 'fraction', price: 0.0001 })]), /số đồng nguyên/);
});

test('existing add/edit/delete operations stay local and enforce versions', async () => {
  const { cloud, api } = harness();
  const first = await cloud.insert(order({ id: undefined }));
  assert.ok(first.id);
  const changed = await cloud.update({ ...first, name: 'Bảo Ngọc' }, first.version);
  assert.equal(changed.version, 2);
  await assert.rejects(cloud.update(first, first.version), /đã thay đổi/);
  await assert.rejects(cloud.remove(first), /đã thay đổi/);
  await cloud.remove(changed);
  assert.equal((await api.listOrders()).length, 0);
});

test('corrupt demo data is preserved until explicit reset, which leaves other keys intact', async () => {
  const { api, values } = harness();
  values.set(KEY, '{bad json');
  await assert.rejects(api.listOrders(), /không đọc được/);
  await assert.rejects(api.importOrders([order()]), /không đọc được/);
  assert.equal(values.get(KEY), '{bad json');
  await api.resetOrders();
  assert.equal((await api.listOrders()).length, 0);
  assert.equal(values.get('existing-real-app-key'), 'do not change');
});

test('static build removes real services and credentials, and preserves source files', () => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'quick-order-demo-'));
  const before = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  try {
    execFileSync(process.execPath, [path.join(root, 'scripts/build-quick-order-demo.mjs'), target], { stdio: 'pipe' });
    assert.equal(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), before);
    for (const page of ['index.html', 'order.html', 'orders.html', 'account.html']) {
      const html = fs.readFileSync(path.join(target, page), 'utf8');
      assert.match(html, /connect-src 'none'/);
      assert.match(html, /demo\/quick-order-cloud\.js/);
      assert.doesNotMatch(html, /src="(?:vendor\/supabase|shared-cloud|order-assistant|account-tools|app-update)/);
      assert.doesNotMatch(html, /\{\{\s*site\.github|^---/);
    }
    assert.doesNotMatch(fs.readFileSync(path.join(target, 'app.js'), 'utf8'), /https:\/\/[^'"\s]+\.supabase\.co|eyJhbGciOiJIUzI1NiIs/);
    assert.equal(fs.existsSync(path.join(target, 'shared-cloud.js')), false);
    assert.equal(fs.existsSync(path.join(target, 'vendor/supabase.js')), false);
    assert.ok(fs.statSync(path.join(target, 'assets/em-kem-poodle.webp')).size > 0);
    const account = fs.readFileSync(path.join(target, 'account.html'), 'utf8');
    assert.doesNotMatch(account, /id="loginForm"|id="password"|account-tools\.js/);
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
});
