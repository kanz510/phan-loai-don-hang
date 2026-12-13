/* Pure parser tests: no browser, API key, database or production writes. */
const assert = require('node:assert/strict');
const parser = require('../quick-order-parser.js');
let checks = 0;
function test(name, fn) {
  fn();
  checks++;
  console.log('✓ ' + name);
}
const one = text => parser.parse(text).drafts[0];
const codes = draft => parser.validateDraft(draft).map(issue => issue.code);

test('the five supplied tab-separated orders have clean fields, complete notes, and the exact total', () => {
  const source = `Bảo Ngọc\t- Kem dưỡng EM 30ml 225K ( SHIP COD - ĐÃ ĐẶT HÀNG )
Trúc ( Thread naautuu_nt )\t- Son Dior 029 unbox 340k ( SHIP COD - ĐÃ ĐẶT HÀNG )
Phuong Thao IG\t- Son Dior 029 fullbox + túi 590k ( SHIP COD - ĐÃ ĐẶT HÀNG )
Đoàn Lâm Anh ( Thread lamanhdoan )\t- Son dior 024 unbox 340k ( SHIP COD - ĐÃ ĐẶT HÀNG )
Diệu Linh ( Fb Lingg Dieu )\t- Son Dior 009 fullbox 550k ( SHIP COD - ĐÃ ĐẶT HÀNG )`;
  const { drafts, warnings } = parser.parse(source);
  assert.equal(drafts.length, 5);
  assert.deepEqual(drafts.map(draft => draft.name), ['Bảo Ngọc', 'Trúc', 'Phuong Thao IG', 'Đoàn Lâm Anh', 'Diệu Linh']);
  assert.deepEqual(drafts.map(draft => draft.item), ['Kem dưỡng EM 30ml', 'Son Dior 029 unbox', 'Son Dior 029 fullbox + túi', 'Son dior 024 unbox', 'Son Dior 009 fullbox']);
  assert.deepEqual(drafts.map(draft => draft.amountVnd), [225000, 340000, 590000, 340000, 550000]);
  assert.equal(drafts.reduce((sum, draft) => sum + draft.amountVnd, 0), 2045000);
  assert.deepEqual(drafts.map(draft => draft.note), [
    'SHIP COD - ĐÃ ĐẶT HÀNG', 'Thread naautuu_nt\nSHIP COD - ĐÃ ĐẶT HÀNG',
    'SHIP COD - ĐÃ ĐẶT HÀNG', 'Thread lamanhdoan\nSHIP COD - ĐÃ ĐẶT HÀNG',
    'Fb Lingg Dieu\nSHIP COD - ĐÃ ĐẶT HÀNG'
  ]);
  drafts.forEach((draft, index) => {
    assert.equal(draft.sourceText, source.split('\n')[index]);
    assert.equal(draft.pay, 'COD');
    assert.equal(draft.del, 'Chưa giao');
    assert.equal(draft.issues.length, 0);
    assert.equal(Object.hasOwn(draft, 'quantity'), false);
  });
  assert.deepEqual(warnings, []);
});

test('parenthetical annotations move to notes without counting their money as the order price', () => {
  const draft = one('Lan ( FB lan )\t- Son A-B (quà sinh nhật) 100k (SHIP COD) (phí ship 30k)');
  assert.equal(draft.name, 'Lan');
  assert.equal(draft.item, 'Son A-B');
  assert.equal(draft.amountVnd, 100000);
  assert.equal(draft.note, 'FB lan\nquà sinh nhật\nSHIP COD\nphí ship 30k');
  assert.equal(draft.pay, 'COD');
  assert.equal(draft.issues.length, 0);
  const noteOnlyPrice = one('Lan\nSon (phí ship 30k)');
  assert.equal(noteOnlyPrice.amountVnd, null);
  assert.equal(noteOnlyPrice.note, 'phí ship 30k');
  assert.ok(codes(noteOnlyPrice).includes('missing_price'));
  const existingNote = one('Lan\nSon 100k (tặng túi)\nGhi chú: giao buổi tối');
  assert.equal(existingNote.note, 'tặng túi\nGhi chú: giao buổi tối');
  const noteColumn = one('Tên khách\tSản phẩm\tGiá\tGhi chú\nLan (FB lan)\t- Son\t100k\tGiao tối (tặng túi)');
  assert.equal(noteColumn.note, 'FB lan\ntặng túi\nGiao tối');
  assert.equal(noteColumn.note.match(/tặng túi/g).length, 1);
  const standalone = one('Lan\n(giao buổi tối)\nSon 100k');
  assert.equal(standalone.name, 'Lan');
  assert.equal(standalone.item, 'Son');
  assert.equal(standalone.note, 'giao buổi tối');
  assert.equal(standalone.issues.length, 0);
});

test('leading product markers are removed while interior hyphens and numeric product text stay', () => {
  for (const marker of ['- ', '– ', '— ', '• ', '● ', '--- ']) {
    const draft = one('Lan\t' + marker + 'Son Dior unbox - túi 100k');
    assert.equal(draft.item, 'Son Dior unbox - túi', marker);
  }
  assert.equal(one('Lan\t-Brand A-B 100k').item, '-Brand A-B');
  assert.equal(one('Lan\n2 Son 100k').item, '2 Son');
  assert.equal(one('Lan\n2 Son 100k').amountVnd, null);
  assert.ok(codes(one('Lan\n2 Son 100k')).includes('ambiguous_price_scope'));
  assert.equal(Object.hasOwn(one('Lan\n2 Son 100k'), 'quantity'), false);
});

test('nested parentheses are preserved in notes and unmatched parentheses need review', () => {
  const nested = one('Lan (Thread (tài khoản phụ))\t- Son A-B 100k (SHIP COD)');
  assert.equal(nested.name, 'Lan');
  assert.equal(nested.note, 'Thread (tài khoản phụ)\nSHIP COD');
  assert.equal(nested.item, 'Son A-B');
  assert.equal(nested.issues.length, 0);
  const unfinished = one('Lan\t- Son A-B 100k (giao buổi tối');
  assert.equal(unfinished.item, 'Son A-B (giao buổi tối');
  assert.ok(codes(unfinished).includes('unmatched_parentheses'));
  assert.equal(unfinished.sourceText, 'Lan\t- Son A-B 100k (giao buổi tối');
  assert.ok(codes(one('Lan\t- Son A-B 100k ghi chú)')).includes('unmatched_parentheses'));
  assert.equal(one('Lan (Facebook ck)\tSon 100k').pay, 'Chưa rõ');
  assert.equal(one('Lan | Son | 100k | (Facebook ck)').pay, 'Chưa rõ');
});

test('older block input remains supported without adding a quantity field', () => {
  const { drafts } = parser.parse('Ha anh tran\n2 Son dưỡng ppr 100k\n(SHIP COD - ĐÃ ĐẶT HÀNG)\n\nBảo Ngọc\nSon Dior 009 unbox - túi\n(SHIP COD - ĐÃ ĐẶT HÀNG)\n\nBảo Ngọc\nKem dưỡng EM 30ml 225K\n(SHIP COD - ĐÃ ĐẶT HÀNG)\n\nTrúc (Thread naautuu_nt)\nSon Dior 029 unbox 340k\n(SHIP COD - ĐÃ ĐẶT HÀNG)\n\nPhuong Thao IG\nSon Dior 029 fullbox + túi 590k\n(SHIP COD - ĐÃ ĐẶT HÀNG)\n\nĐoàn Lâm Anh\nSon Dior 024 unbox 340k\n(SHIP COD - ĐÃ ĐẶT HÀNG)');
  assert.equal(drafts.length, 6);
  assert.equal(drafts.filter(draft => !draft.issues.length).length, 4);
  assert.equal(Object.hasOwn(drafts[0], 'quantity'), false);
  assert.equal(drafts[0].candidateAmountVnd, 100000);
  assert.equal(drafts[0].amountVnd, null);
  assert.ok(codes(drafts[0]).includes('ambiguous_price_scope'));
  assert.equal(drafts[0].item, '2 Son dưỡng ppr');
  assert.ok(codes(drafts[1]).includes('missing_price'));
  assert.equal(drafts[2].item, 'Kem dưỡng EM 30ml');
  assert.equal(drafts[3].item, 'Son Dior 029 unbox');
  assert.equal(drafts[3].pay, 'COD');
  assert.equal(drafts[3].del, 'Chưa giao');
});

test('explicit Vietnamese money notation normalizes to whole VND', () => {
  for (const [input, expected] of [['340k', 340000], ['340K', 340000], ['340.000đ', 340000], ['340 000 ₫', 340000], ['340000 VNĐ', 340000], ['340.000', 340000], ['1tr2', 1200000], ['1tr250', 1250000], ['1,2tr', 1200000], ['1.2 triệu', 1200000], ['12,5k', 12500], ['0.125k', 125], ['1.001k', 1001], ['100 nghìn', 100000]]) {
    assert.equal(one('Lan\nSon ' + input).amountVnd, expected, input);
  }
});

test('explicit per-item prices require a manually entered order total without multiplication', () => {
  for (const text of ['2 Son 100k/cây', '2 x Son 100k/sp', 'Son x2 100k/sp']) {
    const draft = one('Lan\n' + text);
    assert.equal(draft.amountVnd, null);
    assert.ok(codes(draft).includes('missing_price'));
    assert.ok(codes({ ...draft, reviewed: true }).includes('missing_price'));
    assert.equal(codes({ ...draft, amountVnd: 200000, priceBasis: 'total' }).length, 0);
  }
  const unitColumn = one('Tên khách\tSản phẩm\tSố lượng\tĐơn giá (nghìn đồng)\nLan\tSon\t2\t100');
  assert.equal(unitColumn.amountVnd, null);
  assert.equal(unitColumn.note, 'Số lượng: 2');
  assert.ok(codes(unitColumn).includes('missing_price'));
  assert.equal(parser.resolvePrice, undefined);
});

test('an explicit quantity with unlabeled price never silently becomes a total', () => {
  for (const product of ['2 cây Dior 029 340k', '2 Son Dior 029 340k', 'Son Dior 029 x2 340k', '2 x Son Dior 029 340k', 'Son Dior 029 ×2 340k']) {
    const draft = one('Lan\t' + product);
    assert.equal(draft.amountVnd, null, product);
    assert.equal(draft.priceBasis, 'missing', product);
    assert.equal(draft.candidateAmountVnd, 340000, product);
    assert.ok(codes(draft).includes('ambiguous_price_scope'), product);
    assert.ok(codes({ ...draft, reviewed: true }).includes('missing_price'), product);
    assert.equal(Object.hasOwn(draft, 'quantity'), false);
  }
  assert.equal(one('Lan mua 2 cây Dior 029 340k').amountVnd, null);
  assert.equal(one('Tên khách\tSản phẩm\tSố lượng\tGiá\nLan\tSon Dior 029\t2\t340k').amountVnd, null);
  assert.equal(one('Lan\nSon Dior 029\nSố lượng: 2\nGiá: 340k').amountVnd, null);
  for (const input of [
    'Ngọc lấy 2 thỏi son 340k, cọc 100k',
    'Ngọc lấy Son x2 340k, cọc 100k',
    'Ngọc lấy 2 cây Dior 029 và 009 mỗi cây 340k, cọc 100k'
  ]) assert.equal(one(input).amountVnd, null, input);
  for (const product of ['Son Dior 029 340k', 'Kem EM 30ml 340k', '30 ml serum 340k', 'Son AX2 340k', '1 cây Dior 029 340k']) {
    assert.equal(one('Lan\t' + product).amountVnd, 340000, product);
  }
  const unit = one('Lan\t2 cây Dior 029 340k/cây');
  assert.equal(unit.priceBasis, 'unit');
  assert.ok(!codes(unit).includes('ambiguous_price_scope'));
});

test('an explicit stated total remains usable even when a quantity is present', () => {
  for (const input of [
    'Lan\t2 cây Dior 029 tổng 680k',
    'Lan\n2 Son Dior 029\nThành tiền: 680000đ',
    'Lan\tSon Dior 029 x2, cả đơn 680k',
    'Lan\tSon Dior 029 x2, 680k cho cả 2 cây',
    'Tên khách\tSản phẩm\tSố lượng\tThành tiền (nghìn đồng)\nLan\tSon Dior 029\t2\t680'
  ]) {
    const draft = one(input);
    assert.equal(draft.amountVnd, 680000, input);
    assert.equal(draft.priceBasis, 'total', input);
    assert.ok(!codes(draft).includes('ambiguous_price_scope'), input);
  }
});

test('product codes, sizes and phone numbers never become money', () => {
  for (const item of ['Son Dior 029', 'Kem EM 30ml SPF50', 'Serum 30 ml', 'Serum SKU100KX', 'Liên hệ 0901234567', 'Liên hệ 090.123.4567']) {
    const draft = one('Lan\n' + item);
    assert.equal(draft.amountVnd, null, item);
    assert.equal(draft.item, item);
  }
  assert.equal(one('Lan\n30 ml kem 100k').item, '30 ml kem');
});

test('status lines separate adjacent orders without blank lines', () => {
  const { drafts } = parser.parse('Lan\nSon 100k\nSHIP COD\nĐÃ ĐẶT HÀNG\nNgọc\nKem 225k\nĐÃ CK\nĐÃ GIAO');
  assert.equal(drafts.length, 2);
  assert.equal(drafts[0].name, 'Lan');
  assert.equal(drafts[0].pay, 'COD');
  assert.equal(drafts[1].pay, 'CK');
  assert.equal(drafts[1].del, 'Đã giao');
  assert.equal(one('Lan\nSon 100k\nChưa CK').pay, 'Chưa thanh toán');
  assert.equal(one('Lan\nSon Dior 029 unbox 340k COD').pay, 'COD');
  assert.equal(one('Lan\nSon Dior 029 unbox 340k COD').item, 'Son Dior 029 unbox');
  assert.equal(one('Lan\nSon 100k (SHIP COD - ĐÃ ĐẶT HÀNG)').del, 'Chưa giao');
});

test('tab and pipe tables preserve blank fields and understand column headers', () => {
  const { drafts } = parser.parse('Tên khách\tSản phẩm\tSố lượng\tThành tiền (nghìn đồng)\tThanh toán\nLan\tSon Dior 029\t2\t100\tCOD\nNgọc\tKem 30ml\t1\t225\tCK');
  assert.equal(drafts.length, 2);
  assert.equal(drafts[0].amountVnd, 100000);
  assert.equal(drafts[0].note, 'Số lượng: 2');
  assert.equal(drafts[0].item, 'Son Dior 029');
  assert.equal(drafts[1].amountVnd, 225000);
  assert.equal(one('Lan | Son 30ml | 225k | COD').amountVnd, 225000);
  assert.ok(codes(one('Lan\t\t225k')).includes('missing_item'));
  assert.ok(codes(one('| Son | 100k')).includes('missing_name'));
  assert.equal(one('\tSon\t100k').item, 'Son');
  assert.ok(codes(one('\tSon\t100k')).includes('missing_name'));
  assert.equal(one('Lan\nSon\nGiá: 340000đ').amountVnd, 340000);
  assert.equal(one('Tên khách | Sản phẩm | Giá (₫)\nLan | Son | 340000').amountVnd, 340000);
});

test('bare prices without currency require an explicit total instead of guessing a unit', () => {
  const draft = one('Lan | Son | 340 | COD');
  assert.equal(draft.amountVnd, null);
  assert.ok(codes(draft).includes('ambiguous_money_unit'));
  assert.ok(codes({ ...draft, reviewed: true }).includes('missing_price'));
  assert.equal(codes({ ...draft, amountVnd: 340000, reviewed: true, priceBasis: 'total' }).length, 0);
});

test('same customer stays separate; repeated blocks require duplicate review', () => {
  const { drafts } = parser.parse('Ngọc\nSon 100k\n\nNgọc\nKem 225k');
  assert.equal(drafts.length, 2);
  assert.ok(drafts.every(draft => !draft.issues.length));
  const duplicated = parser.parse('Ngọc\nSon 100k\n\nNgọc\nSon 100k').drafts;
  assert.ok(duplicated.every(draft => codes(draft).includes('possible_duplicate')));
  assert.equal(codes({ ...duplicated[0], reviewed: true }).length, 0);
});

test('multiple prices and leftover lines remain reviewable and preserve their source', () => {
  const draft = one('Lan\nSon 340k, ship 30k\nCọc 100k');
  assert.equal(draft.amountVnd, null);
  assert.ok(codes(draft).includes('multiple_money'));
  assert.ok(codes(draft).includes('unparsed_text'));
  assert.ok(draft.sourceText.includes('Cọc 100k'));
  assert.ok(draft.note.includes('Cọc 100k'));
  assert.ok(codes({ ...draft, reviewed: true }).includes('missing_price'));
  assert.equal(codes({ ...draft, reviewed: true, amountVnd: 370000, priceBasis: 'total' }).length, 0);
});

test('unrecognized partial text produces an incomplete draft, not an invented order', () => {
  const draft = one('Nhớ gọi lại khách ngày mai');
  assert.equal(draft.name, '');
  assert.equal(draft.amountVnd, null);
  assert.ok(codes(draft).includes('missing_name'));
  assert.ok(codes(draft).includes('missing_price'));
  assert.ok(codes(one('SHIP COD')).includes('missing_item'));
});

test('manual edits recalculate validation while structural acknowledgments stay explicit', () => {
  const draft = one('Lan\nSon');
  assert.ok(codes({ ...draft, amountVnd: 340000, priceBasis: 'total' }).length === 0);
  for (const invalid of [-1, NaN, Infinity, 0.5, 9000000000001]) assert.ok(codes({ ...draft, amountVnd: invalid }).includes('invalid_amount'));
  assert.ok(codes(one('Lan\nSon 0.0001k')).includes('invalid_amount'));
  assert.ok(codes({ ...draft, name: ' ', reviewed: true }).includes('missing_name'));
  const extra = { ...draft, amountVnd: 340000, issues: [{ code: 'existing_duplicate', message: 'Already in demo' }] };
  assert.ok(codes(extra).includes('existing_duplicate'));
  assert.equal(codes({ ...extra, reviewed: true }).length, 0);
});

test('HTML stays literal data, and line endings and Unicode spaces normalize', () => {
  const draft = one('<img src=x onerror=alert>\r\nSon\u00a0340k\r\n\r\n');
  assert.equal(draft.name, '<img src=x onerror=alert>');
  assert.equal(draft.amountVnd, 340000);
  assert.equal(draft.item, 'Son');
});

test('empty input and explicit limits fail without truncation', () => {
  assert.throws(() => parser.parse('  \n '), /Hãy dán/);
  assert.throws(() => parser.parse(null), /Hãy dán/);
  assert.throws(() => parser.parse('x'.repeat(20001)), /20.000/);
  assert.equal(parser.parse(Array.from({ length: 100 }, (_, index) => 'Khách ' + index + '\nSon 1k').join('\n\n')).drafts.length, 100);
  assert.throws(() => parser.parse(Array.from({ length: 101 }, (_, index) => 'Khách ' + index + '\nSon 1k').join('\n\n')), /100 đơn/);
});

test('adjacent conversational orders never merge and preserve the exact total', () => {
  const rows = parser.parse('Quỳnh mua túi hãng 500k\nHoa mua son dior 460k (mai ship cod)').drafts;
  assert.deepEqual(rows.map(d => [d.name, d.item, d.amountVnd, d.pay, d.note, d.issues.length]), [
    ['Quỳnh', 'túi hãng', 500000, 'Chưa rõ', '', 0],
    ['Hoa', 'son dior', 460000, 'COD', 'mai ship cod', 0]
  ]);
  assert.equal(rows.reduce((sum, d) => sum + d.amountVnd, 0), 960000);
});
test('ambiguous conversational orders stay separate and remain eligible for AI review', () => {
  const rows = parser.parse('Lan lấy kem 225k nha\nHoa mua son Dior 460k').drafts;
  assert.equal(rows.length, 2);
  assert.ok(codes(rows[0]).includes('unparsed_text'));
  assert.equal(rows[1].amountVnd, 460000);
});
test('a price accidentally assigned to the customer blocks automatic selection', () => {
  const row = one('Quỳnh túi hãng 500k\nHoa son Dior 460k');
  assert.equal(row.amountVnd, null);
  assert.ok(codes(row).includes('unparsed_text'));
  assert.ok(codes(row).includes('multiple_money'));
});
test('V4 explicitly calculates two variant prices, add-on and deposit without netting the order total', () => {
  const d = one('Ngọc lấy Dior 029 và 009 mỗi cây 340k, thêm túi 50k, cọc 200k, mai ship COD');
  assert.equal(d.name, 'Ngọc');
  assert.equal(d.item, 'Dior 029 + Dior 009 + túi');
  assert.equal(d.amountVnd, 730000);
  assert.equal(d.pay, 'COD');
  assert.ok(d.note.includes('530.000đ'));
  assert.ok(d.note.includes('200.000đ'));
  assert.ok(codes(d).includes('calculated_total'));
  assert.equal(one('Ngọc lấy son 340k, cọc 500k').amountVnd, null);
  assert.equal(one('Ngọc lấy son 340k, thêm túi chưa rõ giá, cọc 200k').amountVnd, null);
});
test('V4 accepts sentence-ending punctuation from the exact copied example', () => {
  for (const ending of ['.', '!', '?', '。', '...', '']) {
    const source = 'Ngọc lấy Dior 029 và 009 mỗi cây 340k, thêm túi 50k, cọc 200k, mai ship COD' + ending;
    const d = one(source);
    assert.equal(d.sourceText, source);
    assert.equal(d.amountVnd, 730000);
    assert.equal(d.pay, 'COD');
    assert.ok(d.note.includes('530.000đ'));
  }
  assert.equal(one('Ngọc lấy son 340k, cọc 200k.').amountVnd, 340000);
  assert.equal(one('Ngọc lấy son 340k, thêm túi 50.000đ.').amountVnd, 390000);
  assert.equal(one('Ngọc lấy son 340k, cọc 500k.').amountVnd, null);
});
test('V4 preserves decimal commas inside prices while separating clauses', () => {
  const source = 'Ngọc lấy Dior 029 và 009 mỗi cây 340k, thêm túi 1,5tr, cọc 200k, mai ship COD.';
  const draft = one(source);
  assert.equal(draft.sourceText, source);
  assert.equal(draft.amountVnd, 2180000);
  assert.ok(draft.note.includes('1.980.000đ'));
  assert.equal(one('Ngọc lấy son 1,5tr; cọc 0,2tr.').amountVnd, 1500000);
  assert.equal(one('Ngọc lấy son 1,5tr, thêm túi chưa rõ giá, cọc 200k.').amountVnd, null);
});

test('one tabbed customer row followed by bullet products and a total stays one complete order', () => {
  const source = 'Nhi Khúc\t- Son Dior 001 unbox 340k\n- Son Romand 08 165k\n- Son Dior 029 unbox 340k\n- Son dưỡng dâu 50k\nTổng 895k';
  const result = parser.parse(source);
  assert.equal(result.drafts.length, 1);
  const draft = result.drafts[0];
  assert.equal(draft.name, 'Nhi Khúc');
  assert.equal(draft.item, 'Son Dior 001 unbox + Son Romand 08 + Son Dior 029 unbox + Son dưỡng dâu');
  assert.equal(draft.amountVnd, 895000);
  assert.equal(draft.candidateAmountVnd, 895000);
  assert.equal(draft.priceBasis, 'total');
  assert.equal(draft.sourceText, source);
  assert.equal(draft.issues.length, 0);
  assert.deepEqual(result.warnings, []);
  assert.equal(Object.hasOwn(draft, 'quantity'), false);
});
test('multiline orders without an explicit total sum all priced product lines and retain one customer', () => {
  const draft = one('Nhi Khúc\t- Son Dior 001 unbox 340k\n- Son Romand 08 165k\n- Son Dior 029 unbox 340k\n- Son dưỡng dâu 50k');
  assert.equal(draft.name, 'Nhi Khúc');
  assert.equal(draft.amountVnd, 895000);
  assert.ok(codes(draft).includes('calculated_total'));
});
test('multiline explicit total mismatch is not silently accepted and remains eligible for AI review', () => {
  const draft = one('Nhi Khúc\t- Son Dior 001 unbox 340k\n- Son Romand 08 165k\nTổng 900k');
  assert.equal(draft.amountVnd, null);
  assert.equal(draft.candidateAmountVnd, 900000);
  assert.ok(codes(draft).includes('total_mismatch'));
  assert.ok(codes(draft).includes('unparsed_text'));
});
test('multiline products can use a separate price column and a total row', () => {
  const draft = one('Tên khách\tSản phẩm\tGiá\nNhi Khúc\t- Son Dior 001 unbox\t340k\n- Son Romand 08 165k\nTổng 505k');
  assert.equal(draft.name, 'Nhi Khúc');
  assert.equal(draft.item, 'Son Dior 001 unbox + Son Romand 08');
  assert.equal(draft.amountVnd, 505000);
});
test('adjacent tabbed customers with their own bullet lists stay in separate orders', () => {
  const result = parser.parse('Nhi Khúc\t- Son Dior 001 340k\n- Son Romand 08 165k\nTổng 505k\nHoa\t- Kem EM 225k\n- Serum 100k\nTổng 325k');
  assert.equal(result.drafts.length, 2);
  assert.deepEqual(result.drafts.map(d => [d.name, d.amountVnd]), [['Nhi Khúc', 505000], ['Hoa', 325000]]);
});
test('a multiline total is trusted only when it matches the sum of explicit product prices', () => {
  const draft = one('Nhi Khúc\t- Son A 340k\n- Son B chưa rõ giá\nTổng 500k');
  assert.equal(draft.amountVnd, 500000);
  assert.ok(codes(draft).includes('unpriced_line_item'));
});

test('compound million and thousand prices retain exact VND and product codes', () => {
  for (const [price, amount] of [["1tr300k",1300000],["1tr 300k",1300000],["1 triệu 300k",1300000],["1tr3",1300000],["1 triệu 3",1300000],["1300k",1300000],["1,3tr",1300000],["1tr50k",1050000],["1tr5k",1005000],["2tr450k",2450000],["1 triệu 350 nghìn",1350000],["2tr05",2050000]]) {
    const draft = one('Hoa\t- Son Dior 029 ' + price);
    assert.equal(draft.amountVnd, amount);
    assert.equal(draft.item, 'Son Dior 029');
    assert.equal(draft.issues.length, 0);
  }
  const result = parser.parse("Bích ngọc\t- Kem chống nắng DBH 1tr300k \nThanh nhàn\t- Kem mắt Pretyskin 180k");
  assert.deepEqual(result.drafts.map(d => d.amountVnd), [1300000, 180000]);
});

test('V5 extracts product variants, descriptions, adjustments, deposit and COD from reported sentence', () => {
  const d = one("Ngọc Anh lấy 2 son Dior màu 001 và 029 đồng giá 340k/cây, thêm kem chống nắng DBH 1tr300k loại 50ml, son Romand 08 giá 165k, bớt khách 45k, ship 30k, khách đã cọc 500k, phần còn lại COD, hàng đã đặt.");
  assert.equal(d.name, 'Ngọc Anh');
  assert.equal(d.item, 'son Dior 001 + son Dior 029 + kem chống nắng DBH loại 50ml + son Romand 08');
  assert.equal(d.amountVnd, 2130000);
  assert.equal(d.pay, 'COD');
  assert.equal(d.del, 'Chưa giao');
  assert.ok(d.note.includes('1.630.000đ'));
  assert.ok(d.note.includes('500.000đ'));
  assert.ok(codes(d).includes('calculated_total'));
});
test('V5 calculates only explicit and internally consistent money roles', () => {
  for (const [source, expected] of [["Lan lấy son 340k, bớt 20k, ship 30k, cọc 100k, còn lại COD",350000],["Lan lấy son 340k, kem 150k, free ship, tổng 490k",490000],["Lan lấy son 340k, giảm 400k",null],["Lan lấy son 340k, ship 30k, ship 20k",null],["Lan lấy son 340k, cọc 500k",null],["Lan lấy son 340k, ship 30k, tổng 360k",null],["Lan lấy son 340k, cọc 100k, còn lại COD 200k",null],["Lan lấy son 340k, thêm kem chưa rõ giá, ship 30k",null],["Lan lấy 3 son Dior màu 001 và 029 đồng giá 340k/cây, ship 30k",null],["Lan lấy 2 son Dior 340k/cây, giảm 20k",660000],["Lan lấy son Dior 029 đồng giá 340k",340000]]) assert.equal(one(source).amountVnd, expected, source);
});

test('inline priced bundles sum exactly without splitting shared-price accessories', () => {
  const cases = [
    ['Son Dior 029 unbox + túi 380K - Son Dior 009 fullbox 550k', 930000, 'Son Dior 029 unbox + túi + Son Dior 009 fullbox'],
    ['HL Dior 002 + túi hãng 1tr570K - Son Dior 009 unbox 340K', 1910000, 'HL Dior 002 + túi hãng + Son Dior 009 unbox'],
    ['Lăn gót chân 140k - Đậu đỏ 70k - Má hồng Nars 380k - son dưỡng Ppr 50k', 640000, 'Lăn gót chân + Đậu đỏ + Má hồng Nars + son dưỡng Ppr'],
    ['Son A-B 100k - Son A-B 100k', 200000, 'Son A-B + Son A-B']
  ];
  for (const [products, amount, item] of cases) {
    const source = 'Lan\t- ' + products + ' (SHIP COD - ĐÃ ĐẶT HÀNG)';
    const row = one(source);
    assert.equal(row.amountVnd, amount, source);
    assert.equal(row.item, item);
    assert.equal(row.sourceText, source);
    assert.equal(row.pay, 'COD');
    assert.equal(row.del, 'Chưa giao');
    assert.deepEqual(codes(row), ['calculated_total']);
    assert.match(row.calculation, /Tổng đơn:/);
    assert.doesNotMatch(row.note, /Tổng đơn:/);
  }
  const singleBundle = one('Lan\t- Son YSL 11 - túi 730K (SHIP COD - ĐÃ ĐẶT HÀNG)');
  assert.equal(singleBundle.amountVnd, 730000);
  assert.equal(singleBundle.item, 'Son YSL 11 - túi');
  assert.equal(singleBundle.issues.length, 0);
});

test('inline separators never turn unpriced products, unit prices or financial roles into an order total', () => {
  for (const products of [
    'Son 380k - túi chưa có giá', 'Son 380k - túi',
    'Son 380k - cọc 100k', 'Son 380k - giảm 40k', 'Son 380k - ship 30k',
    '2 Son 100k - túi 40k', 'hai Son 100k - túi 40k',
    'Son 100k/cây - túi 40k', 'Son 380k - Kem 0.0001k',
    'Son 380k - Kem 340k - tổng 720k', 'Son 380k - Kem -40k',
    'Son 590k thu COD 40k - kem chưa có giá', 'Son 590k thu COD 40k + kem',
    'Son 590k thu COD 40k thêm kem', 'Son 590k thu COD 40k túi chưa có giá'
  ]) {
    const row = one('Lan\t' + products);
    assert.equal(row.amountVnd, null, products);
    assert.ok(codes(row).includes('missing_price'), products);
    assert.ok(codes({...row, reviewed: true}).includes('missing_price'), products);
  }
});

test('packing instructions outside parentheses become notes on the existing order', () => {
  for (const suffix of ['mai đóng', 'chưa đóng', 'ngày mai đóng hàng', 'chua dong']) {
    for (const separator of [' ', '\n']) {
      const row = one('Lan (Thread demo)\t- Son Dior 024 unbox 340k (SHIP COD - ĐÃ ĐẶT HÀNG)' + separator + suffix);
      assert.equal(row.name, 'Lan');
      assert.equal(row.item, 'Son Dior 024 unbox');
      assert.equal(row.amountVnd, 340000);
      assert.ok(row.note.split('\n').includes(suffix), suffix);
      assert.equal(row.issues.length, 0);
    }
  }
  const many = one('Lan\t- Son 100k - Kem 200k (SHIP COD) chưa đóng');
  assert.equal(many.amountVnd, 300000);
  assert.equal(many.item, 'Son + Kem');
  assert.match(many.note, /chưa đóng/);
  const natural = one('Lan mua Son 340k mai đóng');
  assert.equal(natural.name, 'Lan');
  assert.equal(natural.item, 'Son');
  assert.equal(natural.note, 'mai đóng');
});

test('COD collection is retained separately from the known product total, including zero and negation', () => {
  for (const instruction of ['thu cod 40k túi', 'thu COD 0đ', 'chưa thu COD 40k', 'không thu COD 40k', 'không cần thu COD 40k túi', 'chưa cần thu COD 40k túi', 'không muốn thu COD 40k']) {
    for (const separator of [' ', '\n']) {
      const row = one('Lan\t- Son Dior 009 fullbox + túi 590k (SHIP COD - ĐÃ ĐẶT HÀNG)' + separator + instruction);
      assert.equal(row.amountVnd, 590000, instruction);
      assert.equal(row.item, 'Son Dior 009 fullbox + túi');
      assert.ok(row.note.split('\n').includes(instruction));
      assert.deepEqual(codes(row), ['balance_review']);
      assert.ok(!/Đã cọc|Đã thanh toán|550\.000/.test(row.note));
    }
  }
});

test('unlabeled multiple-item price remains ambiguous with the quantity preserved', () => {
  for (const product of ['2 Son dưỡng ppr', 'hai Son dưỡng ppr']) {
    const row = one('Lan\t' + product + ' 100k (SHIP COD - ĐÃ ĐẶT HÀNG)');
    assert.equal(row.item, product);
    assert.equal(row.amountVnd, null);
    assert.equal(row.candidateAmountVnd, 100000);
    assert.equal(row.priceBasis, 'missing');
    assert.ok(codes(row).includes('ambiguous_price_scope'));
    assert.equal(Object.hasOwn(row, 'quantity'), false);
  }
});
const kieu = 'Thu Kiều\n- Son Dior 029 unbox + túi hãng 380k\n- Son Dior 009 fullbox 550k';
const trang = 'Yen Trang IG\n- Son Dior 009 unbox';

test('a standalone customer owns every priced line, with or without list markers', () => {
  for (const marker of ['- ', '• ', '● ', '– ', '']) {
    const source = kieu.replaceAll('- ', marker);
    const { drafts } = parser.parse(source);
    assert.equal(drafts.length, 1);
    const [row] = drafts;
    assert.equal(row.name, 'Thu Kiều');
    assert.equal(row.item, 'Son Dior 029 unbox + túi hãng + Son Dior 009 fullbox');
    assert.equal(row.amountVnd, 930000);
    assert.equal(row.sourceText, source);
    assert.deepEqual(codes(row), ['calculated_total']);
    assert.match(row.calculation, /380\.000.*550\.000.*930\.000/);
    assert.equal(row.note, '');
  }
});

test('the position of an accessory relative to its price matters, including a separately stated total', () => {
  for (const base of [trang, trang.replace('\n', '\t')]) {
    const bundle = one(base + ' + túi 380k');
    assert.equal(bundle.item, 'Son Dior 009 unbox + túi');
    assert.equal(bundle.amountVnd, 380000);
    assert.deepEqual(codes(bundle), []);
    const incomplete = one(base + ' 340k + túi');
    assert.equal(incomplete.item, bundle.item);
    assert.equal(incomplete.amountVnd, null);
    assert.ok(codes(incomplete).includes('ambiguous_price_scope'));
    assert.ok(codes({ ...incomplete, reviewed: true }).includes('missing_price'));
    for (const tail of ['\nTổng 380k', ', tổng 380k', ' Tổng: 380k']) {
      const row = one(base + ' 340k + túi' + tail);
      assert.equal(row.amountVnd, 380000);
      assert.equal(row.item, bundle.item);
      assert.ok(!codes(row).includes('total_mismatch'));
    }
  }
});

test('adjacent lists keep repeated items, status, totals and source on their own customer', () => {
  for (const gap of ['\n', '\n\n']) for (const marker of ['- ', '']) {
    const same = kieu.replaceAll('- ', marker);
    const second = same.replace('Thu Kiều', 'Yen Trang IG');
    const third = same.replace('Thu Kiều', 'Lan') + '\n(SHIP COD - ĐÃ ĐẶT HÀNG)\nTổng 930k';
    const fourth = 'Vy\t- Kem 90k\n- Son 110k\nTổng 200k';
    const list = [same, second + '\nTổng 930k\n(SHIP COD - ĐÃ ĐẶT HÀNG)', third, fourth];
    const { drafts } = parser.parse(list.join(gap));
    assert.deepEqual(drafts.map(d => d.sourceText), list);
    assert.deepEqual(drafts.map(d => [d.name, d.amountVnd]), [['Thu Kiều', 930000], ['Yen Trang IG', 930000], ['Lan', 930000], ['Vy', 200000]]);
    for (const row of drafts.slice(1, 3)) {
      assert.equal(row.pay, 'COD');
      assert.equal(row.del, 'Chưa giao');
      assert.match(row.note, /ĐÃ ĐẶT HÀNG/);
      assert.deepEqual(codes(row), []);
    }
  }
  const mismatch = one(kieu + '\nTổng 380k');
  assert.equal(mismatch.amountVnd, null);
  assert.ok(codes(mismatch).includes('total_mismatch'));
});

test('multiline financial instructions are separate from line prices and collections never reduce the order', () => {
  for (const marker of ['', '- ']) {
    const source = kieu + '\n' + ['Cọc 200k', 'Phí ship 30k', 'Giảm giá 10k', 'Thu COD 750k', 'Tổng 950k'].map(line => marker + line).join('\n');
    const { drafts } = parser.parse(source);
    assert.equal(drafts.length, 1);
    const [d] = drafts;
    assert.equal(d.amountVnd, 950000);
    assert.equal(d.pay, 'COD');
    assert.doesNotMatch(d.item, /cọc|ship|giảm|thu COD/i);
    assert.match(d.note, /200k/);
    assert.match(d.note, /750k/);
    assert.equal(one(source.replace('750k', '950k')).amountVnd, null);
    assert.equal(one(source.replace('950k', '930k')).amountVnd, null);
  }
  assert.equal(one(kieu + '\n- thu COD 40k túi').amountVnd, 930000);
  for (const tail of ['- cọc 1000k', 'Ship 30k\nShip 20k', '- đã giảm 50k', '- 550k', '- túi chưa rõ giá', 'Tổng tạm 930k']) {
    const row = one(kieu + '\n' + tail);
    assert.equal(row.amountVnd, null, tail);
    assert.ok(codes(row).some(code => ['unparsed_text', 'unaccounted_money', 'total_mismatch'].includes(code)), tail);
  }
});

test('an unassigned price or item cannot hide in a column or a multiline total', () => {
  for (const text of ['Lan\tSon 380k\t\tKem 550k\n- Tẩy trang 120k', 'Lan\n- Son 380k\n- 550k\nTổng 380k', 'Lan\tSon 380k\n- Kem 550k\nGhi chú: 50k']) {
    const row = one(text);
    assert.equal(row.sourceText, text);
    assert.ok(codes(row).includes('unaccounted_money'), text);
  }
});

test('a payment, an unpriced continuation or a quantity line cannot supply a false total', () => {
  for (const source of ['Lan\nCọc 100k', 'Lan\n- Ship 30k', 'Lan\tCọc 100k\n- Son 340k', 'Lan\nSon 100k\nSố lượng: 2', 'Lan\tSon\t340k + túi']) {
    const d = one(source);
    assert.equal(d.amountVnd, null, source);
    assert.ok(codes(d).includes('missing_price'), source);
  }
  const added = one(trang + ' 340k\n+ túi');
  assert.equal(added.item, 'Son Dior 009 unbox + túi');
  assert.equal(added.amountVnd, null);
  assert.ok(codes(added).includes('ambiguous_price_scope'));
  for (const text of [trang + ' 340k + túi\nTổng 300k', kieu + '\n- Kem\nTổng 380k']) {
    const d = one(text);
    assert.equal(d.amountVnd, null);
    assert.ok(codes(d).includes('total_mismatch'));
  }
  assert.equal(one('Mai\n- Son\nGiá: 340k\n- Kem\nGiá: 120k').amountVnd, 460000);
});

console.log('\n' + checks + ' parser checks passed.');
