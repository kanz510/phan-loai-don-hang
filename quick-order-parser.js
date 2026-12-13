/* Deterministic text parser. No network, DOM or persistence access.
 * Money in this API is whole VND; the existing app's order.price is VND / 1000.
 * Structural issues require an explicit draft.reviewed=true acknowledgment.
 * Required fields and an explicit per-item price still require a valid order total.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.QuickOrderParser = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const MAX_TEXT_LENGTH = 20000;
  const MAX_DRAFTS = 100;
  const MAX_AMOUNT_VND = 9000000000000;
  const PAY = ['Chưa rõ', 'CK', 'COD', 'Tiền mặt', 'Chưa thanh toán'];
  const DEL = ['Chưa rõ', 'Đã giao', 'Chưa giao', 'Đã hủy'];
  const FIELD_ISSUES = new Set([
    'missing_name', 'missing_item', 'missing_price',
    'invalid_amount', 'invalid_payment', 'invalid_delivery'
  ]);
  const fold = value => String(value || '').normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .toLowerCase().trim();
  const issue = (code, message) => ({ code, message });
  const clean = value => String(value || '').replace(/\u00a0/g, ' ').trim();

  function extractParenthetical(value) {
    const text = String(value || '');
    const notes = [];
    let outside = '', start = -1, depth = 0, unbalanced = false;
    for (let index = 0; index < text.length; index++) {
      const character = text[index];
      if (character === '(') {
        if (depth === 0) start = index;
        depth++;
      } else if (character === ')' && depth) {
        depth--;
        if (depth === 0) {
          const note = clean(text.slice(start + 1, index)).replace(/\s+/g, ' ');
          if (note) notes.push(note);
          outside += ' ';
        }
      } else if (depth === 0) {
        outside += character;
        if (character === ')') unbalanced = true;
      }
    }
    // Preserve an unfinished annotation instead of silently losing the text.
    if (depth) { outside += text.slice(start); unbalanced = true; }
    return { text: clean(outside).replace(/[ \t]{2,}/g, ' '), notes, unbalanced };
  }

  function stripProductMarker(value) {
    // Only a leading list marker is removed; an internal hyphen is product data.
    return clean(value).replace(/^(?:[-–—•●]+[ \t]+)+/, '').trim();
  }

  function appendNote(fields, text) {
    const note = clean(text);
    if (note) fields.note += (fields.note ? '\n' : '') + note;
  }

  function uniqueIssues(issues) {
    return issues.filter((entry, index) => entry && entry.code &&
      issues.findIndex(other => other && other.code === entry.code) === index);
  }

  function validateDraft(draft) {
    if (!draft || typeof draft !== 'object') return [issue('missing_name', 'Vui lòng nhập tên khách.')];
    const issues = draft.reviewed ? [] : (draft.issues || []).filter(entry => !FIELD_ISSUES.has(entry.code));
    if (typeof draft.name !== 'string' || !draft.name.trim()) issues.push(issue('missing_name', 'Vui lòng nhập tên khách.'));
    if (typeof draft.item !== 'string' || !draft.item.trim()) issues.push(issue('missing_item', 'Vui lòng nhập tên sản phẩm.'));
    if (draft.priceBasis === 'unit') {
      issues.push(issue('missing_price', 'Đoạn này ghi giá mỗi sản phẩm. Vui lòng nhập thành tiền cả đơn.'));
    } else if (draft.amountVnd === null || draft.amountVnd === undefined || draft.amountVnd === '') {
      issues.push(issue('missing_price', 'Chưa có thành tiền. Vui lòng bổ sung.'));
    } else if (!Number.isSafeInteger(draft.amountVnd) || draft.amountVnd < 0 || draft.amountVnd > MAX_AMOUNT_VND) {
      issues.push(issue('invalid_amount', 'Thành tiền phải là số nguyên VND từ 0 đến 9.000.000.000.000.'));
    }
    if (!PAY.includes(draft.pay)) issues.push(issue('invalid_payment', 'Vui lòng chọn phương thức thanh toán hợp lệ.'));
    if (!DEL.includes(draft.del)) issues.push(issue('invalid_delivery', 'Vui lòng chọn trạng thái giao hàng hợp lệ.'));
    return uniqueIssues(issues);
  }

  function decimalNumber(text, grouped = true) {
    const value = String(text).replace(/\s/g, '');
    if (grouped && /^-?\d{1,3}(?:[.,]\d{3})+$/.test(value)) return Number(value.replace(/[.,]/g, ''));
    return Number(value.replace(',', '.'));
  }

  function scaleDecimal(text, multiplier) {
    const parts = String(text).match(/^(-?)(\d+)(?:[.,](\d+))?$/);
    if (!parts) return NaN;
    const fraction = parts[3] || '';
    const denominator = 10n ** BigInt(fraction.length);
    const numerator = (BigInt(parts[2]) * denominator + BigInt(fraction || '0')) *
      BigInt(multiplier) * (parts[1] ? -1n : 1n);
    // Exact integer arithmetic avoids 1.001k becoming 1000.9999999999999 VND.
    // Fractions smaller than a dong are invalid, never silently rounded away.
    return numerator % denominator === 0n ? Number(numerator / denominator) : NaN;
  }

  function moneyValue(raw) {
    const text = fold(raw);
    const compound = text.match(/^(-?\d+)\s*(?:trieu|tr)\s*(\d{1,3})\s*(?:k|nghin|ngan)$/);
    if (compound) return Number(compound[1]) * 1000000 + (compound[1].startsWith('-') ? -1 : 1) * Number(compound[2]) * 1000;
    const million = text.match(/^(-?\d+(?:[.,]\d+)?)\s*(?:trieu|tr)\s*(\d{1,3})?$/);
    if (million) {
      const base = scaleDecimal(million[1], 1000000);
      const fraction = million[2] ? scaleDecimal('0.' + million[2], 1000000) : 0;
      return base + (million[1].startsWith('-') ? -fraction : fraction);
    }
    const thousand = text.match(/^(-?\d+(?:[.,]\d+)?)\s*(?:k|nghin|ngan)$/);
    if (thousand) return scaleDecimal(thousand[1], 1000);
    return decimalNumber(text.replace(/(?:vnd|dong|d|₫)\s*$/, ''));
  }

  function findMoney(text, allowBare) {
    // Units are mandatory in free text except explicitly grouped VND. This keeps
    // color numbers, sizes, quantities, SPF values and phone numbers out of money.
    const pattern = /-?\d+\s*(?:triệu|trieu|tr)\s*\d{1,3}\s*(?:nghìn|nghin|ngàn|ngan|k)(?![\p{L}\p{N}])|-?\d+(?:[.,]\d+)?\s*(?:triệu|trieu|tr)\s*\d{1,3}(?!\d)|-?\d+(?:[.,]\d+)?\s*(?:triệu|trieu|tr|nghìn|nghin|ngàn|ngan|k)|-?(?:\d{1,3}(?:[., ]\d{3})+|\d+)\s*(?:đồng|dong|vnd|vnđ|₫|đ)|-?\d{1,3}(?:[.,]\d{3})+/giu;
    const matches = [];
    for (const match of String(text).matchAll(pattern)) {
      const before = text.slice(0, match.index);
      const after = text.slice(match.index + match[0].length);
      // A decimal match inside an SKU, phone, size or longer number is invalid.
      if (/[\p{L}\p{N}.,]$/u.test(before) || /^[\p{L}\p{N}]/u.test(after)) continue;
      // A shade followed by "đồng giá" is not a VND amount.
      if (/dong$/.test(fold(match[0])) && /^gia\b/.test(fold(after))) continue;
      const digits = match[0].replace(/\D/g, '');
      if (/^0\d{8,10}$/.test(digits) && !/(?:k|tr|đ|₫|vnd|ngh|ngà)/iu.test(match[0])) continue;
      matches.push({ raw: match[0], index: match.index, length: match[0].length, amount: moneyValue(match[0]) });
    }
    const bare = clean(text).replace(/^(?:giá|đơn giá|tổng(?: tiền)?|thành tiền)\s*[:：]\s*/iu, '');
    if (!matches.length && allowBare && /^-?\d+$/.test(bare)) {
      matches.push({ raw: bare, index: String(text).indexOf(bare), length: bare.length, amount: Number(bare), bare: true });
    }
    return matches;
  }

  function getStatuses(text) {
    const value = fold(text);
    const pays = [];
    const deliveries = [];
    if (/\b(?:chua thanh toan|chua ck|chua chuyen khoan)\b/.test(value)) pays.push('Chưa thanh toán');
    const paidText = value.replace(/\b(?:chua ck|chua chuyen khoan)\b/g, '');
    if (/\bcod\b/.test(paidText)) pays.push('COD');
    if (/\b(?:ck|chuyen khoan)\b/.test(paidText)) pays.push('CK');
    if (/\btien mat\b/.test(paidText)) pays.push('Tiền mặt');
    if (/\b(?:da huy|huy don)\b/.test(value)) deliveries.push('Đã hủy');
    if (/\bda giao\b/.test(value)) deliveries.push('Đã giao');
    if (/\b(?:chua giao|dang giao|cho giao|da dat hang)\b/.test(value)) deliveries.push('Chưa giao');
    const distinctPays = [...new Set(pays)];
    const distinctDeliveries = [...new Set(deliveries)];
    const issues = [];
    if (distinctPays.length > 1) issues.push(issue('conflicting_payment', 'Có nhiều cách thanh toán trong cùng đoạn. Hãy chọn lại và xác nhận đã kiểm tra.'));
    if (distinctDeliveries.length > 1) issues.push(issue('conflicting_delivery', 'Có nhiều trạng thái giao hàng trong cùng đoạn. Hãy chọn lại và xác nhận đã kiểm tra.'));
    return { pay: distinctPays.length === 1 ? distinctPays[0] : 'Chưa rõ',
      del: distinctDeliveries.length === 1 ? distinctDeliveries[0] : 'Chưa rõ', issues };
  }

  function statusOnly(line) {
    let value = fold(line);
    if (!/\b(?:cod|ck|chuyen khoan|tien mat|thanh toan|giao|huy|dat hang)\b/.test(value)) return false;
    value = value.replace(/\b(?:chua thanh toan|da thanh toan|chua chuyen khoan|da chuyen khoan|chuyen khoan|chua ck|da ck|tien mat|da dat hang|chua giao|dang giao|cho giao|da giao|da huy|huy don|ship cod|cod|ck|ship)\b/g, '');
    return !value.replace(/[\s()[\]{}\-–—:;,/|.!]+/g, '');
  }

  function splitTrailingStatuses(item) {
    // Only remove a suffix whose entire content is known status vocabulary.
    // Product words elsewhere (e.g. a brand named CK) remain untouched.
    const boundary = /\s+(?:[(\[]\s*)?(?:ship|cod|ck|đã|chưa|đang|chờ|tiền|hủy|da|chua|dang|cho|tien|huy)(?=\s|[)\]\-–—:;,.]|$)/giu;
    for (const match of item.matchAll(boundary)) {
      const suffix = item.slice(match.index).trim();
      if (statusOnly(suffix)) return { item: item.slice(0, match.index).trim(), statuses: suffix };
    }
    return { item, statuses: '' };
  }

  function splitTrailingDetails(text) {
    let item = text;
    const notes = [], statuses = [], issues = [];
    // These are complete operational phrases, not arbitrary words after a
    // price. Preserve negation and the entire collection instruction verbatim.
    const boundary = /(?:^|\s+|[,;]\s*)(?=(?:(?:ngày\s+mai|ngay\s+mai|hôm\s+nay|hom\s+nay|tối\s+nay|toi\s+nay|mai|chưa|chua|đã|da)\s+(?:đóng|dong)\b|(?:(?:chưa|chua|không|khong|chỉ|chi|cần|can|còn|con|sẽ|se|phải|phai|muốn|muon)\s+)*thu\s+cod\b))/giu;
    while (item) {
      const trailing = splitTrailingStatuses(item);
      if (trailing.statuses) { statuses.unshift(trailing.statuses); item = trailing.item; continue; }
      let found = null;
      for (const match of item.matchAll(boundary)) {
        const suffix = clean(item.slice(match.index)).replace(/^[,;]\s*/, '');
        const value = fold(suffix).replace(/[.!;]+$/u, '').trim();
        const packing = /^(?:ngay mai|hom nay|toi nay|mai|chua|da)\s+dong(?:\s+(?:hang|goi|don))?$/.test(value);
        const collection = /^(?:(?:chua|khong|chi|can|con|se|phai|muon)\s+)*thu\s+cod\b/.test(value);
        const money = collection ? findMoney(suffix, false) : [];
        const collectionPrefix = money.length === 1 ? fold(suffix.slice(0, money[0].index)) : '';
        const collectionSuffix = money.length === 1 ? fold(suffix.slice(money[0].index + money[0].length)).replace(/[.!;]+$/u, '').trim() : '';
        // A collection clause cannot swallow a later unpriced product. Only
        // a short, recognized reason can follow its amount; all other text
        // stays in the unresolved product source for AI/manual review.
        const validCollection = collection && money.length === 1 &&
          /^(?:(?:chua|khong|chi|can|con|se|phai|muon)\s+)*thu\s+cod\s*[:：]?$/.test(collectionPrefix) &&
          /^(?:(?:tien|phi)\s+)?(?:tui(?:\s+hang)?|ship|van chuyen|giao hang)?$/.test(collectionSuffix) &&
          Number.isSafeInteger(money[0].amount) && money[0].amount >= 0 && money[0].amount <= MAX_AMOUNT_VND;
        if (!packing && !validCollection) continue;
        found = { start: match.index, suffix, collection };
        break;
      }
      if (!found) break;
      notes.unshift(found.suffix);
      if (found.collection) issues.push(issue('balance_review', 'Đã giữ riêng số tiền thu COD trong ghi chú. Hãy kiểm tra khoản cần thu và lịch sử thanh toán trước khi thêm.'));
      item = item.slice(0, found.start).replace(/[\s,;]+$/u, '');
    }
    return { item, statuses: statuses.join(' '), notes, issues: uniqueIssues(issues), noteMoneyCount: notes.reduce((count, note) => count + findMoney(note, false).length, 0) };
  }

  function inlineProductTotal(text, quantityText) {
    const groups = text.split(/\s+[-–—]\s+/u);
    if (groups.length < 2 || groups.length > 50 || hasMultipleQuantity('', quantityText)) return null;
    const rows = [];
    for (const group of groups) {
      const tokens = findMoney(group, false);
      if (tokens.length !== 1) return null;
      const token = tokens[0], prefix = clean(group.slice(0, token.index));
      if (!prefix || !/[\p{L}]/u.test(prefix) || clean(group.slice(token.index + token.length)).replace(/[.!;]+$/u, '') ||
          !Number.isSafeInteger(token.amount) || token.amount < 0 || token.amount > MAX_AMOUNT_VND ||
          isUnitPrice(group) || (hasMultipleQuantity(group) && !hasExplicitTotal(group)) ||
          /\b(?:coc|ship|phi|giam|bot|tong|thanh tien|con|thu|cod|chua|khong|ck|chuyen khoan|thanh toan|mua|lay|dat|chot|order)\b/.test(fold(prefix))) return null;
      rows.push({ item: removeMoney(group), amount: token.amount });
    }
    const total = rows.reduce((sum, row) => sum + BigInt(row.amount), 0n);
    if (total > BigInt(MAX_AMOUNT_VND)) return null;
    const format = value => new Intl.NumberFormat('vi-VN').format(value) + 'đ';
    return { item: rows.map(row => row.item).join(' + '), amount: Number(total),
      note: rows.map(row => row.item + ': ' + format(row.amount)).join(' + ') + '; Tổng đơn: ' + format(Number(total)) };
  }

  function isUnitPrice(text, hint) {
    const value = fold(text);
    return hint === 'unit' || /(?:\/\s*(?:cay|sp|san pham|cai|chiec|hop|thoi|mon|bo|lo|tuyp|chai)\b)|\b(?:don gia|moi\s+(?:cay|sp|san pham|cai|chiec|hop|thoi|mon|bo|lo|tuyp|chai))\b/.test(value);
  }

  function hasMultipleQuantity(text, quantityText) {
    const value = fold(text), explicit = clean(quantityText);
    if (/^[1-9]\d*$/.test(explicit) && Number(explicit) > 1) return true;
    const countWords = '(?:hai|ba|bon|nam|sau|bay|tam|chin|muoi)';
    if (new RegExp('^' + countWords + '$').test(fold(explicit)) ||
        new RegExp('(?:^|[\\s,;:(])' + countWords + '\\s+(?:cay|sp|san pham|cai|chiec|hop|thoi|mon|bo|lo|tuyp|chai)\\b').test(value) ||
        new RegExp('^\\s*' + countWords + '\\s+(?:son|kem|tui|serum|phan|nuoc hoa)\\b').test(value)) return true;
    // Count words and x2 are quantities; shade 029, 30ml and SKU strings are not.
    const patterns = [
      /(?:^|[\s,;:(])([1-9]\d*)\s*(?:cay|sp|san pham|cai|chiec|hop|thoi|mon|bo|lo|tuyp|chai)\b/g,
      /(?:^|[\s,;:(])(?:x|×)\s*([1-9]\d*)(?=$|[\s,;:)])/g,
      /(?:^|[\s,;:(])([1-9]\d*)\s*(?:x|×)(?=\s|$)/g,
      /^\s*([1-9]\d*)\s+(?:son|kem|tui|serum|phan|nuoc hoa)\b/g
    ];
    return patterns.some(pattern => [...value.matchAll(pattern)].some(match => Number(match[1]) > 1));
  }

  function hasExplicitTotal(text, hint) {
    if (hint === 'total') return true;
    return findMoney(text, false).some(token =>
      /\b(?:tong(?: tien)?|thanh tien|ca don|tron don|ca\s+[1-9]\d*(?:\s+(?:cay|sp|san pham|cai|chiec|hop|thoi|mon|bo|lo|tuyp|chai))?)\s*[:=]?\s*(?:la\s*)?$/.test(fold(text.slice(0, token.index))) ||
      /^\s*(?:cho\s+)?ca\s+(?:don|[1-9]\d*(?:\s+(?:cay|sp|san pham|cai|chiec|hop|thoi|mon|bo|lo|tuyp|chai))?)(?=$|[\s,;.!])/.test(fold(text.slice(token.index + token.length))));
  }

  function removeMoney(text) {
    let result = text;
    const matches = findMoney(text, false);
    for (let i = matches.length - 1; i >= 0; i--) {
      const match = matches[i];
      result = result.slice(0, match.index) + result.slice(match.index + match.length);
    }
    return result.replace(/\/\s*(?:cây|sp|sản phẩm|cái|chiếc|hộp|thỏi|món|bộ|lọ|tuýp|chai)\b/giu, '')
      .replace(/(?:đơn giá|giá mỗi|tổng(?: tiền)?|thành tiền|cả đơn|cả\s+\d+)\s*[:=]?\s*$/iu, '')
      .replace(/\s*[-–—:;,=]+\s*$/, '').replace(/\s{2,}/g, ' ').trim();
  }

  function headerField(cell) {
    const value = fold(cell).replace(/\([^)]*\)/g, '').trim();
    if (/^(?:ten khach(?: hang)?|khach(?: hang)?|nguoi mua|name|customer)$/.test(value)) return 'name';
    if (/^(?:san pham|ten hang|hang|item|product)$/.test(value)) return 'item';
    if (/^(?:gia|don gia|thanh tien|tong(?: tien)?|so tien|amount|price)$/.test(value)) return 'price';
    if (/^(?:sl|so luong|quantity|qty)$/.test(value)) return 'quantity';
    if (/^(?:thanh toan|phuong thuc(?: thanh toan)?|payment|pay)$/.test(value)) return 'pay';
    if (/^(?:giao hang|trang thai(?: giao hang)?|delivery|del)$/.test(value)) return 'del';
    if (/^(?:ghi chu|note)$/.test(value)) return 'note';
    return null;
  }

  function splitCells(line) {
    return line.includes('\t') ? line.split('\t').map(clean) : line.split('|').map(clean);
  }

  function parseRow(line, headers) {
    const cells = splitCells(line);
    const fields = { name: '', item: '', price: '', note: '', statuses: '', issues: [] };
    if (headers) {
      cells.forEach((cell, index) => {
        const field = headers[index] && headers[index].field;
        if (!cell) return;
        if (field === 'pay' || field === 'del') fields.statuses += ' ' + cell;
        else if (field === 'quantity') { fields.quantityText = cell; appendNote(fields, 'Số lượng: ' + cell); }
        else if (field === 'note') appendNote(fields, cell);
        else if (field) fields[field] = cell;
        else {
          fields.note += (fields.note ? '\n' : '') + cell;
          fields.issues.push(issue('extra_columns', 'Có cột chưa nhận diện; nội dung được giữ trong ghi chú. Hãy kiểm tra.'));
        }
      });
      const priceHeader = headers.find(header => header.field === 'price');
      if (priceHeader) {
        if (/\bdon gia\b/.test(fold(priceHeader.label))) fields.priceHint = 'unit';
        if (/\b(?:thanh tien|tong)\b/.test(fold(priceHeader.label))) fields.priceHint = 'total';
        if (/\b(?:nghin|ngan)\b|\(k\)/.test(fold(priceHeader.label)) && /^\d+(?:[.,]\d+)?$/.test(fields.price)) fields.price += 'k';
        else if ((/\b(?:vnd|dong)\b/.test(fold(priceHeader.label)) || /₫|(?:^|[\s(])đ(?:$|[\s)])/i.test(priceHeader.label)) && /^\d+$/.test(fields.price)) fields.price += 'đ';
      }
    } else {
      fields.name = cells[0] || '';
      fields.item = cells[1] || '';
      fields.price = cells[2] || '';
      fields.statuses = cells.slice(3).join(' ');
      fields.note = cells.slice(3).filter(cell => cell && !statusOnly(cell)).join('\n');
      if (cells.length > 5) fields.issues.push(issue('extra_columns', 'Có thêm cột chưa nhận diện. Hãy kiểm tra nội dung gốc.'));
    }
    return fields;
  }

  // Only split at a plausible customer + purchase verb outside annotations.
  // An unclear suffix is left for AI rather than silently guessing.
  function naturalOrder(line) {
    if (statusOnly(line)) return null;
    const outside = extractParenthetical(line).text;
    const match = outside.match(/^([\p{L}\p{M}][\p{L}\p{M}0-9 ._'’@-]{0,119}?)\s+(?:mua|lấy|lay|đặt|dat|chốt|chot|order)\s+(.+)$/iu);
    if (!match || match[1].trim().split(/\s+/).length > 8 || findMoney(match[1], false).length ||
        /^(?:da|chua|dang|vua|se|nho|can|ghi chu|note|khach|nguoi)\b/.test(fold(match[1]))) return null;
    const name = clean(match[1]), item = clean(match[2]);
    const trailing = splitTrailingDetails(item);
    const tokens = findMoney(trailing.item, false);
    const terminal = (tokens.length === 1 && !clean(trailing.item.slice(tokens[0].index + tokens[0].length))) || !!inlineProductTotal(trailing.item);
    const repeatedVerb = /\s+(?:mua|lấy|lay|đặt|dat|chốt|chot|order)\s+/iu.test(item);
    return { name, item, reliable: terminal && !repeatedVerb && !!removeMoney(trailing.item) };
  }

  function parseBlock(lines) {
    const fields = { name: '', item: '', price: '', note: '', statuses: '', issues: [] };
    const ordinary = [];
    for (const line of lines) {
      const normalized = fold(line);
      if (statusOnly(line)) { fields.statuses += ' ' + line; continue; }
      const detail = splitTrailingDetails(line);
      if (!detail.item && detail.notes.length) {
        detail.notes.forEach(note => appendNote(fields, note));
        fields.noteMoneyCount = (fields.noteMoneyCount || 0) + detail.noteMoneyCount;
        fields.statuses += ' ' + detail.notes.join(' ') + ' ' + detail.statuses;
        fields.issues.push(...detail.issues);
        continue;
      }
      const annotation = extractParenthetical(line);
      if (annotation.notes.length && !annotation.text && !annotation.unbalanced) continue;
      if (/^(?:(?:ten\s+)?khach(?:\s+hang)?|nguoi mua|ten)\s*[:：]/.test(normalized)) {
        fields.name = clean(line.slice(line.search(/[:：]/) + 1)); continue;
      }
      if (/^(?:san pham|ten hang|hang)\s*[:：]/.test(normalized)) {
        if (fields.item) fields.issues.push(issue('unparsed_text', 'Có nhiều dòng sản phẩm trong cùng đoạn. Hãy kiểm tra.'));
        fields.item += (fields.item ? '; ' : '') + clean(line.slice(line.search(/[:：]/) + 1)); continue;
      }
      if (/^(?:sl|so luong)\s*[:：]/.test(normalized)) { fields.quantityText = clean(line.slice(line.search(/[:：]/) + 1)); appendNote(fields, line); continue; }
      if (/^(?:gia|don gia|tong(?: tien)?|thanh tien)\s*[:：]/.test(normalized)) {
        fields.price += (fields.price ? ' ' : '') + line;
        continue;
      }
      if (/^(?:ghi chu|note|dia chi|dc|sdt|dien thoai|so dien thoai)\s*[:：]/.test(normalized)) {
        fields.note += (fields.note ? '\n' : '') + line; continue;
      }
      ordinary.push(line);
    }
    const natural = !fields.name && !fields.item && ordinary.length ? naturalOrder(ordinary[0]) : null;
    if (natural) {
      if (natural.reliable) {
        fields.name = natural.name;
        fields.item = natural.item;
        ordinary.shift();
      } else {
        fields.item = ordinary.shift();
        fields.issues.push(issue('unparsed_text', 'Câu đặt hàng chưa tách chắc chắn. Em Kem sẽ hỗ trợ kiểm tra.'));
      }
    } else {
      if (!fields.name && ordinary.length >= 2) fields.name = ordinary.shift();
      if (!fields.item && ordinary.length) fields.item = ordinary.shift();
    }
    if (ordinary.length) {
      fields.note += (fields.note ? '\n' : '') + ordinary.join('\n');
      fields.extraText = ordinary.join('\n');
      fields.issues.push(issue('unparsed_text', 'Còn dòng chưa tách chắc chắn; đã giữ trong ghi chú. Hãy kiểm tra hoặc tách các đơn bằng dòng trống.'));
    }
    return fields;
  }

  // V4: only calculate when the entire source matches an explicit arithmetic
  // grammar. Unknown fragments, ambiguous unit prices and deposits above total
  // fall back to the existing AI/review path. Never infer quantities or prices.
  function explicitMoney(value) {
    const s = clean(value), matches = findMoney(s, false);
    return matches.length === 1 && matches[0].raw.trim() === s &&
      Number.isSafeInteger(matches[0].amount) && matches[0].amount >= 0 ? matches[0].amount : null;
  }
  // V5: extract explicit financial roles, then calculate using integer VND.
  // Unknown or contradictory clauses fall through to AI/manual review.
  function calculatedOrder(source, index) {
    const annotations = extractParenthetical(source);
    if (annotations.unbalanced || /[\n\t|]/.test(source)) return null;
    const natural = naturalOrder(annotations.text.replace(/[.!?。！？]+\s*$/u, '').trim());
    if (!natural) return null;
    const parts = []; let partStart = 0;
    for (let i = 0; i < natural.item.length; i++) {
      const c = natural.item[i];
      if (c === ';' || (c === ',' && !(/\d/.test(natural.item[i-1]||'') && /\d/.test(natural.item[i+1]||'')))) {
        parts.push(clean(natural.item.slice(partStart,i))); partStart=i+1;
      }
    }
    parts.push(clean(natural.item.slice(partStart)));
    if (parts.length < 2 || parts.some(p=>!p)) return null;
    const rows=[], statusesText=[];
    let deposit=null, discount=null, shipping=null, stated=null, statedCOD=null, financeStarted=false;
    const unit='(?:cây|thỏi|chai|lọ|hộp|cái|chiếc|sản phẩm|sp|tuýp|bộ)';
    function readProduct(value) {
      if (/\s+(?:mua|lấy|lay|đặt|dat|chốt|chot|order)\s+/iu.test(value) ||
          /^(?:khách|chị|anh|bé|cô|em|cọc|ship|giảm|bớt|tổng|thành tiền|còn|phí|đã|chưa)\s/iu.test(value)) return null;
      const tokens=findMoney(value,false);
      if (tokens.length!==1) return null;
      const token=tokens[0],amount=explicitMoney(token.raw);
      if (amount===null) return null;
      let item=clean(value.slice(0,token.index)),suffix=clean(value.slice(token.index+token.length));
      const unitSuffix=new RegExp('^/\\s*'+unit+'$','iu').test(suffix);
      const same=item.match(/^(.+?)\s+(\d{2,4})\s+và\s+(\d{2,4})\s+(?:mỗi\s+(?:cây|thỏi|chai|lọ|hộp|cái|chiếc|sản phẩm|sp)|đồng\s+giá)$/iu);
      if (same) {
        const counted=same[1].match(/^([1-9]\d*)\s+(.+)$/u);
        if (same[2]===same[3] || (suffix&&!unitSuffix)) return null;
        let base=same[1];
        if (counted) {
          if (Number(counted[1])!==2 || !unitSuffix) return null;
          base=counted[2];
        }
        if (hasMultipleQuantity(base)) return null;
        base=clean(base.replace(/\s+màu$/iu,''));
        if (!base) return null;
        return [{item:base+' '+same[2],amount},{item:base+' '+same[3],amount}];
      }
      const count=item.match(/^([1-9]\d*)\s+(.+)$/u);
      if (unitSuffix && count && hasMultipleQuantity(item)) {
        const n=Number(count[1]),total=n*amount;
        if (!Number.isSafeInteger(total)||total>MAX_AMOUNT_VND||n>10000||/\bvà\b|\+/iu.test(count[2])) return null;
        return [{item:clean(count[2])+' x'+n,amount:total}];
      }
      if (isUnitPrice(value)||(hasMultipleQuantity(value)&&!hasExplicitTotal(value))) return null;
      if (suffix&&!/^(?:loại|size|dung tích)\s+\d+(?:[.,]\d+)?\s*(?:ml|g|kg|l)$/iu.test(suffix)) return null;
      item=clean(item.replace(/\s+(?:giá|tổng|thành tiền)$/iu,''));
      if (!item||/\b(?:và|thêm)\b|\+/iu.test(item)) return null;
      return [{item:item+(suffix?' '+suffix:''),amount}];
    }
    for (let i=0;i<parts.length;i++) {
      const part=parts[i];let match;
      if ((match=part.match(/^(?:khách\s+)?(?:đã\s+)?cọc\s+(.+?)(?:\s+rồi)?$/iu))) {
        if (!rows.length||deposit!==null||(deposit=explicitMoney(match[1]))===null) return null;
        financeStarted=true;
      } else if ((match=part.match(/^(?:giảm(?:\s+giá)?|bớt)(?:\s+(?:cho\s+)?khách)?\s+(.+)$/iu))) {
        if (!rows.length||discount!==null||(discount=explicitMoney(match[1]))===null) return null;
        financeStarted=true;
      } else if ((match=part.match(/^(?:phí\s+ship|tiền\s+ship|ship|phí\s+vận\s+chuyển)\s+(.+)$/iu))&&explicitMoney(match[1])!==null) {
        if (!rows.length||shipping!==null) return null;
        shipping=explicitMoney(match[1]);financeStarted=true;
      } else if (/^(?:miễn phí ship|free ship|freeship)$/iu.test(part)) {
        if (!rows.length||shipping!==null) return null;
        shipping=0;financeStarted=true;
      } else if ((match=part.match(/^(?:tổng(?:\s+(?:tiền|đơn|cộng))?|thành tiền)\s*[:：]?\s*(.+)$/iu))) {
        if (!rows.length||stated!==null||(stated=explicitMoney(match[1]))===null) return null;
        financeStarted=true;
      } else if ((match=part.match(/^(?:phần\s+)?còn\s+(?:lại|thu|phải thu)\s+COD(?:\s+(.+))?$/iu))) {
        if (!rows.length||statusesText.some(x=>/\bcod\b/i.test(x))) return null;
        if (match[1]&&(statedCOD=explicitMoney(match[1]))===null) return null;
        statusesText.push(part);financeStarted=true;
      } else if (statusOnly(part)||/^(?:hàng\s+)?đã\s+đặt(?:\s+hàng)?$/iu.test(part)||
          /^(?:(?:mai|ngày mai|hôm nay|tối nay)\s+)?(?:ship|gửi|giao)\s+COD$/iu.test(part)) {
        if (!rows.length) return null;
        statusesText.push(/^(?:hàng\s+)?đã\s+đặt(?:\s+hàng)?$/iu.test(part)?'Đã đặt hàng':part);
        financeStarted=true;
      } else {
        if (financeStarted) return null;
        const product=clean(part.replace(/^thêm\s+/iu,''));
        if (i&&product===part&&!/^(?:son|kem|serum|phấn|nước hoa|sữa rửa mặt|tẩy trang|mặt nạ)\s+/iu.test(product)) return null;
        const extracted=readProduct(product);
        if (!extracted) return null;
        rows.push(...extracted);
      }
    }
    if (!rows.length||(rows.length<2&&deposit===null&&discount===null&&shipping===null&&stated===null)) return null;
    const subtotal=rows.reduce((sum,row)=>sum+BigInt(row.amount),0n);
    const totalBig=subtotal-BigInt(discount??0)+BigInt(shipping??0);
    if (subtotal>BigInt(MAX_AMOUNT_VND)||totalBig<0n||totalBig>BigInt(MAX_AMOUNT_VND)||(discount!==null&&BigInt(discount)>subtotal)) return null;
    const total=Number(totalBig),remaining=total-(deposit??0);
    if (remaining<0||(stated!==null&&stated!==total)||(statedCOD!==null&&statedCOD!==remaining)) return null;
    const fmt=v=>new Intl.NumberFormat('vi-VN').format(v)+'đ';
    const note=[...annotations.notes];
    const calculation=[rows.map(row=>row.item+': '+fmt(row.amount)).join(' + ')+' = '+fmt(Number(subtotal))];
    if (discount!==null) note.push('Giảm giá: '+fmt(discount));
    if (shipping!==null) note.push('Phí ship: '+fmt(shipping));
    if (discount!==null||shipping!==null) calculation.push('Tổng đơn: '+fmt(total));
    if (deposit!==null) note.push('Đã cọc: '+fmt(deposit),'Còn phải thu: '+fmt(remaining));
    note.push(...statusesText);
    const statuses=getStatuses(statusesText.concat(annotations.notes.filter(n=>!/^(?:thread|threads|fb|facebook|ig|instagram)\b/.test(fold(n)))).join(' '));
    const draft={id:'quick-draft-'+(index+1),sourceText:source,name:natural.name,item:rows.map(row=>row.item).join(' + '),
      amountVnd:total,candidateAmountVnd:total,priceBasis:'total',pay:statuses.pay,del:statuses.del,note:note.join('\n'),calculation:calculation.join('\n'),
      issues:[issue('calculated_total','Thành tiền được tính từ các giá ghi rõ. Kiểm tra phép tính trước khi thêm.'),...statuses.issues]};
    draft.issues=validateDraft(draft);
    return draft;
  }

  function hasUnpricedAddition(text, token) {
    return /^\s*[,;]?\s*(?:\+|thêm\s+|them\s+|và\s+|va\s+)\s*\S/iu.test(text.slice(token.index + token.length));
  }

  function makeDraft(fields, sourceText, index) {
    const calculated = calculatedOrder(sourceText, index);
    if (calculated) return calculated;
    const annotations = extractParenthetical(sourceText);
    const customer = extractParenthetical(fields.name);
    const product = extractParenthetical(fields.item);
    const price = extractParenthetical(fields.price);
    const trailing = splitTrailingDetails(stripProductMarker(product.text));
    // Social account handles remain notes, even when a handle contains "ck".
    const statusNotes = annotations.notes.filter(note => !/^(?:thread|threads|fb|facebook|ig|instagram)\b/.test(fold(note)));
    const statuses = getStatuses(extractParenthetical(fields.statuses).text + ' ' + trailing.statuses + ' ' + trailing.notes.join(' ') + ' ' + statusNotes.join(' '));
    const itemMoney = findMoney(trailing.item, false);
    const priceMoney = findMoney(price.text, true);
    const extraMoney = findMoney(extractParenthetical(fields.extraText).text, false);
    const customerMoney = findMoney(customer.text, false);
    const allMoney = itemMoney.concat(priceMoney, extraMoney, customerMoney);
    const inline = !price.text && !fields.extraText && !customerMoney.length && !annotations.unbalanced ? inlineProductTotal(trailing.item, fields.quantityText) : null;
    if (customerMoney.length) fields.issues.push(issue('unparsed_text', 'Tên khách chứa số tiền; có thể nhiều đơn đã bị gộp. Hãy kiểm tra nội dung gốc.'));
    // An explicit monetary token lost during parsing must prevent automatic selection.
    const sourceMoney = findMoney(annotations.text, false);
    const accountedMoney = allMoney.filter(entry => !entry.bare).length + trailing.noteMoneyCount + (fields.noteMoneyCount || 0);
    if (sourceMoney.length > accountedMoney) {
      fields.issues.push(issue('unaccounted_money', 'Có số tiền trong nguồn chưa được đối chiếu với đơn hàng.'));
      fields.issues.push(issue('unparsed_text', 'Có số tiền trong nguồn chưa được đối chiếu. Hãy kiểm tra nội dung gốc.'));
    }
    const candidate = inline ? inline.amount : allMoney.length ? allMoney[0].amount : null;
    const missingUnit = allMoney.length === 1 && allMoney[0].bare;
    let basis = inline ? 'total' : allMoney.length === 1 && !missingUnit ?
      (isUnitPrice(trailing.item + ' ' + price.text, fields.priceHint) ? 'unit' : 'total') : 'missing';
    const incompleteInline = !inline && trailing.item.split(/\s+[-–—]\s+/u).slice(0, -1).some(group => findMoney(group, false).length);
    if (incompleteInline && basis === 'total') {
      basis = 'missing';
      fields.issues.push(issue('unparsed_text', 'Có nhóm sản phẩm hoặc khoản tiền sau dấu phân cách chưa được xác minh. Hãy kiểm tra thành tiền cả đơn.'));
    }
    const priceText = trailing.item + ' ' + price.text;
    if ((itemMoney.length === 1 && hasUnpricedAddition(trailing.item, itemMoney[0])) ||
        (priceMoney.length === 1 && hasUnpricedAddition(price.text, priceMoney[0]))) {
      basis = 'missing';
      fields.issues.push(issue('ambiguous_price_scope', 'Có món thêm sau số tiền. Hãy nhập tổng đã gồm món thêm.'));
    }
    if (basis === 'total' && !inline && (financialLine(trailing.item) || financialLine(price.text) || extraMoney.length)) {
      basis = 'missing';
      fields.issues.push(issue('unaccounted_money', 'Số tiền chưa xác định là giá hàng hay khoản thu riêng. Hãy kiểm tra thành tiền.'));
    }
    if (basis === 'total' && hasMultipleQuantity(priceText, fields.quantityText) && !hasExplicitTotal(priceText, fields.priceHint)) {
      basis = 'missing';
      fields.issues.push(issue('ambiguous_price_scope', 'Có nhiều sản phẩm nhưng chưa rõ giá mỗi sản phẩm hay thành tiền cả đơn. Hãy kiểm tra trước khi thêm.'));
    }
    const originalNote = extractParenthetical(fields.note).text;
    const noteParts = annotations.notes.concat(originalNote && !/^(?:ghi chú|note)\s*[:：]\s*$/iu.test(originalNote) ? [originalNote] : [], trailing.notes);
    const draft = {
      id: 'quick-draft-' + (index + 1), sourceText,
      name: customer.text.replace(/^\d+[.)]\s+/, ''),
      item: inline ? inline.item : removeMoney(trailing.item),
      amountVnd: (inline || allMoney.length === 1) && !missingUnit && basis === 'total' && !customerMoney.length && sourceMoney.length <= accountedMoney ? candidate : null,
      candidateAmountVnd: candidate, priceBasis: basis,
      pay: statuses.pay, del: statuses.del, note: noteParts.join('\n'),
      calculation: inline?.note || '',
      issues: (fields.issues || []).concat(statuses.issues, trailing.issues)
    };
    if (annotations.unbalanced) draft.issues.push(issue('unmatched_parentheses', 'Có dấu ngoặc chưa khép đúng; nội dung được giữ nguyên. Hãy kiểm tra tên, sản phẩm và ghi chú.'));
    if (missingUnit) draft.issues.push(issue('ambiguous_money_unit', 'Số tiền chưa ghi đơn vị (đồng hay nghìn đồng). Hãy nhập đúng thành tiền và xác nhận đã kiểm tra.'));
    if (inline) draft.issues.push(issue('calculated_total', 'Thành tiền được cộng từ các nhóm sản phẩm ghi rõ giá. Hãy kiểm tra phép tính trong ghi chú trước khi thêm.'));
    else if (allMoney.length > 1) draft.issues.push(issue('multiple_money', 'Có nhiều số tiền trong đoạn. Hãy nhập đúng thành tiền và xác nhận đã kiểm tra.'));
    draft.issues = validateDraft(draft);
    return draft;
  }


  function parseListProduct(text, priceCell = '', priceHint = '', quantityText = '') {
    const annotation = extractParenthetical(text);
    const trailing = splitTrailingDetails(annotation.text);
    const productText = stripProductMarker(trailing.item);
    const tokens = findMoney(productText, false);
    const issues = [...trailing.issues];
    let item = productText, amount = null, moneyCount = 0, addition = false;
    const unitPrice = priceHint === 'unit' || isUnitPrice(productText, priceHint);
    if (financialLine(productText)) {
      issues.push(issue('unaccounted_money', 'Dòng này có thể là khoản thu riêng. Hãy kiểm tra trước khi tính tổng.'));
      item = removeMoney(productText);
    } else if (tokens.length > 1) {
      issues.push(issue('multiple_money', 'Dòng sản phẩm có nhiều số tiền chưa phân vai trò.'));
      item = removeMoney(productText);
    } else if (tokens.length === 1) {
      const suffix = clean(productText.slice(tokens[0].index + tokens[0].length)).replace(/[.!?;]+$/u, '');
      item = removeMoney(productText);
      addition = hasUnpricedAddition(productText, tokens[0]);
      if (unitPrice || (hasMultipleQuantity(productText, quantityText) && !hasExplicitTotal(productText, priceHint))) issues.push(issue('ambiguous_price_scope', 'Dòng này chưa xác định rõ giá mỗi sản phẩm hay thành tiền của cả nhóm sản phẩm.'));
      else if (addition && explicitMoney(tokens[0].raw) !== null) moneyCount = 1; // A component price, never the whole bundle.
      else if (suffix) issues.push(issue('unparsed_text', 'Còn nội dung sau số tiền của sản phẩm chưa được nhận diện.'));
      else if (item && explicitMoney(tokens[0].raw) !== null) { amount = tokens[0].amount; moneyCount = 1; }
      else issues.push(issue('invalid_amount', 'Giá sản phẩm không hợp lệ.'));
    }
    if (priceCell) {
      const priceAnnotation = extractParenthetical(priceCell);
      const priceTokens = findMoney(priceAnnotation.text, true);
      if (!item || tokens.length || amount !== null || priceTokens.length !== 1 || unitPrice || priceTokens[0].bare ||
          (hasMultipleQuantity(productText, quantityText) && priceHint !== 'total')) {
        issues.push(issue('unparsed_text', 'Giá ở cột riêng bị trùng hoặc chưa xác định được vai trò.'));
      } else if (explicitMoney(priceAnnotation.text) !== null) { amount = priceTokens[0].amount; moneyCount = 1; }
      else issues.push(issue('invalid_amount', 'Giá sản phẩm không hợp lệ.'));
    }
    return { item: clean(item), amount, addition, knownAmount: addition && moneyCount ? tokens[0].amount : amount,
      notes: addition ? [...trailing.notes, productText] : trailing.notes, statuses: trailing.statuses + ' ' + trailing.notes.join(' '),
      moneyCount: moneyCount + trailing.noteMoneyCount, issues, unbalanced: annotation.unbalanced };
  }

  function parseLabeledTotal(line) {
    const annotation = extractParenthetical(line);
    const text = annotation.text.replace(/[.!?。！？]+\s*$/u, '').trim();
    const match = text.match(/^(?:tổng(?:\s+(?:tiền|đơn|cộng))?|thành tiền|total)(?=\s|[:：=]|\d|$)\s*[:：=]?\s*(.*)$/iu);
    if (!match) return null;
    const amount = explicitMoney(match[1]);
    return { amount, valid: amount !== null && amount <= MAX_AMOUNT_VND && !annotation.unbalanced };
  }

  // Only whole, explicitly labelled lines can change the payable total.
  // Deposits and COD are evidence about payment, never additional products.
  function financialLine(line) {
    const text = extractParenthetical(line).text;
    const labels = {
      deposit: /^(?:khach\s+)?(?:da\s+)?coc\b/,
      shipping: /^(?:(?:phi|tien)\s+)?(?:ship|van chuyen|giao hang)\b/,
      discount: /^(?:giam(?: gia)?|bot)\b/,
      balance: /^(?:(?:con (?:lai |phai )?)?thu cod|con(?: lai)?(?: cod)?|cod)\b/
    };
    const tokens = findMoney(text, false);
    if (!tokens.length) return null;
    const prefix = fold(text.slice(0, tokens[0].index)).replace(/[:：=]$/, '').trim();
    const role = Object.keys(labels).find(key => labels[key].test(prefix));
    if (!role && !/\b(?:coc|tra truoc|ship|cuoc|phi|giam|bot|voucher|chiet khau|cod|thu ho|con lai|thanh toan|da ck|hoa hong)\b/.test(prefix)) return null;
    const suffix = fold(text.slice(tokens[0].index + tokens[0].length)).replace(/[.!;]+$/, '');
    const valid = role && tokens.length === 1 && !prefix.replace(labels[role], '').trim() &&
      (!suffix || (role === 'balance' && suffix === 'cod') || (role === 'deposit' && suffix === 'ck')) &&
      explicitMoney(tokens[0].raw) !== null && tokens[0].amount <= MAX_AMOUNT_VND;
    return { role, amount: valid ? tokens[0].amount : null };
  }

  function makeMultilineDraft(pending, index) {
    const fields = pending.fields;
    const customer = extractParenthetical(fields.name);
    const sourceText = pending.sourceLines.join('\n');
    const annotations = extractParenthetical(sourceText);
    const products = pending.products.map(product => parseListProduct(product.text, product.price, product.priceHint, product.quantityText));
    const items = products.filter(product => product.item);
    const issues = [...(fields.issues || []), ...products.flatMap(product => product.issues)];
    if (annotations.unbalanced || products.some(product => product.unbalanced)) issues.push(issue('unmatched_parentheses', 'Có dấu ngoặc chưa khép đúng trong dòng sản phẩm.'));
    if (!items.length) issues.push(issue('missing_item', 'Vui lòng nhập ít nhất một sản phẩm.'));
    if (items.length !== products.length) issues.push(issue('unparsed_text', 'Có dòng chưa xác định được sản phẩm. Hãy đối chiếu nội dung gốc.'));
    const allPriced = items.length === products.length && items.every(product => product.amount !== null);
    const { shipping = 0, discount = 0, deposit, balance } = pending.finance;
    const subtotal = items.reduce((value, product) => value + BigInt(product.knownAmount ?? 0), 0n);
    const sum = allPriced ? subtotal + BigInt(shipping) - BigInt(discount) : null;
    const statedTotal = pending.total;
    let amountVnd = null;
    const validSum = sum !== null && sum >= 0n && sum <= BigInt(MAX_AMOUNT_VND) && subtotal >= BigInt(discount);
    const candidateAmountVnd = statedTotal?.amount ?? (validSum ? Number(sum) : null);
    if (pending.totalIssue || (statedTotal && !statedTotal.valid)) {
      issues.push(issue('unparsed_text', 'Dòng tổng tiền chưa đọc được chắc chắn. Hãy kiểm tra lại.'));
    } else if (statedTotal && sum !== null) {
      if (!validSum || BigInt(statedTotal.amount) !== sum) {
        issues.push(issue('unparsed_text', 'Tổng ghi ở cuối không khớp tổng giá các sản phẩm.'));
        issues.push(issue('total_mismatch', 'Tổng ghi ở cuối không khớp tổng giá các sản phẩm.'));
      } else amountVnd = statedTotal.amount;
    } else if (statedTotal && BigInt(statedTotal.amount) < subtotal + BigInt(shipping) - BigInt(discount)) {
      issues.push(issue('total_mismatch', 'Tổng ghi sẵn thấp hơn số tiền đã xác định từ các món và phí.'));
    } else if (statedTotal) {
      amountVnd = statedTotal.amount;
      if (!allPriced) issues.push(issue('unpriced_line_item', 'Có sản phẩm chưa ghi giá riêng; thành tiền lấy từ dòng tổng của đơn.'));
    } else if (validSum) {
      amountVnd = Number(sum);
      if (items.length > 1 || shipping || discount) issues.push(issue('calculated_total', 'Thành tiền được cộng từ giá của từng dòng sản phẩm. Hãy kiểm tra trước khi thêm.'));
    } else {
      issues.push(issue('unparsed_text', 'Chưa đủ giá của từng sản phẩm để tính tổng đơn.'));
      if (products.some(product => product.addition || (product.amount === null && !product.issues.length))) {
        issues.push(issue('ambiguous_price_scope', 'Có món chưa ghi giá riêng. Hãy nhập tổng đã gồm món thêm.'));
      }
    }
    if (pending.totalLines > 1) {
      amountVnd = null;
      issues.push(issue('unparsed_text', 'Có nhiều dòng tổng tiền trong cùng một đơn.'));
    }
    const accounted = products.reduce((n, row) => n + row.moneyCount, 0) + Number(!!statedTotal?.valid) +
      Object.keys(pending.finance).length + (fields.noteMoneyCount || 0);
    if (findMoney(annotations.text, false).length > accounted || pending.financeIssue ||
        issues.some(entry => entry.code === 'unaccounted_money') || findMoney(customer.text, false).length) {
      amountVnd = null;
      issues.push(issue('unaccounted_money', 'Có số tiền hoặc khoản thu chưa đối chiếu được. Hãy kiểm tra từng dòng trong nội dung gốc.'));
    }
    if (amountVnd !== null && deposit !== undefined && (deposit > amountVnd || (balance !== undefined && balance !== amountVnd - deposit))) {
      amountVnd = null;
      issues.push(issue('total_mismatch', 'Tiền cọc hoặc số còn thu không khớp tổng đơn.'));
    }
    if (balance !== undefined && deposit === undefined) issues.push(issue('balance_review', 'Khoản cần thu được giữ riêng trong ghi chú. Hãy đối chiếu với tổng đơn.'));
    const noteParts = [...annotations.notes, extractParenthetical(fields.note).text, ...products.flatMap(product => product.notes)].map(clean).filter(Boolean);
    let calculation = '';
    if (validSum && (items.length > 1 || shipping || discount)) {
      const fmt = v => new Intl.NumberFormat('vi-VN').format(v) + 'đ';
      const terms = items.map(product => fmt(product.amount));
      if (shipping) terms.push(fmt(shipping) + ' phí ship');
      calculation = terms.join(' + ') + (discount ? ' − ' + fmt(discount) : '') + ' = ' + fmt(sum);
    }
    if (deposit !== undefined && amountVnd !== null) noteParts.push('Còn phải thu: ' + new Intl.NumberFormat('vi-VN').format(amountVnd - deposit) + 'đ');
    const statusNotes = noteParts.filter(note => !/^(?:thread|threads|fb|facebook|ig|instagram)\b/.test(fold(note)));
    const statuses = getStatuses([fields.statuses || '', ...products.map(product => product.statuses), ...statusNotes].join(' '));
    issues.push(...statuses.issues);
    const item = items.map(product => product.item).join(' + ');
    const draft = {
      id: 'quick-draft-' + (index + 1), sourceText,
      name: customer.text.replace(/^\d+[.)]\s+/, ''), item, amountVnd, candidateAmountVnd,
      priceBasis: amountVnd === null ? 'missing' : 'total',
      pay: statuses.pay, del: statuses.del, note: noteParts.join('\n'), calculation, issues
    };
    if (customer.unbalanced) draft.issues.push(issue('unmatched_parentheses', 'Có dấu ngoặc chưa khép đúng trong tên khách.'));
    draft.issues = validateDraft(draft);
    return draft;
  }

  function parse(input) {
    if (typeof input !== 'string' || !input.trim()) throw new Error('Hãy dán danh sách đơn hàng trước khi quét.');
    if (input.length > MAX_TEXT_LENGTH) throw new Error('Mỗi lượt tối đa 20.000 ký tự. Hãy chia danh sách thành các phần nhỏ hơn.');
    const text = input.replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '');
    const drafts = [];
    const warnings = [];
    let block = [], blockSources = [], hasStatus = false, headers = null, pendingOrder = null;
    function pushDraft(draft) {
      if (drafts.length >= MAX_DRAFTS) throw new Error('Mỗi lượt tối đa 100 đơn. Hãy chia danh sách thành các phần nhỏ hơn.');
      drafts.push(draft);
    }
    function add(fields, sourceText) { pushDraft(makeDraft(fields, sourceText, drafts.length)); }
    function flushBlock() {
      if (block.length) add(parseBlock(block), blockSources.join('\n'));
      block = []; blockSources = []; hasStatus = false;
    }
    function flushPendingOrder() {
      if (!pendingOrder) return;
      const grouped = pendingOrder.products.length > 1 || pendingOrder.totalLines > 0 ||
        pendingOrder.financeIssue || Object.keys(pendingOrder.finance).length > 0;
      if (grouped) pushDraft(makeMultilineDraft(pendingOrder, drafts.length));
      else add(pendingOrder.fields, pendingOrder.sourceLines.join('\n'));
      pendingOrder = null;
    }
    function flushAll() { flushPendingOrder(); flushBlock(); }
    function addTotal(total) {
      if (++pendingOrder.totalLines === 1) pendingOrder.total = total;
      else pendingOrder.totalIssue = true;
    }
    function addProduct(text, fields = {}) {
      const end = text.match(/[\s,;]+((?:tổng(?:\s+(?:tiền|đơn|cộng))?|thành tiền|total)\s*[:：=]?\s*\d.*)$/iu);
      if (end && findMoney(text.slice(0, end.index), false).length) {
        addTotal(parseLabeledTotal(end[1]));
        text = text.slice(0, end.index);
      }
      pendingOrder.products.push({ text, price: fields.price, priceHint: fields.priceHint, quantityText: fields.quantityText });
    }
    function startPendingOrder(fields, sourceLines, standalone = false) {
      pendingOrder = {
        fields, products: [], sourceLines, standalone, total: null, totalLines: 0, totalIssue: false, finance: {}
      };
      addProduct(fields.item, fields);
    }
    const lines = text.split('\n');
    for (const [lineIndex, rawLine] of lines.entries()) {
      const normalizedLine = rawLine.replace(/\u00a0/g, ' ');
      const line = (normalizedLine.includes('\t') ? normalizedLine.replace(/^ +| +$/g, '') : clean(normalizedLine)).replace(/^[•●]\s*/, '');
      if (!line.trim()) { flushAll(); continue; }
      const table = line.includes('\t') || line.includes('|');
      const withoutMarker = stripProductMarker(line);
      const bullet = /^\s*(?:[-–—•●]+\s+)+/u.test(normalizedLine);
      const plain = extractParenthetical(withoutMarker).text;
      const priced = findMoney(plain, false).length > 0;
      const labeled = /^(?:(?:ten\s+)?khach(?: hang)?|nguoi mua|ten|san pham|ten hang|hang|sl|so luong|gia|don gia|ghi chu|note|dia chi|dc|sdt|dien thoai|so dien thoai)\s*[:：]/.test(fold(plain));
      const natural = !table && naturalOrder(line);
      const nextLine = clean(lines[lineIndex + 1]);
      const unpriced = !priced && (/^\+\s*\S/.test(plain) || /^(?:túi|son dior|son dưỡng|kem dưỡng|serum|phấn|nước hoa)(?:\s|$)/iu.test(plain) ||
        (nextLine && parseLabeledTotal(nextLine) && !statusOnly(line)));
      const productLine = !table && !labeled && !natural && (bullet || priced || unpriced);
      if (pendingOrder && !table) {
        const total = parseLabeledTotal(withoutMarker);
        if (total) {
          pendingOrder.sourceLines.push(rawLine);
          addTotal(total);
          continue;
        }
        if (statusOnly(withoutMarker) || !plain) {
          pendingOrder.sourceLines.push(rawLine);
          pendingOrder.fields.statuses += ' ' + withoutMarker;
          continue;
        }
        const detail = splitTrailingDetails(withoutMarker);
        const finance = !labeled && !natural && financialLine(withoutMarker);
        if (finance && (finance.amount !== null || detail.item)) {
          pendingOrder.sourceLines.push(rawLine);
          appendNote(pendingOrder.fields, withoutMarker);
          if (finance.amount === null || Object.hasOwn(pendingOrder.finance, finance.role)) pendingOrder.financeIssue = true;
          else pendingOrder.finance[finance.role] = finance.amount;
          if (finance.role === 'balance') pendingOrder.fields.statuses += ' ' + withoutMarker;
          continue;
        }
        if (!detail.item && detail.notes.length) {
          pendingOrder.sourceLines.push(rawLine);
          detail.notes.forEach(note => appendNote(pendingOrder.fields, note));
          pendingOrder.fields.noteMoneyCount = (pendingOrder.fields.noteMoneyCount || 0) + detail.noteMoneyCount;
          pendingOrder.fields.statuses += ' ' + detail.notes.join(' ') + ' ' + detail.statuses;
          pendingOrder.fields.issues.push(...detail.issues);
          continue;
        }
        if (/^(?:ghi chu|note|dia chi|dc|sdt|dien thoai|so dien thoai)\s*[:：]/.test(fold(withoutMarker))) {
          pendingOrder.sourceLines.push(rawLine);
          appendNote(pendingOrder.fields, withoutMarker);
          continue;
        }
        if (/^(?:sl|so luong|gia|don gia)\s*[:：]/.test(fold(withoutMarker))) {
          const fields = pendingOrder.fields, last = pendingOrder.products.at(-1);
          pendingOrder.sourceLines.push(rawLine);
          const quantity = /^(?:sl|so luong)\s*[:：]/.test(fold(withoutMarker));
          if (quantity) {
            last.quantityText = fields.quantityText = clean(withoutMarker.slice(withoutMarker.search(/[:：]/) + 1));
            appendNote(fields, withoutMarker);
          } else {
            if (pendingOrder.products.length === 1) fields.price = (fields.price ? fields.price + ' ' : '') + withoutMarker;
            last.price = (last.price ? last.price + ' ' : '') + clean(withoutMarker.slice(withoutMarker.search(/[:：]/) + 1));
            if (/^don gia/.test(fold(withoutMarker))) last.priceHint = 'unit';
          }
          continue;
        }
        if (productLine && (bullet || pendingOrder.standalone || unpriced)) {
          pendingOrder.sourceLines.push(rawLine);
          addProduct(withoutMarker.replace(/^\+\s*/, ''));
          continue;
        }
      }
      flushPendingOrder();
      if (table) {
        flushBlock();
        const cells = splitCells(line);
        const possibleHeaders = cells.map(label => ({ label, field: headerField(label) }));
        const recognized = possibleHeaders.filter(header => header.field);
        if (recognized.length >= 2 && recognized.some(header => header.field === 'name' || header.field === 'item')) {
          headers = possibleHeaders;
          continue;
        }
        const fields = parseRow(line, headers);
        if (fields.name && fields.item) startPendingOrder(fields, [rawLine]);
        else add(fields, rawLine);
        continue;
      }
      // A customer on a separate line starts the same group as a table row.
      // A subsequent bare customer name has no money or bullet and closes it.
      if (block.length === 1 && productLine && !statusOnly(withoutMarker) && !parseLabeledTotal(withoutMarker) &&
          !financialLine(withoutMarker) && !hasStatus && !naturalOrder(block[0]) &&
          !findMoney(extractParenthetical(block[0]).text, false).length && !/^\s*[-–—•●]\s/u.test(block[0])) {
        const fields = parseBlock([block[0], withoutMarker]);
        if (fields.name && fields.item) {
          startPendingOrder(fields, [blockSources[0], rawLine], true);
          block = []; blockSources = [];
          continue;
        }
      }
      if (natural && block.length) flushBlock();
      const isStatus = statusOnly(line);
      if ((!isStatus && hasStatus) || (/^(?:(?:ten\s+)?khach(?:\s+hang)?|nguoi mua)\s*[:：]/.test(fold(line)) && block.length)) flushBlock();
      block.push(line); blockSources.push(rawLine);
      if (isStatus) hasStatus = true;
    }
    flushAll();
    if (!drafts.length) throw new Error('Chưa thấy dòng đơn hàng. Hãy dán tên khách, sản phẩm và giá.');
    const keys = new Map();
    drafts.forEach(draft => {
      const key = fold(draft.sourceText).replace(/\s+/g, ' ');
      if (!keys.has(key)) keys.set(key, []);
      keys.get(key).push(draft);
    });
    keys.forEach(group => {
      if (group.length < 2) return;
      group.forEach(draft => {
        draft.issues.push(issue('possible_duplicate', 'Đoạn này xuất hiện nhiều lần trong danh sách. Hãy kiểm tra trước khi thêm.'));
        draft.issues = validateDraft(draft);
      });
    });
    if (drafts.some(draft => draft.issues.some(entry => entry.code === 'unparsed_text'))) {
      warnings.push('Một số dòng chưa tách được chắc chắn. Kiểm tra nội dung gốc; dùng dòng trống để phân cách từng đơn.');
    }
    return { drafts, warnings };
  }

  return Object.freeze({ parse, validateDraft, MAX_TEXT_LENGTH, MAX_DRAFTS });
});
