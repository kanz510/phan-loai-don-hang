#!/usr/bin/env node
/** Build a static, network-isolated copy; never rewrite the real app or its database config. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.resolve(process.argv[2] || path.join(root, 'dist'));
if (output === root || root.startsWith(output + path.sep)) {
  throw new Error('Choose a separate output directory; the source checkout must remain untouched.');
}

const VERSION = 'quick-order-demo-notes-v2';
const CSP = "default-src 'self'; script-src 'self'; connect-src 'none'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-src 'none'";
const removedScripts = new Set(['vendor/supabase.js', 'shared-cloud.js', 'app-update.js', 'order-assistant.js', 'login-assistant.js', 'account-tools.js', 'em-kem-settings.js']);
// The quick-order dialog creates its mascot image from JS rather than an HTML entry point.
const files = new Set(['demo/quick-order-cloud.js', 'icons.svg', 'kem-may-logo.svg', 'apple-touch-icon.png', 'assets/em-kem-poodle.webp']);

function renderMarkup(source, page) {
  let html = source.replace(/^---\s*\n[\s\S]*?\n---\s*\n/, '')
    .replace(/\{\{\s*site\.github\.build_revision\s*\|\s*slice:\s*0,\s*8\s*\}\}/g, VERSION);
  html = html.replace(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>\s*<\/script>/gi, (tag, url) => {
    const filename = url.split('?')[0];
    if (filename === 'shared-cloud.js') return `<script defer src="demo/quick-order-cloud.js?v=${VERSION}"></script>`;
    if (removedScripts.has(filename) || /^https?:/i.test(url)) return '';
    return tag;
  });
  html = html.replace(/<link\b[^>]*\bhref="https?:\/\/[^>]*>/gi, '')
    .replace(/<link\b[^>]*\brel="manifest"[^>]*>/gi, '')
    .replace('<head>', `<head><meta http-equiv="Content-Security-Policy" content="${CSP}">`)
    .replace(/<title>([\s\S]*?)<\/title>/, '<title>Demo · $1</title>');
  if (page === 'account.html') {
    // Keep the existing shell, but account actions always remain outside this prototype.
    html = html.replace(/<script\b[^>]*\bsrc="(?:app[^"?]*\.js|quick-order-(?:parser|import)\.js)[^"]*"[^>]*>\s*<\/script>/gi, '');
    html = html.replace(/<main\b[^>]*>[\s\S]*?<\/main>/, `<main id="main"><section class="panel access-panel"><div class="eyebrow">Bản demo Thêm Đơn Nhanh</div><h2>Không cần đăng nhập</h2><p>Bạn có thể dán và quét nhiều đơn trong mục Thêm đơn. Đơn thử chỉ được lưu trên trình duyệt này.</p><p>Bản demo không kết nối tài khoản, đơn hàng hoặc trợ lý AI của cửa hàng.</p><a class="button" href="order.html">Thử Thêm Đơn Nhanh</a><a class="button secondary" href="orders.html">Xem đơn demo</a></section></main>`);
  }
  for (const match of html.matchAll(/\b(?:src|href)="([^"?#]+)(?:[?#][^"]*)?"/g)) {
    const filename = match[1];
    if (/^(?:[a-z]+:|\/\/|#)/i.test(filename) || filename.endsWith('.html')) continue;
    if (!filename.startsWith('../') && !path.isAbsolute(filename)) files.add(filename);
  }
  return html;
}

await fs.mkdir(output, { recursive: true });
// Refuse to erase an arbitrary existing directory. Build only owns its explicit output files.
for (const page of ['index.html', 'order.html', 'orders.html', 'account.html']) {
  const source = page === 'index.html' ? 'legacy-index.html' : page;
  const markup = renderMarkup(await fs.readFile(path.join(root, source), 'utf8'), page);
  await fs.writeFile(path.join(output, page), markup);
}

// Copy only referenced static assets plus CSS-relative assets from this checkout.
for (const filename of files) {
  const absolute = path.resolve(root, filename);
  if (!absolute.startsWith(root + path.sep)) throw new Error(`Unsafe asset path: ${filename}`);
  let data = await fs.readFile(absolute);
  if (/\.(?:js|css|svg)$/.test(filename)) {
    let text = data.toString('utf8');
    if (filename === 'app.js') {
      text = text.replace(/const SUPABASE_URL=.*?;\s*\n/, "const SUPABASE_URL='demo-local-only';\n")
        .replace(/const SUPABASE_ANON_KEY=.*?;\s*\n/, "const SUPABASE_ANON_KEY='';\n");
    }
    if (filename === 'app-auth.js') {
      text = text.replaceAll('Đã đồng bộ · ', 'Đơn demo trên thiết bị · ')
        .replaceAll('Kết nối gián đoạn · danh sách có thể chưa cập nhật', 'Chưa đọc được dữ liệu demo trên thiết bị');
    }
    if (filename.endsWith('.css')) {
      text = text.replace(/url\(\s*["']?https?:\/\/[^)]+\)/gi, 'none');
    }
    // Demo preferences cannot change settings belonging to a locally hosted real app.
    for (const key of ['stats-range-v1', 'commission-by-received-date-v1', 'kem-may-ui-theme-v1']) {
      text = text.replaceAll(`'${key}'`, `'kem-may.quick-order-demo.${key}'`);
    }
    if (/\.(?:css|svg)$/.test(filename)) {
      for (const match of text.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)) {
        const relative = match[1].trim().split('?')[0];
        if (/^(?:[a-z]+:|\/\/|#)/i.test(relative)) continue;
        const asset = path.normalize(path.join(path.dirname(filename), relative));
        if (!asset.startsWith('../') && !path.isAbsolute(asset)) files.add(asset);
      }
    }
    data = Buffer.from(text);
  }
  await fs.mkdir(path.dirname(path.join(output, filename)), { recursive: true });
  await fs.writeFile(path.join(output, filename), data);
}

// A fresh output must never contain the real API adapter, SDK, or original credentials.
for (const filename of ['shared-cloud.js', 'vendor/supabase.js', 'order-assistant.js', 'login-assistant.js', 'account-tools.js', 'app-update.js']) {
  await fs.rm(path.join(output, filename), { force: true });
}
const builtApp = await fs.readFile(path.join(output, 'app.js'), 'utf8');
if (/https:\/\/[^'"\s]+\.supabase\.co|eyJhbGciOiJIUzI1NiIs/.test(builtApp)) {
  throw new Error('Isolation check failed: production configuration leaked into app.js.');
}
console.log(`Built isolated quick-order demo: ${output}`);
console.log('Entry: order.html · Demo storage: kem-may.quick-order-demo.v1 · No network writes.');
