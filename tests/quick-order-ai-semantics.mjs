// Pure extraction-contract tests: no network, account access, or order writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {IMPORT_OUTPUT_SCHEMA,validateImportOutput} from '../supabase/functions/order-chat/core.mjs';

const item=(parts,options={})=>({parts:Array.isArray(parts)?parts:[parts],quantityText:'',unitPriceText:'',lineTotalText:'',...options});
const draft=(sourceText,items,options={})=>({sourceText,name:'Lan',items,totalText:'',depositText:'',shippingText:'',discountText:'',balanceText:'',pay:'Chưa rõ',del:'Chưa rõ',note:'',...options});
const output=(drafts,id='a')=>({schemaVersion:2,segments:[{id,drafts}]});
const parse=(raw,source=raw.sourceText)=>validateImportOutput(output([raw]),[{id:'a',sourceText:source}]).segments[0].drafts[0];
const blocked=raw=>{const result=parse(raw);assert.equal(result.amountVnd,null,raw.sourceText);assert.ok(result.issues.some(value=>value.code==='missing_price'));return result;};

test('strict extraction schema has no AI-generated monetary or quantity numbers',()=>{
 const visit=node=>{if(node.type==='object'){assert.equal(node.additionalProperties,false);assert.deepEqual([...node.required].sort(),Object.keys(node.properties).sort());for(const value of Object.values(node.properties))visit(value);}if(node.type==='array')visit(node.items);};
 visit(IMPORT_OUTPUT_SCHEMA);
 assert.ok(!JSON.stringify(IMPORT_OUTPUT_SCHEMA).includes('amountVnd'));
 assert.ok(!JSON.stringify(IMPORT_OUTPUT_SCHEMA).includes('quantityValue'));
});

test('source evidence computes shared variants, accessory, deposit and balance',()=>{
 const source='Lan lấy Dior 029 và 009 mỗi cây 340k, thêm túi 50k; đã cọc 200k rồi; mai ship COD.';
 const result=parse(draft(source,[item(['Dior','029'],{unitPriceText:'mỗi cây 340k'}),item(['Dior','009'],{unitPriceText:'mỗi cây 340k'}),item('túi',{lineTotalText:'50k'})],{depositText:'đã cọc 200k',pay:'COD',note:'mai ship COD'}));
 assert.equal(result.amountVnd,730000);assert.equal(result.item,'Dior 029 + Dior 009 + túi');assert.equal(result.pay,'COD');assert.equal(result.priceBasis,'total');
 assert.match(result.note,/Đã cọc: 200\.000đ/);assert.match(result.note,/Còn phải thu: 530\.000đ/);assert.match(result.note,/mai ship COD/);
 assert.ok(result.issues.some(value=>value.code==='calculated_total'));
 assert.equal(Object.hasOwn(result,'quantity'),false);
});

test('explicit quantity multiplies only independently grounded unit price',()=>{
 const source='Lan lấy 2 cây Dior 029 giá 340k/cây, thêm túi 50k, cọc 200k, mai ship COD.';
 const result=parse(draft(source,[item('Dior 029',{quantityText:'2 cây',unitPriceText:'340k/cây'}),item('túi',{lineTotalText:'50k'})],{depositText:'cọc 200k',pay:'COD'}));
 assert.equal(result.amountVnd,730000);assert.match(result.calculation,/2 × 340\.000đ = 680\.000đ/);assert.doesNotMatch(result.note,/680\.000đ|Tổng đơn:/);assert.match(result.note,/Còn phải thu: 530\.000đ/);
 const wordSource='Lan lấy hai chai kem giá mỗi chai 125,5k.';
 assert.equal(parse(draft(wordSource,[item('kem',{quantityText:'hai chai',unitPriceText:'mỗi chai 125,5k'})])).amountVnd,251000);
});

test('currency conversion stays exact and cannot use a substring of a currency token',()=>{
 for(const [evidence,expected] of [['0.125k',125],['1.001k',1001],['1tr2',1200000],['1tr570K',1570000],['1 TR 5k',1005000],['2 triệu 050 nghìn',2050000],['340.000đ',340000],['340 000 VND',340000],['0đ',0],['1,5 triệu',1500000]])assert.equal(parse(draft('Lan lấy Son '+evidence,[item('Son',{lineTotalText:evidence})])).amountVnd,expected,evidence);
 for(const [source,evidence] of [['Lan lấy Son 1.001k','001k'],['Lan lấy Son 1340k','340k'],['Lan lấy Son ABC340k','340k'],['Lan lấy Son 0.0001k','0.0001k'],['Lan lấy Son -340k','-340k'],['Lan lấy Son 9000000000001đ','9000000000001đ']])blocked(draft(source,[item('Son',{lineTotalText:evidence})]));
 for(const [source,evidence] of [['Lan lấy Son 1tr570K','570K'],['Lan lấy Son 1tr570K','1tr570'],['Lan lấy Son ABC1tr570K','1tr570K'],['Lan lấy Son 1tr570K999','1tr570K'],['Lan lấy Son -1tr570K','-1tr570K'],['Lan lấy Son 9000000tr001K','9000000tr001K']])blocked(draft(source,[item('Son',{lineTotalText:evidence})]));
});

test('priced bundles keep their accessories and compound currency totals',()=>{
 const first='Lan\t- Son Dior 029 unbox + túi 380K - Son Dior 009 fullbox 550k (SHIP COD - ĐÃ ĐẶT HÀNG)';
 assert.equal(parse(draft(first,[item('Son Dior 029 unbox + túi',{lineTotalText:'380K'}),item('Son Dior 009 fullbox',{lineTotalText:'550k'})],{pay:'COD',del:'Chưa giao'})).amountVnd,930000);
 const second='Lan\t- HL Dior 002 + túi hãng 1tr570K - Son Dior 009 unbox 340K (SHIP COD - ĐÃ ĐẶT HÀNG)';
 const result=parse(draft(second,[item('HL Dior 002 + túi hãng',{lineTotalText:'1tr570K'}),item('Son Dior 009 unbox',{lineTotalText:'340K'})],{pay:'COD',del:'Chưa giao'}));
 assert.equal(result.amountVnd,1910000);assert.equal(result.item,'HL Dior 002 + túi hãng + Son Dior 009 unbox');
});

test('separate COD collection preserves verified product value without inventing a deposit',()=>{
 const source='Lan\t- Son Dior 009 fullbox + túi 590k (SHIP COD - ĐÃ ĐẶT HÀNG) thu cod 40k túi';
 const result=parse(draft(source,[item('Son Dior 009 fullbox + túi',{lineTotalText:'590k'})],{balanceText:'thu cod 40k túi',pay:'COD',del:'Chưa giao'}));
 assert.equal(result.amountVnd,590000);assert.equal(result.priceBasis,'total');assert.match(result.note,/thu cod 40k túi/);
 assert.match(result.note,/Còn phải thu: 40\.000đ/);assert.doesNotMatch(result.note,/550\.000|Đã cọc/);
 assert.ok(result.issues.some(value=>value.code==='balance_review'));assert.ok(!result.issues.some(value=>value.code==='inconsistent_total'));
 const explicitZero='Lan lấy Son 590k, đã cọc 0đ, còn 40k COD';
 blocked(draft(explicitZero,[item('Son',{lineTotalText:'590k'})],{depositText:'đã cọc 0đ',balanceText:'còn 40k',pay:'COD'}));
 const omitted=parse(draft(source,[item('Son Dior 009 fullbox + túi',{lineTotalText:'590k'})],{pay:'COD'}));
 assert.equal(omitted.amountVnd,null);assert.match(omitted.note,/thu cod 40k túi/);
});

test('unresolved counts and omitted operational notes survive in the final draft fields',()=>{
 const source='Lan\t2 Son dưỡng ppr 100k (SHIP COD - ĐÃ ĐẶT HÀNG)';
 const result=parse(draft(source,[item('Son dưỡng ppr',{quantityText:'2',unitPriceText:'100k'})],{pay:'COD',del:'Chưa giao'}));
 assert.equal(result.amountVnd,null);assert.equal(result.priceBasis,'missing');assert.match(result.note,/2 Son dưỡng ppr 100k/);
 assert.doesNotMatch(result.note,/Tổng đơn:|100\.000đ =|200\.000/);
 const omitted=parse(draft(source,[item('Son dưỡng ppr')],{pay:'COD'}));assert.equal(omitted.amountVnd,null);assert.match(omitted.note,/2 Son dưỡng ppr 100k/);
 const explicit='Lan lấy 2 cây Son thành tiền 100k';
 const total=parse(draft(explicit,[item('Son',{quantityText:'2 cây',lineTotalText:'thành tiền 100k'})]));
 assert.equal(total.amountVnd,100000);assert.match(total.note,/2 cây Son thành tiền 100k/);
 for(const note of ['mai đóng','chưa đóng','đang đóng gói']){
  const text='Lan\t- Son Dior 024 unbox 340k (SHIP COD - ĐÃ ĐẶT HÀNG) '+note;
  const parsed=parse(draft(text,[item('Son Dior 024 unbox',{lineTotalText:'340k'})],{pay:'COD',del:'Chưa giao'}));
  assert.equal(parsed.amountVnd,340000);assert.ok(parsed.note.includes(note));assert.equal(parsed.item,'Son Dior 024 unbox');
 }
 for(const note of ['chưa thu COD 40k','không thu COD 40k','sẽ thu COD 40k','mai thu COD 40k','không cần thu COD 40k túi','chưa cần thu COD 40k túi','không muốn thu COD 40k','không phải thu COD 40k','khong can thu COD 40k tui']){
  const text='Lan lấy Son 590k, '+note;
  const parsed=parse(draft(text,[item('Son',{lineTotalText:'590k'})],{balanceText:'thu COD 40k',note:'thu COD 40k'}));
  assert.equal(parsed.amountVnd,null);assert.ok(parsed.note.includes(note));assert.doesNotMatch(parsed.note,/Còn phải thu:|Đã cọc:/);
  assert.ok(!parsed.note.split('\n').includes('thu COD 40k'));
 }
});

test('parentheses become notes and their money cannot become product price',()=>{
 const source='Lan (IG lan.demo) lấy - Son Dior 029 340k (SHIP COD - ĐÃ ĐẶT HÀNG; ship 30k)';
 const result=parse(draft(source,[item('- Son Dior 029',{lineTotalText:'340k'})],{name:'Lan (IG lan.demo)',pay:'COD',del:'Chưa giao'}));
 assert.equal(result.name,'Lan');assert.equal(result.item,'Son Dior 029');assert.equal(result.amountVnd,340000);assert.equal(result.pay,'COD');assert.equal(result.del,'Chưa giao');
 assert.match(result.note,/IG lan.demo/);assert.match(result.note,/ship 30k/);
 blocked(draft('Lan lấy Son (giá 340k)',[item('Son',{lineTotalText:'340k'})]));
});

test('omitted delivery is recovered only from a single explicit source state',()=>{
 for(const [note,expected] of [
  ['SHIP COD - ĐÃ ĐẶT HÀNG','Chưa giao'],['đã giao','Đã giao'],['đã hủy','Đã hủy'],
  ['chưa giao; đã giao','Chưa rõ'],['chưa giao đã giao','Chưa rõ'],
  ['không xác nhận đã giao','Chưa rõ'],['nếu đã giao','Chưa rõ'],['sẽ hủy đơn','Chưa rõ'],
  ['đã giao chưa?','Chưa rõ'],['chưa chắc đã đặt hàng','Chưa rõ'],['IG đã giao','Chưa rõ']
 ]){
  const result=parse(draft('Lan lấy Son 340k ('+note+')',[item('Son',{lineTotalText:'340k'})]));
  assert.equal(result.del,expected,note);assert.equal(result.pay,'Chưa rõ','payment recovery is unchanged');
 }
 const source='Lan lấy 2 Son dưỡng ppr 100k (SHIP COD - ĐÃ ĐẶT HÀNG)';
 const result=parse(draft(source,[item('Son dưỡng ppr',{lineTotalText:'100k'})],{pay:'COD'}));
 assert.equal(result.del,'Chưa giao');assert.equal(result.amountVnd,null);assert.match(result.note,/2 Son dưỡng ppr 100k/);
});

test('missing or ambiguous quantity never silently becomes a one-unit total',()=>{
 for(const phrase of ['2 cây Son','10 cây Son','100 cây Son','Son x2','Son 2x','2 Son','hai cây Son']){
  const source='Lan lấy '+phrase+' 340k';blocked(draft(source,[item('Son',{lineTotalText:'340k'})]));
 }
 blocked(draft('Lan lấy Son giá 340k/cây',[item('Son',{unitPriceText:'340k/cây'})]));
 blocked(draft('Lan lấy 2 cây Son 340k/cây',[item('Son',{quantityText:'3 cây',unitPriceText:'340k/cây'})]));
 // Explicit per-line total is usable when the source labels it as such.
 const source='Lan lấy 2 cây Son thành tiền 680k';
 assert.equal(parse(draft(source,[item('Son',{quantityText:'2 cây',lineTotalText:'thành tiền 680k'})])).amountVnd,680000);
 const suffix='Lan lấy Son 2x giá 340k/cây';
 assert.equal(parse(draft(suffix,[item('Son',{quantityText:'2x',unitPriceText:'340k/cây'})])).amountVnd,680000);
 for(const product of ['Son Dior 999 fullbox','Kem EM 30ml','Serum 100 ml','Kem 50 g'])assert.equal(parse(draft('Lan lấy '+product+' 340k',[item(product,{lineTotalText:'340k'})])).amountVnd,340000,product);
});

test('unit-price token cannot be borrowed by an unpriced product or swapped across products',()=>{
 const source='Lan lấy 2 cây Dior giá 340k/cây, 3 chai kem chưa có giá';
 blocked(draft(source,[item('Dior',{quantityText:'2 cây',unitPriceText:'340k/cây'}),item('kem',{quantityText:'3 chai',unitPriceText:'340k/cây'})]));
 const swap='Lan lấy 2 cây Son giá 340k/cây, 3 chai kem giá 50k/chai';
 blocked(draft(swap,[item('Son',{quantityText:'2 cây',unitPriceText:'50k/chai'}),item('kem',{quantityText:'3 chai',unitPriceText:'340k/cây'})]));
 const missing='Lan lấy Dior 029 và 009 mỗi cây 340k';
 blocked(draft(missing,[item(['Dior','029'],{unitPriceText:'mỗi cây 340k'})]));
});

test('every source money token must be accounted for, including a dropped product',()=>{
 blocked(draft('Lan lấy Son 340k, thêm kem 225k',[item('Son',{lineTotalText:'340k'})]));
 blocked(draft('Lan lấy Son 340k, cọc 200k',[item('Son',{lineTotalText:'340k'})]));
 blocked(draft('Lan lấy Son 340k, thêm kem chưa có giá',[item('Son',{lineTotalText:'340k'})]));
 blocked(draft('Lan lấy Son 340k giảm 10%',[item('Son',{lineTotalText:'340k'})]));
});

test('deposit, balance, fee and discount tokens cannot masquerade as product totals',()=>{
 for(const text of ['cọc 200k','còn 200k','ship 200k','giảm 200k'])blocked(draft('Lan lấy Son, '+text,[item('Son',{lineTotalText:text})]));
 for(const text of ['cọc 200k','còn 200k','ship 200k','giảm 200k'])blocked(draft('Lan lấy Son, '+text,[item('Son',{lineTotalText:'200k'})]));
});

test('stripping a negation from an evidence excerpt cannot mark unpaid money as received',()=>{
 for(const text of ['chưa cọc 200k','không cọc 200k','dự kiến cọc 200k','sẽ cọc 200k'])blocked(draft('Lan lấy Son 340k, '+text,[item('Son',{lineTotalText:'340k'})],{depositText:'cọc 200k'}));
 blocked(draft('Lan lấy Son 340k, không giảm 20k',[item('Son',{lineTotalText:'340k'})],{discountText:'giảm 20k'}));
 blocked(draft('Lan lấy Son 340k, ship miễn phí 30k',[item('Son',{lineTotalText:'340k'})],{shippingText:'ship miễn phí 30k'}));
});

test('shipping and discounts are applied exactly once and included adjustments stay unresolved',()=>{
 const source='Lan lấy Son 340k, ship 30k, giảm 20k, tổng 350k, cọc 100k, còn 250k';
 const result=parse(draft(source,[item('Son',{lineTotalText:'340k'})],{shippingText:'ship 30k',discountText:'giảm 20k',totalText:'tổng 350k',depositText:'cọc 100k',balanceText:'còn 250k'}));
 assert.equal(result.amountVnd,350000);assert.match(result.note,/Còn phải thu: 250\.000đ/);
 blocked(draft('Lan lấy Son 340k bao gồm ship 30k',[item('Son',{lineTotalText:'340k'})],{shippingText:'ship 30k'}));
 blocked(draft('Lan lấy Son 340k đã giảm 20k',[item('Son',{lineTotalText:'340k'})],{discountText:'giảm 20k'}));
});

test('contradictory total, line amount, deposit or balance is never repaired by guessing',()=>{
 const base='Lan lấy 2 cây Son giá 340k/cây';
 blocked(draft(base+', tổng 600k',[item('Son',{quantityText:'2 cây',unitPriceText:'340k/cây'})],{totalText:'tổng 600k'}));
 blocked(draft(base+', thành tiền 600k',[item('Son',{quantityText:'2 cây',unitPriceText:'340k/cây',lineTotalText:'thành tiền 600k'})]));
 blocked(draft('Lan lấy Son 340k, cọc 400k',[item('Son',{lineTotalText:'340k'})],{depositText:'cọc 400k'}));
 blocked(draft('Lan lấy Son 340k, cọc 100k, còn 200k',[item('Son',{lineTotalText:'340k'})],{depositText:'cọc 100k',balanceText:'còn 200k'}));
});

test('explicit order total or explicit deposit plus balance works without invented item prices',()=>{
 const source='Lan lấy Son Dior và túi, tổng 730k, đã cọc 200k, còn 530k COD';
 const result=parse(draft(source,[item('Son Dior'),item('túi')],{totalText:'tổng 730k',depositText:'đã cọc 200k',balanceText:'còn 530k',pay:'COD'}));
 assert.equal(result.amountVnd,730000);assert.match(result.note,/Còn phải thu: 530\.000đ/);
 const implicit='Lan lấy Son Dior và túi, đã cọc 200k, còn 530k COD';
 assert.equal(parse(draft(implicit,[item('Son Dior'),item('túi')],{depositText:'đã cọc 200k',balanceText:'còn 530k',pay:'COD'})).amountVnd,730000);
});

test('deposit CK followed by remaining COD does not classify the whole order as CK',()=>{
 const source='Lan lấy Son 340k, đã cọc 200k CK, còn 140k COD';
 const result=parse(draft(source,[item('Son',{lineTotalText:'340k'})],{depositText:'đã cọc 200k',balanceText:'còn 140k',pay:'CK'}));
 assert.equal(result.pay,'COD');assert.equal(result.amountVnd,340000);
});

test('same-name orders remain separate; missing coverage is preserved verbatim',()=>{
 const first=draft('Lan lấy Son 340k',[item('Son',{lineTotalText:'340k'})]),second=draft('Lan lấy kem 225k',[item('kem',{lineTotalText:'225k'})]);
 const source=first.sourceText+'\n'+second.sourceText;
 const full=validateImportOutput(output([first,second]),[{id:'a',sourceText:source}]).segments[0];assert.equal(full.drafts.length,2);assert.equal(full.remainingText,'');
 const partial=validateImportOutput(output([first]),[{id:'a',sourceText:source}]).segments[0];assert.equal(partial.remainingText,'\n'+second.sourceText);
 assert.throws(()=>validateImportOutput(output([second,first]),[{id:'a',sourceText:source}]));
 assert.throws(()=>validateImportOutput(output([first,first]),[{id:'a',sourceText:source}]));
});

test('invented data, unknown fields, duplicate product anchors and unbounded extraction fail closed',()=>{
 const base=draft('Lan lấy Son 340k',[item('Son',{lineTotalText:'340k'})]);
 for(const change of [{name:'Minh'},{note:'Đã thanh toán đủ'},{amountVnd:999999},{pay:'đã trả'},{items:[item('Son khác')]},{items:[item('Son'),item('Son')]},{items:[{...item('Son'),quantity:2}]}])assert.throws(()=>parse({...base,...change}));
 assert.throws(()=>parse({...base,items:Array.from({length:51},()=>item('Son'))}));
 assert.throws(()=>validateImportOutput({...output([base]),schemaVersion:3},[{id:'a',sourceText:base.sourceText}]));
 blocked(draft('Lan lấy Son 340k (ghi chú chưa đóng',[item('Son',{lineTotalText:'340k'})]));
});

test('a complete source span cannot stand in for omitted products or an unpriced accessory',()=>{
 const product='Son Dior 009 unbox';
 const base='Yen Trang IG\n- '+product;
 const options={name:'Yen Trang IG'};
 const priced=base+' + túi 380k';
 const full=parse(draft(priced,[item(product+' + túi',{lineTotalText:'380k'})],options));
 assert.equal(full.amountVnd,380000);
 assert.equal(full.item,product+' + túi');
 const omitted=blocked(draft(priced,[item(product,{lineTotalText:'380k'})],options));
 assert.ok(omitted.issues.some(i=>i.code==='unparsed_text'));
 const unpriced=base+' 340k + túi';
 const partial=blocked(draft(unpriced,[item([product,'túi'],{lineTotalText:'340k'})],options));
 assert.ok(partial.issues.some(i=>i.code==='ambiguous_price_scope'));
 const stated=parse(draft(unpriced+'\nTổng 380k',[item(product,{lineTotalText:'340k'}),item('túi')],{...options,totalText:'Tổng 380k'}));
 assert.equal(stated.amountVnd,380000);
 const second=blocked(draft('Lan\n- Son Dior 009 340k\n- Túi hãng',[item('Son Dior 009',{lineTotalText:'340k'})]));
 assert.ok(second.issues.some(i=>i.code==='unparsed_text'));
 const pair='Lan\n- Son Dior 029 unbox + túi hãng 380k\n- Son Dior 009 fullbox 550k\n(SHIP COD - ĐÃ ĐẶT HÀNG)';
 const first=item('Son Dior 029 unbox + túi hãng',{lineTotalText:'380k'});
 assert.equal(parse(draft(pair,[first,item('Son Dior 009 fullbox',{lineTotalText:'550k'})])).amountVnd,930000);
 assert.ok(blocked(draft(pair,[first])).issues.some(i=>i.code==='unaccounted_money'));
});
