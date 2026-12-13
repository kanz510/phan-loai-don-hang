/* Pure coordination for local parsing, optional AI review and safe batch retries. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.QuickOrderFlow = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const payments = ['Chưa rõ', 'CK', 'COD', 'Tiền mặt', 'Chưa thanh toán'];
  const deliveries = ['Chưa rõ', 'Đã giao', 'Chưa giao', 'Đã hủy'];
  const relevantIssues = new Set(['missing_name', 'missing_item', 'missing_price', 'unparsed_text', 'extra_columns', 'multiple_money', 'ambiguous_money_unit', 'ambiguous_price_scope', 'unaccounted_money', 'total_mismatch']);
  const serverIssues = new Set([...relevantIssues, 'calculated_total', 'balance_review', 'unmatched_parentheses', 'ambiguous_calculation', 'inconsistent_total']);
  const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
  const validAmount = value => Number.isSafeInteger(value) && value >= 0 && value <= 9000000000000;

  function aiCandidates(drafts) {
    // Unit prices and several money amounts need semantic extraction too. The
    // server verifies the evidence and calculates totals; the client never
    // treats a candidate unit price as the amount of the whole order.
    const candidates = drafts.filter(draft => !draft.saved &&
      (draft.priceBasis === 'unit' || (draft.issues || []).some(issue => relevantIssues.has(issue.code))));
    const skippedIds = candidates.slice(20).map(draft => draft.id);
    return { segments: candidates.slice(0, 20).map(draft => ({ id: draft.id, sourceText: draft.sourceText })), skipped: skippedIds.length, skippedIds };
  }

  // Compare the actual item fields, even if the AI echoed the complete source.
  // Consume occurrences so a repeated product cannot cover two distinct lines.
  function missingProducts(original, item) {
    const words = value => value.normalize('NFC').toLocaleLowerCase('vi').match(/[\p{L}\p{N}]+/gu) || [];
    const available = new Map();
    for (const word of words(item)) available.set(word, (available.get(word) || 0) + 1);
    return original.split(/\s*\+\s*/).filter(part => words(part).some(word => {
      const count = available.get(word);
      if (!count) return true;
      available.set(word, count - 1);
      return false;
    }));
  }

  function validateDraft(draft, sourceText) {
    if (!draft || typeof draft !== 'object' || Array.isArray(draft)) throw new Error('Kết quả AI không hợp lệ.');
    for (const [field, maximum] of [['name', 200], ['item', 1000], ['note', 2000]]) {
      if (typeof draft[field] !== 'string' || draft[field].length > maximum) throw new Error('Kết quả AI vượt giới hạn thông tin.');
    }
    if (typeof draft.sourceText !== 'string' || !draft.sourceText.trim() || !sourceText.includes(draft.sourceText)) throw new Error('Kết quả AI không khớp nội dung gốc.');
    if (draft.amountVnd !== null && !validAmount(draft.amountVnd)) throw new Error('Số tiền từ AI không hợp lệ.');
    if (draft.candidateAmountVnd !== undefined && draft.candidateAmountVnd !== null && !validAmount(draft.candidateAmountVnd)) throw new Error('Số tiền tham khảo từ AI không hợp lệ.');
    if (!payments.includes(draft.pay) || !deliveries.includes(draft.del)) throw new Error('Trạng thái từ AI không hợp lệ.');
    if (draft.amountVnd === null ? !['missing', 'unit'].includes(draft.priceBasis) : draft.priceBasis !== 'total') throw new Error('AI chưa xác định được thành tiền.');
    const incomingIssues = draft.issues === undefined ? [] : draft.issues;
    if (!Array.isArray(incomingIssues) || incomingIssues.length > 32 || incomingIssues.some(issue =>
      !issue || typeof issue.code !== 'string' || typeof issue.message !== 'string' || issue.message.length > 1000)) throw new Error('Cảnh báo từ AI không hợp lệ.');
    const issues = [{ code: 'ai_review', message: 'Em Kem đã hỗ trợ tách đoạn này. Hãy đối chiếu nội dung gốc trước khi thêm.' }];
    for (const issue of incomingIssues) {
      if (serverIssues.has(issue.code) && !issues.some(existing => existing.code === issue.code)) issues.push({ code: issue.code, message: issue.message });
    }
    return {
      name: draft.name.trim(), item: draft.item.trim().replace(/^(?:[-–—•●]+[ \t]+)+/, ''),
      amountVnd: draft.amountVnd, candidateAmountVnd: draft.candidateAmountVnd ?? draft.amountVnd,
      priceBasis: draft.priceBasis,
      pay: draft.pay, del: draft.del, note: draft.note.trim(), sourceText: draft.sourceText,
      calculation: typeof draft.calculation === 'string' && draft.calculation.length <= 20000 ? draft.calculation : '',
      issues,
      aiAssisted: true
    };
  }

  function mergeAI(drafts, requested, payload) {
    if (!Array.isArray(requested) || requested.length > 20) throw new Error('Danh sách cần quét không hợp lệ.');
    if (!payload || !Array.isArray(payload.segments) || payload.segments.length !== requested.length) throw new Error('AI chưa trả đủ kết quả để đối chiếu.');
    const current = new Map(drafts.map(draft => [draft.id, draft]));
    const requestedIds = new Set();
    for (const segment of requested) {
      const draft = segment && current.get(segment.id);
      if (!draft || draft.saved || requestedIds.has(segment.id) || typeof segment.sourceText !== 'string' || segment.sourceText !== draft.sourceText) throw new Error('Danh sách đơn đã thay đổi. Hãy quét lại nội dung hiện tại.');
      requestedIds.add(segment.id);
    }
    const sources = new Map(requested.map(segment => [segment.id, segment.sourceText]));
    const replacements = new Map();
    const seen = new Set();
    for (const segment of payload.segments) {
      if (!segment || !sources.has(segment.id) || seen.has(segment.id) || !Array.isArray(segment.drafts) || segment.drafts.length > 100 || typeof segment.remainingText !== 'string') throw new Error('Kết quả AI không khớp danh sách cần xử lý.');
      seen.add(segment.id);
      if (!segment.drafts.length || segment.remainingText.trim()) continue;
      const sourceText = sources.get(segment.id);
      const replacementsForSegment = segment.drafts.map(draft => validateDraft(draft, sourceText));
      let position = 0, uncovered = '';
      for (const draft of replacementsForSegment) {
        const start = sourceText.indexOf(draft.sourceText, position);
        if (start < 0) throw new Error('AI trả về các đơn bị trùng hoặc sai thứ tự.');
        uncovered += sourceText.slice(position, start);
        position = start + draft.sourceText.length;
      }
      uncovered += sourceText.slice(position);
      // Do not silently discard a name, price or other line the model omitted.
      if (uncovered.replace(/[\s,;|]+/g, '')) continue;
      const original = current.get(segment.id);
      const codes = new Set((original.issues || []).map(issue => issue.code));
      if (codes.has('total_mismatch') || (codes.has('ambiguous_price_scope') && original.item.includes('+') &&
          replacementsForSegment.some(row => row.amountVnd !== null))) continue;
      if (original.name && original.item.includes('+') && missingProducts(original.item, replacementsForSegment.map(row => row.item).join(' ')).length) continue;
      const parsedFields = original.name.trim() && original.item.trim() &&
        !(original.issues || []).some(issue => ['missing_name', 'missing_item', 'unparsed_text', 'extra_columns'].includes(issue.code));
      // A missing or ambiguous price does not invalidate the customer/product
      // already read locally. Keep that draft if AI returns only a note.
      // Never copy those fields into split orders or different source spans.
      if (parsedFields && replacementsForSegment.length === 1 && replacementsForSegment[0].sourceText === sourceText &&
          (!replacementsForSegment[0].name || !replacementsForSegment[0].item)) continue;
      replacements.set(segment.id, replacementsForSegment);
    }
    const output = drafts.flatMap(draft => replacements.get(draft.id) || [draft]);
    if (output.length > 100) throw new Error('Kết quả vượt 100 đơn. Hãy chia danh sách thành các phần nhỏ hơn.');
    const unresolvedIds = requested.filter(segment => !replacements.has(segment.id)).map(segment => segment.id);
    return { drafts: output, replaced: replacements.size, unresolved: unresolvedIds.length, unresolvedIds };
  }

  function snapshotRows(drafts) {
    if (drafts.some(draft => !validAmount(draft.amountVnd) || !validAmount(draft.commissionVnd) || draft.priceBasis !== 'total')) {
      throw new Error('Hãy kiểm tra thành tiền và hoa hồng trước khi lưu.');
    }
    return drafts.map(draft => Object.freeze({
      importId: draft.importId, name: draft.name.trim(), item: draft.item.trim(),
      price: draft.amountVnd / 1000, commission: draft.commissionVnd,
      pay: draft.pay, del: draft.del, note: (draft.note || '').trim()
    }));
  }

  function receiptMatches(rows, saved) {
    if (!Array.isArray(saved) || saved.length !== rows.length) return false;
    const ids = new Set(rows.map(row => row.importId));
    const returned = new Set();
    for (const row of saved) {
      if (!row || !ids.has(row.importId) || returned.has(row.importId) || !/^[1-9]\d*$/.test(String(row.id))) return false;
      returned.add(row.importId);
    }
    return returned.size === ids.size;
  }

  function validRecovery(value, userId) {
    if (!value || value.version !== 1 || value.userId !== userId || typeof value.source !== 'string' || value.source.length > 20000 || !Array.isArray(value.drafts) || !value.drafts.length || value.drafts.length > 100 || !Array.isArray(value.rows) || !value.rows.length || value.rows.length > 100) return false;
    const byId = new Map();
    for (const draft of value.drafts) {
      if (!draft || !uuid(draft.id) || !uuid(draft.importId) || byId.has(draft.importId) || typeof draft.sourceText !== 'string' || draft.sourceText.length > 20000) return false;
      // Unselected drafts can still contain overlong fields or missing money.
      // Preserve them for correction without invalidating the selected save receipt.
      for (const field of ['name', 'item', 'note']) if (typeof draft[field] !== 'string' || draft[field].length > 20000) return false;
      if (draft.amountVnd !== null && !Number.isFinite(draft.amountVnd)) return false;
      if (draft.commissionVnd !== null && !Number.isFinite(draft.commissionVnd)) return false;
      if (!payments.includes(draft.pay) || !deliveries.includes(draft.del) || !Array.isArray(draft.issues) || draft.issues.some(issue => !issue || typeof issue.code !== 'string' || typeof issue.message !== 'string' || issue.message.length > 1000)) return false;
      byId.set(draft.importId, draft);
    }
    const seen = new Set();
    for (const row of value.rows) {
      const draft = byId.get(row?.importId);
      if (!draft || draft.saved || seen.has(row.importId) || draft.priceBasis !== 'total' || !validAmount(draft.amountVnd) || !validAmount(draft.commissionVnd) || !draft.name.trim() || draft.name.length > 200 || !draft.item.trim() || draft.item.length > 1000 || draft.note.length > 2000) return false;
      seen.add(row.importId);
      const expected = snapshotRows([draft])[0];
      if (Object.keys(expected).some(key => row[key] !== expected[key])) return false;
    }
    return true;
  }

  // A definite rejection of a retry cannot disprove an earlier unknown commit.
  function keepSnapshot(error, previouslyUncertain) { return !!previouslyUncertain || error?.safeToEdit !== true; }
  return Object.freeze({ aiCandidates, mergeAI, missingProducts, snapshotRows, receiptMatches, validRecovery, keepSnapshot });
});
