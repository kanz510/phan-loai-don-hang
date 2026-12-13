const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const parser = require('../quick-order-parser.js');
const flow = require('../quick-order-flow.js');

const local = text => parser.parse(text).drafts.map(draft => ({ ...draft, id: randomUUID(), importId: randomUUID(), commissionVnd: 0 }));
const sample = `Bảo Ngọc\t- Kem dưỡng EM 30ml 225K ( SHIP COD - ĐÃ ĐẶT HÀNG )
Trúc ( Thread naautuu_nt )\t- Son Dior 029 unbox 340k ( SHIP COD - ĐÃ ĐẶT HÀNG )
Phuong Thao IG\t- Son Dior 029 fullbox + túi 590k ( SHIP COD - ĐÃ ĐẶT HÀNG )
Đoàn Lâm Anh ( Thread lamanhdoan )\t- Son dior 024 unbox 340k ( SHIP COD - ĐÃ ĐẶT HÀNG )
Diệu Linh ( Fb Lingg Dieu )\t- Son Dior 009 fullbox 550k ( SHIP COD - ĐÃ ĐẶT HÀNG )`;
const resultFor = (draft, patch = {}) => ({ segments: [{ id: draft.id, remainingText: '', drafts: [{
  name: 'Hoa', item: 'kem', note: '', pay: 'Chưa rõ', del: 'Chưa rõ', amountVnd: 225000,
  priceBasis: 'total', sourceText: draft.sourceText, ...patch
}] }] });

test('the five approved examples and duplicate-only issues stay local; unit prices reach automatic AI', () => {
  const drafts = local(sample);
  assert.equal(flow.aiCandidates(drafts).segments.length, 0);
  assert.equal(drafts.reduce((sum, draft) => sum + draft.amountVnd, 0), 2045000);
  assert.equal(flow.aiCandidates(local('An\tSon 340k/cây')).segments.length, 1);
  assert.equal(flow.aiCandidates(local('An\t2 son 340k/cây, cọc 200k')).segments.length, 1);
  assert.equal(flow.aiCandidates(local('An\tSon 340k\nAn\tSon 340k')).segments.length, 0);
});

test('clear inline groups stay local while missing or ambiguous prices alone reach AI', () => {
  const drafts = local([
    'Lan\t- Son Dior 029 unbox + túi 380K - Son Dior 009 fullbox 550k (SHIP COD - ĐÃ ĐẶT HÀNG)',
    'Hà\t- HL Dior 002 + túi hãng 1tr570K - Son Dior 009 unbox 340K (SHIP COD - ĐÃ ĐẶT HÀNG)',
    'Minh\t- Lăn gót chân 140k - Đậu đỏ 70k - Má hồng Nars 380k - son dưỡng Ppr 50k (SHIP COD - ĐÃ ĐẶT HÀNG) chưa đóng',
    'Tú\t- Son Dior 009 fullbox + túi 590k (SHIP COD - ĐÃ ĐẶT HÀNG) thu cod 40k túi',
    'Vy\t- Son Dior 024 unbox 340k (SHIP COD - ĐÃ ĐẶT HÀNG) mai đóng',
    'Hạnh\t2 Son dưỡng ppr 100k (SHIP COD - ĐÃ ĐẶT HÀNG)',
    'Bình\t- Son Dior 009 unbox - túi (SHIP COD - ĐÃ ĐẶT HÀNG)',
    'Bình\t- Kem dưỡng EM 30ml 225K (SHIP COD - ĐÃ ĐẶT HÀNG)'
  ].join('\n'));
  assert.equal(drafts.length, 8);
  assert.deepEqual(drafts.map(draft => draft.amountVnd), [930000, 1910000, 640000, 590000, 340000, null, null, 225000]);
  assert.deepEqual(flow.aiCandidates(drafts).segments.map(segment => segment.id), [drafts[5].id, drafts[6].id]);
  assert.match(drafts[2].note, /chưa đóng/);
  assert.match(drafts[3].note, /thu cod 40k túi/);
  assert.match(drafts[4].note, /mai đóng/);
  assert.doesNotMatch(drafts[4].item, /mai đóng/);
  assert.match(drafts[5].item + '\n' + drafts[5].note, /\b2\b/);
});

test('verified arithmetic and source-grounded warnings survive the AI merge without making candidates into totals', () => {
  const drafts = local('Hoa lấy 2 son mỗi cây 340k; cọc 200k rồi nha');
  const requested = flow.aiCandidates(drafts).segments;
  const note = '2 × 340.000đ = 680.000đ\nĐã cọc: 200.000đ\nCòn phải thu: 480.000đ';
  const computed = flow.mergeAI(drafts, requested, resultFor(drafts[0], {
    item: '2 son', amountVnd: 680000, note,
    issues: [{ code: 'calculated_total', message: 'Thành tiền được tính từ đơn giá đã xác minh.' }, { code: 'calculated_total', message: 'Duplicate' }, { code: 'unknown', message: 'Ignored' }]
  }));
  assert.equal(computed.drafts[0].amountVnd, 680000);
  assert.equal(computed.drafts[0].note, note);
  assert.deepEqual(computed.drafts[0].issues.map(issue => issue.code), ['ai_review', 'calculated_total']);
  assert.deepEqual(parser.validateDraft({ ...computed.drafts[0], reviewed: true }), []);
  const missing = flow.mergeAI(drafts, requested, resultFor(drafts[0], {
    amountVnd: null, candidateAmountVnd: 340000, priceBasis: 'unit',
    issues: [{ code: 'ambiguous_calculation', message: 'Chưa rõ số lượng.' }, { code: 'unaccounted_money', message: 'Chưa rõ khoản 200k.' }]
  }));
  assert.equal(missing.drafts[0].amountVnd, null);
  assert.equal(missing.drafts[0].candidateAmountVnd, 340000);
  assert.ok(missing.drafts[0].issues.some(issue => issue.code === 'ambiguous_calculation'));
  assert.ok(missing.drafts[0].issues.some(issue => issue.code === 'unaccounted_money'));
  assert.ok(parser.validateDraft({ ...missing.drafts[0], reviewed: true }).some(issue => issue.code === 'missing_price'));
});

test('validated COD collection and unresolved quantities survive AI merge into editable order fields', async () => {
  const { validateImportOutput } = await import('../supabase/functions/order-chat/core.mjs');
  const item = (name, lineTotalText) => ({ parts: [name], quantityText: '', unitPriceText: '', lineTotalText });
  const cases = [
    {
      sourceText: 'Lan lấy Son Dior 009 fullbox + túi 590k; thu COD 40k túi',
      name: 'Lan', items: [item('Son Dior 009 fullbox + túi', '590k')], balanceText: 'thu COD 40k túi',
      verify(draft) {
        assert.equal(draft.amountVnd, 590000);
        assert.match(draft.note, /thu COD 40k túi/);
        assert.doesNotMatch(draft.note, /Đã cọc|550[.,]000/);
        assert.ok(draft.issues.some(issue => issue.code === 'balance_review'));
        assert.deepEqual(parser.validateDraft({ ...draft, reviewed: true }), []);
        const row = flow.snapshotRows([{ ...draft, importId: randomUUID(), commissionVnd: 0 }])[0];
        assert.equal(row.price, 590);
        assert.equal(row.note, draft.note);
      }
    },
    {
      sourceText: 'Hoa lấy 2 Son dưỡng ppr 100k (SHIP COD - ĐÃ ĐẶT HÀNG)',
      name: 'Hoa', items: [item('Son dưỡng ppr', '100k')], balanceText: '',
      verify(draft) {
        assert.equal(draft.amountVnd, null);
        assert.equal(draft.priceBasis, 'missing');
        assert.equal(draft.del, 'Chưa giao');
        assert.match(draft.item + '\n' + draft.note, /\b2\b/);
        const issues = parser.validateDraft({ ...draft, reviewed: true });
        assert.ok(issues.some(issue => issue.code === 'missing_price'));
        assert.ok(issues.every(issue => !issue.message.includes('Đoạn này ghi giá mỗi sản phẩm')));
      }
    }
  ];
  for (const entry of cases) {
    const drafts = local(entry.sourceText);
    // Exercise the server/client contract independently of whether a newer
    // local parser can already resolve this particular spelling.
    const requested = drafts.map(({ id, sourceText }) => ({ id, sourceText }));
    assert.equal(requested.length, 1);
    const raw = {
      sourceText: entry.sourceText, name: entry.name, items: entry.items,
      totalText: '', depositText: '', shippingText: '', discountText: '', balanceText: entry.balanceText,
      pay: 'COD', del: 'Chưa rõ', note: ''
    };
    const response = validateImportOutput({ schemaVersion: 2, segments: [{ id: drafts[0].id, drafts: [raw] }] }, requested);
    const merged = flow.mergeAI(drafts, requested, response);
    assert.equal(merged.replaced, 1);
    entry.verify(merged.drafts[0]);
  }
});

test('AI splitting one segment keeps quantity and operational notes scoped to each same-name order', async () => {
  const { validateImportOutput } = await import('../supabase/functions/order-chat/core.mjs');
  const first = 'Lan lấy 2 Son dưỡng ppr 100k (IG lan1)';
  const second = 'Lan lấy Kem EM 225k (FB lan2) mai đóng';
  const sourceText = first + '\n' + second;
  const original = { ...local(first)[0], sourceText, note: 'IG lan1\nFB lan2' };
  const requested = [{ id: original.id, sourceText }];
  const raw = (source, item, price) => ({
    sourceText: source, name: 'Lan', items: [{ parts: [item], quantityText: '', unitPriceText: '', lineTotalText: price }],
    totalText: '', depositText: '', shippingText: '', discountText: '', balanceText: '', pay: 'Chưa rõ', del: 'Chưa rõ', note: ''
  });
  const response = validateImportOutput({ schemaVersion: 2, segments: [{ id: original.id,
    drafts: [raw(first, 'Son dưỡng ppr', '100k'), raw(second, 'Kem EM', '225k')]
  }] }, requested);
  const merged = flow.mergeAI([original], requested, response).drafts;
  assert.equal(merged.length, 2);
  assert.equal(merged[0].amountVnd, null);
  assert.match(merged[0].note, /IG lan1/);
  assert.match(merged[0].item + '\n' + merged[0].note, /\b2\b/);
  assert.doesNotMatch(merged[0].note, /FB lan2|mai đóng/);
  assert.equal(merged[1].amountVnd, 225000);
  assert.match(merged[1].note, /FB lan2/);
  assert.match(merged[1].note, /mai đóng/);
  assert.doesNotMatch(merged[1].note, /IG lan1|Son dưỡng ppr/);
});

test('only failed source segments are sent, with a bounded request rather than repeated AI calls', () => {
  const drafts = local('Lan\tSon Dior 340k\nHoa lấy kem 225k nha');
  const plan = flow.aiCandidates(drafts);
  assert.deepEqual(plan.segments, [{ id: drafts[1].id, sourceText: 'Hoa lấy kem 225k nha' }]);
  const many = Array.from({ length: 25 }, (_, index) => ({ ...drafts[1], id: 'row-' + index }));
  assert.equal(flow.aiCandidates(many).segments.length, 20);
  assert.equal(flow.aiCandidates(many).skipped, 5);
});

test('AI replaces only failed segments and requires human review; missing price remains missing', () => {
  const drafts = local('Lan\tSon Dior 340k\nHoa lấy kem 225k nha');
  const requested = flow.aiCandidates(drafts).segments;
  const merged = flow.mergeAI(drafts, requested, resultFor(drafts[1]));
  assert.equal(merged.drafts[0], drafts[0]);
  assert.equal(merged.drafts[1].amountVnd, 225000);
  assert.deepEqual(parser.validateDraft(merged.drafts[1]).map(issue => issue.code), ['ai_review']);
  assert.deepEqual(parser.validateDraft({ ...merged.drafts[1], reviewed: true }), []);
  const missing = flow.mergeAI(drafts, requested, resultFor(drafts[1], { amountVnd: null, priceBasis: 'missing' }));
  assert.ok(parser.validateDraft({ ...missing.drafts[1], reviewed: true }).some(issue => issue.code === 'missing_price'));
  const unit = flow.mergeAI(drafts, requested, resultFor(drafts[1], { amountVnd: null, priceBasis: 'unit', item: '-Brand' }));
  assert.equal(unit.drafts[1].priceBasis, 'unit');
  assert.equal(unit.drafts[1].item, '-Brand');
  assert.ok(parser.validateDraft({ ...unit.drafts[1], reviewed: true }).some(issue => issue.code === 'missing_price'));
});

test('unsupported, partial and silently omitted text retain the original local draft', () => {
  const drafts = local('Hoa lấy kem 225k nha');
  const requested = flow.aiCandidates(drafts).segments;
  const partial = resultFor(drafts[0]); partial.segments[0].remainingText = 'chưa tách được';
  assert.equal(flow.mergeAI(drafts, requested, partial).drafts[0], drafts[0]);
  const omitted = resultFor(drafts[0], { sourceText: 'Hoa lấy kem 225k' });
  assert.equal(flow.mergeAI(drafts, requested, omitted).drafts[0], drafts[0]);
  const empty = { segments: [{ id: drafts[0].id, drafts: [], remainingText: drafts[0].sourceText }] };
  assert.equal(flow.mergeAI(drafts, requested, empty).drafts[0], drafts[0]);
});

test('AI note-only answers cannot erase structurally parsed customer or product fields', () => {
  for (const source of ['Lan\t2 Son dưỡng ppr 100k (SHIP COD - ĐÃ ĐẶT HÀNG)', 'Hoa\tSon Dior 009 unbox - túi (SHIP COD - ĐÃ ĐẶT HÀNG)']) {
    const drafts = local(source), requested = flow.aiCandidates(drafts).segments;
    assert.equal(requested.length, 1);
    for (const blankField of ['name', 'item']) {
      const payload = resultFor(drafts[0], {
        name: drafts[0].name, item: drafts[0].item, amountVnd: null, priceBasis: 'missing',
        pay: 'COD', del: 'Chưa giao', note: source, [blankField]: ''
      });
      const merged = flow.mergeAI(drafts, requested, payload);
      assert.equal(merged.replaced, 0);
      assert.equal(merged.unresolved, 1);
      assert.equal(merged.drafts[0], drafts[0]);
      assert.equal(merged.drafts[0].amountVnd, null);
      assert.equal(merged.drafts[0].del, 'Chưa giao');
    }
  }
  // Partial AI extraction can still improve a source that was not understood
  // locally; the guard is not a blanket rejection of incomplete responses.
  const drafts = local('Hoa lấy kem 225k nha'), requested = flow.aiCandidates(drafts).segments;
  assert.ok(drafts[0].issues.some(issue => issue.code === 'unparsed_text'));
  const partial = flow.mergeAI(drafts, requested, resultFor(drafts[0], { item: '', amountVnd: null, priceBasis: 'missing' }));
  assert.equal(partial.replaced, 1);
  assert.equal(partial.drafts[0].name, 'Hoa');
});

test('complete AI segments can improve independently while incomplete siblings retain their original drafts', () => {
  const drafts = local('Hoa lấy kem 225k nha\nHà lấy son 340k nha');
  const requested = flow.aiCandidates(drafts).segments;
  assert.equal(requested.length, 2);
  const first = resultFor(drafts[0]).segments[0];
  const second = { id: drafts[1].id, drafts: [], remainingText: drafts[1].sourceText };
  const merged = flow.mergeAI(drafts, requested, { segments: [first, second] });
  assert.equal(merged.replaced, 1);
  assert.equal(merged.unresolved, 1);
  assert.equal(merged.drafts[0].aiAssisted, true);
  assert.equal(merged.drafts[1], drafts[1]);
});

test('AI responses cannot replace a changed, saved or mismatched request snapshot', () => {
  const drafts = local('Hoa lấy kem 225k nha'), requested = flow.aiCandidates(drafts).segments;
  const payload = resultFor(drafts[0]);
  assert.throws(() => flow.mergeAI([{ ...drafts[0], sourceText: 'New source' }], requested, payload));
  assert.throws(() => flow.mergeAI([{ ...drafts[0], saved: true }], requested, payload));
  assert.throws(() => flow.mergeAI([], requested, payload));
  assert.throws(() => flow.mergeAI(drafts, [requested[0], requested[0]], { segments: [payload.segments[0], payload.segments[0]] }));
});

test('unknown IDs, duplicate spans, invented source and invalid amounts cannot replace drafts', () => {
  const drafts = local('Hoa lấy kem 225k nha'), requested = flow.aiCandidates(drafts).segments;
  const foreign = resultFor(drafts[0]); foreign.segments[0].id = 'another';
  assert.throws(() => flow.mergeAI(drafts, requested, foreign));
  const overlap = resultFor(drafts[0]); overlap.segments[0].drafts.push(overlap.segments[0].drafts[0]);
  assert.throws(() => flow.mergeAI(drafts, requested, overlap));
  assert.throws(() => flow.mergeAI(drafts, requested, resultFor(drafts[0], { sourceText: 'Lan mua đồ' })));
  for (const amountVnd of [-1, 0.5, 9000000000001, '225000']) assert.throws(() => flow.mergeAI(drafts, requested, resultFor(drafts[0], { amountVnd })));
  assert.throws(() => flow.mergeAI(drafts, requested, resultFor(drafts[0], { candidateAmountVnd: '225000' })));
  assert.throws(() => flow.mergeAI(drafts, requested, resultFor(drafts[0], { issues: [{ code: 'calculated_total', message: 'x'.repeat(1001) }] })));
});

test('save payload is immutable, complete receipts are required, and uncertain retries stay frozen', () => {
  const drafts = local(sample), rows = flow.snapshotRows(drafts);
  drafts[0].name = 'Changed after snapshot';
  assert.equal(rows[0].name, 'Bảo Ngọc');
  assert.equal(Object.isFrozen(rows[0]), true);
  const saved = rows.map((row, index) => ({ importId: row.importId, id: index + 1 }));
  assert.equal(flow.receiptMatches(rows, saved), true);
  assert.equal(flow.receiptMatches(rows, saved.slice(1)), false);
  assert.equal(flow.receiptMatches(rows, saved.map(() => saved[0])), false);
  assert.equal(flow.keepSnapshot({ safeToEdit: true }, false), false);
  assert.equal(flow.keepSnapshot(new Error('network'), false), true);
  assert.equal(flow.keepSnapshot({ safeToEdit: true }, true), true);
});

test('pending recovery is account scoped and rejects changed payloads or reused import IDs', () => {
  const drafts = local(sample), rows = flow.snapshotRows(drafts);
  const recovery = { version: 1, userId: 'owner', source: sample, drafts, rows };
  assert.equal(flow.validRecovery(recovery, 'owner'), true);
  assert.equal(flow.validRecovery(recovery, 'other'), false);
  assert.equal(flow.validRecovery({ ...recovery, rows: [{ ...rows[0], price: 1 }] }, 'owner'), false);
  assert.equal(flow.validRecovery({ ...recovery, rows: [rows[0], rows[0]] }, 'owner'), false);
  assert.equal(flow.validRecovery({ ...recovery, drafts: [{ ...drafts[0], note: null }] }, 'owner'), false);
  const invalidUnselected = { ...drafts[1], name: 'x'.repeat(201), amountVnd: null, commissionVnd: null };
  assert.equal(flow.validRecovery({ ...recovery, drafts: [drafts[0], invalidUnselected], rows: [rows[0]] }, 'owner'), true);
});

test('local multiline sums are not sent to AI and repeated products are checked per draft and occurrence', () => {
  const pair = 'Thu Kiều\n- Son Dior 029 unbox + túi hãng 380k\n- Son Dior 009 fullbox 550k';
  const drafts = local(pair + '\n' + pair.replace('Thu Kiều', 'Mai'));
  assert.equal(drafts.length, 2);
  assert.equal(flow.aiCandidates(drafts).segments.length, 0);
  assert.deepEqual(flow.missingProducts('Son + Kem + Son', 'Son + Kem'), ['Son']);
  assert.deepEqual(flow.missingProducts(drafts[0].item, 'Son Dior 029 unbox + Son Dior 009 fullbox'), ['túi hãng']);
  assert.deepEqual(flow.missingProducts(drafts[0].item, drafts[1].item), []);
});

test('even an AI echo of the whole source cannot drop a bundle component or validate a conflicting total', () => {
  for (const [source, item, amountVnd] of [
    ['Lan\n- Son 340k + túi', 'Son', 340000],
    ['Lan\n- Son 340k + túi', 'Son + túi', 340000],
    ['Lan\n- Son 380k\n- Kem 550k\nTổng 380k', 'Son + Kem', 380000],
    ['Lan\n- Son 380k\n- Kem chưa rõ giá', 'Son', 380000]
  ]) {
    const drafts = local(source);
    const { segments } = flow.aiCandidates(drafts);
    assert.equal(segments.length, 1);
    const merged = flow.mergeAI(drafts, segments, resultFor(drafts[0], { name: 'Lan', item, amountVnd }));
    assert.equal(merged.drafts[0], drafts[0]);
    assert.deepEqual(merged.unresolvedIds, [drafts[0].id]);
    assert.equal(merged.drafts[0].amountVnd, null);
    assert.throws(() => flow.snapshotRows(merged.drafts), /thành tiền/);
  }
});

test('the AI limit and uncovered source spans identify the exact original drafts', () => {
  const drafts = local(Array.from({length:23}, (_,i) => 'Người ' + i + '\tChưa có giá').join('\n'));
  const { segments, skippedIds } = flow.aiCandidates(drafts);
  assert.equal(segments.length, 20);
  assert.deepEqual(skippedIds, drafts.slice(20).map(d=>d.id));
  const merged = flow.mergeAI(drafts, segments, {segments: segments.map(s => ({id:s.id, drafts:[], remainingText:s.sourceText}))});
  assert.deepEqual(merged.unresolvedIds, drafts.slice(0,20).map(d=>d.id));
  assert.deepEqual(merged.drafts, drafts);
});
