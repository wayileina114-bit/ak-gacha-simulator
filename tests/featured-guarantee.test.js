'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const html = readFileSync(path.join(root, '抽卡模拟器.html'), 'utf8');
const entry = html.indexOf('var DATA = ');
assert.ok(entry >= 0, 'the built HTML contains the game script');
const src = html.slice(html.lastIndexOf('<script', entry), html.lastIndexOf('</script>')).replace(/^<script[^>]*>/, '');
const bannerId = 'event-2026-12-02-jingqi-huanxiangye';
function bootstrap(saved) {
  const storage = new Map();
  if (saved) storage.set('akgacha_v2', saved);
  const math = Object.create(Math);
  const ctx = vm.createContext({
    document: { addEventListener() {}, getElementById() { return null; } },
    window: { addEventListener() {} },
    localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) },
    Math: math,
    console,
  });
  vm.runInContext(src.replace(/\binit\(\);\s*$/, ""), ctx);
  return { ctx, math, b: ctx.bannerById(bannerId), storage };
}

test('the bundled banner matches the official featured roster and timetable', () => {
  const { ctx, b } = bootstrap();
  assert.equal(b.full, '惊奇幻想夜');
  assert.equal(ctx.bannerStartMs(b), Date.parse('2026-12-02T04:00:00Z'));
  assert.equal(ctx.bannerEndMs(b), Date.parse('2026-12-15T19:59:59Z'));
  assert.equal(ctx.bannerActiveOn(b, '2026-12-02', ctx.bannerStartMs(b) - 1), false);
  assert.equal(ctx.bannerActiveOn(b, '2026-12-02', ctx.bannerStartMs(b)), true);
  assert.deepEqual(Array.from(b.six), ['莫菲丝']);
  assert.deepEqual(Array.from(b.five), ['罗兰', '杏仁']);
  assert.equal(ctx.upShare(b, b.six), 50);
  assert.equal(b.featuredGuarantee, 150);
  assert.ok(ctx.isGiftOp('初旬'));
  assert.ok(!ctx.getPool(b).p5.includes('初旬'));
  assert.equal(ctx.pityKey(b), ctx.pityKey(ctx.bannerById('b0')));
  assert.equal(ctx.bannerById('b0').full, '干员轮换卡池192');
});

test('149 misses do not force; miss 150 arms only the next six-star and survives save/reload', () => {
  const { ctx, b, storage } = bootstrap();
  ctx.pick6 = () => '歪掉的六星';
  ctx.rollRar = () => 6;
  ctx.state.featuredPity[b.id] = { misses: 149, used: false };
  assert.equal(ctx.pullOne(b).op, '歪掉的六星');
  assert.equal(ctx.state.featuredPity[b.id].misses, 150);
  ctx.rollRar = () => 4;
  assert.equal(ctx.pullOne(b).rar, 4);
  ctx.save();
  const reloaded = bootstrap(storage.get('akgacha_v2'));
  reloaded.ctx.pick6 = () => '歪掉的六星';
  reloaded.ctx.rollRar = () => 6;
  assert.equal(reloaded.ctx.pullOne(reloaded.b).op, '莫菲丝');
  assert.equal(reloaded.ctx.state.featuredPity[b.id].used, true);
  for (let i = 0; i < 151; i++) assert.equal(reloaded.ctx.pullOne(reloaded.b).op, '歪掉的六星');
  assert.equal(reloaded.ctx.state.opCnt['莫菲丝'], 1);
});

test('natural featured success resets the streak without spending the one-shot guarantee', () => {
  const { ctx, b } = bootstrap(JSON.stringify({jade:60000, history:[], collection:[], pity:{}}));
  const store = ctx.state.featuredPity;
  assert.ok(store, 'legacy save loads with new state');
  store[b.id] = { misses: 149, used: false };
  ctx.pick6 = () => '莫菲丝';
  ctx.rollRar = () => 6;
  assert.equal(ctx.pullOne(b).op, '莫菲丝');
  assert.equal(store[b.id].misses, 0);
  assert.equal(store[b.id].used, false);
  ctx.pick6 = () => '歪掉的六星';
  for (let i = 0; i < 150; i++) assert.equal(ctx.pullOne(b).op, '歪掉的六星');
  assert.equal(ctx.pullOne(b).op, '莫菲丝');
});

test('ordinary pity carries but featured progress never carries to other banners', () => {
  const { ctx, b } = bootstrap();
  const ordinary = ctx.bannerById('b0');
  ctx.state.featuredPity[b.id] = { misses: 149, used: false };
  ctx.rollRar = () => 4;
  ctx.pullOne(ordinary);
  assert.equal(ctx.state.pity.std.fails, 1);
  assert.equal(ctx.state.featuredPity[b.id].misses, 149);
  ctx.pick6 = () => '歪掉的六星';
  ctx.rollRar = () => 6;
  assert.equal(ctx.pullOne(ordinary).op, '歪掉的六星');
  assert.equal(ctx.state.pity.std.fails, 0);
  assert.equal(ctx.state.featuredPity[b.id].misses, 149);
  assert.ok(!Object.hasOwn(ctx.state.featuredPity, ordinary.id));
});

test('standalone simulation uses the same rule and does not write live state', () => {
  const { ctx, b } = bootstrap();
  const outs = [];
  const rule = ctx.applyFeaturedGuarantee;
  ctx.applyFeaturedGuarantee = (pool, store, rar, op) => {
    const result = rule(pool, store, rar, op);
    outs.push([rar, result]);
    return result;
  };
  let i = 0;
  ctx.rollRar = () => (++i % 10 === 1 ? 6 : 4);
  ctx.simPick6 = () => '歪掉的六星';
  const before = JSON.stringify(ctx.state);
  const report = ctx.simRunOnce(b, 301, 0);
  assert.deepEqual(outs[149], [4, undefined]);
  assert.deepEqual(outs[150], [6, '莫菲丝']);
  assert.deepEqual(outs[300], [6, '歪掉的六星']);
  assert.equal(report.up6, 1);
  assert.equal(JSON.stringify(ctx.state), before);
});

test('six-star cap and exact forecasts agree with the unchanged draw rule', () => {
  const { ctx } = bootstrap();
  const approx = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, a + ' != ' + b);
  for (let f = 0; f < 100; f++) {
    approx(ctx.sixStarRate(f), Math.min(1, 0.02 + Math.max(0, f - 49) * 0.02));
  }
  assert.equal(ctx.sixGuaranteedLeft(98), 1);
  assert.equal(ctx.sixGuaranteedLeft(0), 99);
  approx(ctx.sixStarRate(49), 0.02);
  approx(ctx.sixStarRate(50), 0.04);
  approx(ctx.sixStarRate(97), 0.98);
  assert.equal(ctx.sixStarRate(98), 1);
  const fresh = ctx.calcPity(0, 2);
  approx(fresh.prob, 3.96);
  approx(fresh.exp, 0.04);
  const soft = ctx.calcPity(49, 2);
  approx(soft.prob, 5.92);
  approx(soft.exp, 0.0596);
  const forced = ctx.calcPity(98, 10);
  assert.equal(forced.prob, 100);
  approx(forced.exp, 1.18);
  assert.equal(ctx.calcPity(0, 99).prob, 100);
  assert.ok(ctx.calcPity(0, 100).exp < 4);
});

test('older saves without a history field preserve unrelated state', () => {
  const { ctx } = bootstrap(JSON.stringify({jade:123456, theme:'gold', collection:['杏仁'], pity:{std:{fails:51,batch:[]}}}));
  assert.equal(ctx.state.jade, 123456);
  assert.equal(ctx.state.theme, 'gold');
  assert.deepEqual(Array.from(ctx.state.history), []);
  assert.deepEqual(Array.from(ctx.state.collection), ['杏仁']);
  assert.equal(ctx.state.pity.std.fails, 51);
  assert.equal(Object.keys(ctx.state.opCnt).length, 0);
});

test('batch rerun keeps the start pity, run count and number of pulls', () => {
  const { ctx, b } = bootstrap();
  const output = {}, again = {};
  const calls = [];
  ctx.document.getElementById = id => ({simOut:output, simMultiAgain:again})[id] ?? null;
  ctx.simRunOnce = (_b, n, fails) => {
    calls.push([n, fails]);
    return {c6:0,c5:0,gaps:[],trig:0,up6:0,up5:0,pos6:[]};
  };
  ctx.runSimMulti(b, 100, 5, 77);
  assert.match(output.innerHTML, /5 × 100/);
  again.onclick();
  assert.deepEqual(calls, Array.from({length:10}, () => [100, 77]));
});

test('standard dual-featured rate is 50% total in ordinary and batch draws', () => {
  const { ctx, math, b: event } = bootstrap();
  const standard = ctx.bannerById('b0');
  assert.equal(standard.full, '干员轮换卡池192');
  assert.deepEqual(Array.from(standard.six), ['提丰', '引星棘刺']);
  assert.equal(standard.rate6, 25);
  assert.ok(ctx.bannerInfoHtml(standard).includes('各占6★出率的 <b>25%</b>'));
  assert.equal(ctx.upShare(standard, standard.six), 50);
  assert.equal(ctx.upShare(event, event.six), 50);
  const limited = ctx.DATA.banners.find(b => b.type === 'limited' && !b.collab && b.six.length === 2);
  assert.ok(limited);
  assert.equal(ctx.upShare(limited, limited.six), 70);
  for (const [roll, standardIsUp, limitedIsUp] of [[0.49, true, true], [0.50, false, true], [0.60, false, true], [0.71, false, false]]) {
    for (const [banner, expected] of [[standard, standardIsUp], [limited, limitedIsUp]]) {
      math.random = () => roll;
      assert.equal(banner.six.includes(ctx.pick6(banner)), expected);
      assert.equal(banner.six.includes(ctx.simPick6(banner, { sel: {} })), expected);
    }
  }
});

test('numbered Kernel rotations use a combined 50% natural featured rate', () => {
  const { ctx, math } = bootstrap();
  const kernel = ctx.bannerById('b4');
  assert.equal(kernel.full, '中坚干员轮换卡池72');
  assert.deepEqual(Array.from(kernel.six), ['远牙', '森蚺']);
  assert.ok(ctx.bannerInfoHtml(kernel).includes('各占6★出率的 <b>25%</b>'));
  for (const banner of ctx.DATA.banners.filter(b => b.type === 'zhongjian' && b.full.startsWith('中坚干员轮换卡池') && b.six.length === 2)) {
    assert.equal(ctx.upShare(banner, banner.six), 50, banner.full);
  }
  for (const [roll, expected] of [[0.49, true], [0.50, false], [0.60, false]]) {
    math.random = () => roll;
    assert.equal(kernel.six.includes(ctx.pick6(kernel)), expected);
    assert.equal(kernel.six.includes(ctx.simPick6(kernel, { sel: {} })), expected);
  }
  const selection = ctx.DATA.banners.find(b => b.type === 'zjselect');
  assert.ok(selection);
  assert.equal(ctx.upShare(selection, kernel.six), 70);
  const celebration = ctx.DATA.banners.find(b => b.full.includes('跨年欢庆·中坚') && b.six.length === 2);
  if (celebration) assert.equal(ctx.upShare(celebration, celebration.six), 70);
});

test('ordinary rotations arm after 150 and 300, carry across low rarity and save, then stop', () => {
  for (const id of ['b0','b4']) {
    let {ctx, math, storage} = bootstrap();
    const b = ctx.bannerById(id);
    assert.equal(b.rotationSelection, true);
    ctx.state.cnt[id] = 149;
    ctx.rollRar = () => 6;
    ctx.pick6 = () => 'off banner';
    assert.equal(ctx.pullOne(b).op, 'off banner');
    assert.match(ctx.featuredProgressText(b, ctx.state.featuredPity, 150), /下一个 6★/);
    ctx.rollRar = () => 4;
    assert.equal(ctx.pullOne(b).rar, 4);
    math.random = () => 0;
    ctx.rollRar = () => 6;
    assert.equal(ctx.pullOne(b).op, b.six[0]);
    ctx.save();
    const loaded = bootstrap(storage.get('akgacha_v2'));
    ctx = loaded.ctx;
    ctx.rollRar = () => 6;
    ctx.pick6 = () => 'off banner';
    ctx.state.cnt[id] = 299;
    assert.equal(ctx.pullOne(b).op, 'off banner');
    assert.equal(ctx.pullOne(b).op, b.six[1]);
    assert.equal(ctx.pullOne(b).op, 'off banner');
    assert.match(ctx.featuredProgressText(b, ctx.state.featuredPity, 302), /两次选调均已完成/);
  }
});

test('ordinary rotation selection respects prior count without changing old results', () => {
  const {ctx} = bootstrap(JSON.stringify({jade:20000,cnt:{b0:315},history:[{op:'old'}],collection:['old']}));
  const b = ctx.bannerById('b0');
  const other = ctx.DATA.banners.find(x => x.type === 'standard' && x.id !== b.id && x.rotationSelection);
  assert.ok(other);
  ctx.pick6 = () => b.six[1];
  ctx.rollRar = () => 6;
  assert.equal(ctx.pullOne(b).op, b.six[1]);
  assert.equal(ctx.pullOne(b).op, b.six[0]);
  assert.equal(ctx.pullOne(other).op, b.six[1]);
  assert.deepEqual(Array.from(ctx.state.history.map(x => x.op)), ['old']);
  assert.deepEqual(Array.from(ctx.state.collection), ['old']);
  assert.equal(ctx.state.jade, 20000);
});

test('both milestones work in independent batch simulation without changing saved state', () => {
  const {ctx, math} = bootstrap();
  const b = ctx.bannerById('b0');
  const calls = [];
  const apply = ctx.applyFeaturedGuarantee;
  ctx.applyFeaturedGuarantee = (...args) => {
    const result = apply(...args);
    if (args[2] === 6) calls.push([args[4],result]);
    return result;
  };
  let i = 0;
  ctx.rollRar = () => (++i % 10 === 1 ? 6 : 4);
  ctx.simPick6 = () => i === 1 ? b.six[0] : 'off banner';
  math.random = () => 0.1;
  const before = JSON.stringify(ctx.state);
  const report = ctx.simRunOnce(b, 311, 0);
  assert.equal(report.up6, 3);
  assert.ok(calls.some(x => x[0] === 150 && x[1] === b.six[0]));
  assert.ok(calls.some(x => x[0] === 300 && x[1] === b.six[1]));
  assert.equal(JSON.stringify(ctx.state), before);
});

test('the numbered Standard rotation uses its image identity, not the footnote link', () => {
  const {extractRows, parseRow} = require('../fix_parser3');
  const pages = require('../data/std_2025.json').query.pages;
  const raw = Object.values(pages)[0].revisions[0].slots.main['*'];
  const row = extractRows(raw).find(r => /^\|155$/m.test(r));
  assert.ok(row.includes('[[寻访规则#分支|【选调】]]'));
  const parsed = parseRow(row, true);
  assert.equal(parsed.name, '干员轮换卡池155');
  assert.equal(parsed.start, '2025-03-27 04:00');
  assert.equal(parsed.end, '2025-04-10 03:59');
  assert.deepEqual(parsed.six.map(x => x.name), ['伊内丝','澄闪']);
  assert.deepEqual(parsed.five.map(x => x.name), ['掠风','历阵锐枪芬','铎铃']);
});

test('the selectable catalog retains all 444 other v12.51 IDs', () => {
  const {createHash} = require('node:crypto');
  const {ctx} = bootstrap();
  const pairs = ctx.DATA.banners.map(b => [b.id,b.type,b.full,b.start,b.end]);
  assert.equal(pairs.length, 444);
  assert.equal(new Set(pairs.map(row => row[0])).size, 444);
  // Fingerprint of v12.51 IDs and their original identities, excluding only b109.
  assert.equal(createHash('sha256').update(JSON.stringify(pairs)).digest('hex'),
    'ee848ad956a55e962e1e8f8cde8fd90caba12532a47a6752e0dd703dc7b4ff46');
  const canonical = ctx.bannerById('b110');
  assert.equal(ctx.DATA.banners.filter(b => b.full === '干员轮换卡池155').length, 1);
  assert.equal(ctx.bannerById('b109'), canonical);
  assert.equal(ctx.bannerByFull('【选调】'), canonical);
  assert.equal(canonical.rotationSelection, true);
});

test('legacy and canonical histories remain readable but only canonical pulls count toward selection', () => {
  const history = [
    {bid:'b109',bn:'【选调】',rar:6,op:'澄闪',type:'standard',t:1},
    {bid:'b110',bn:'干员轮换卡池155',rar:5,op:'掠风',type:'standard',t:2},
    {bid:'b0',bn:'干员轮换卡池192',rar:5,op:'掠风',type:'standard',t:3},
  ];
  const {ctx, storage} = bootstrap(JSON.stringify({
    cur:'b109', jade:330, cnt:{b109:155,b110:149}, fav:{b109:true},
    collection:['澄闪','掠风'], history,
  }));
  assert.equal(ctx.state.cur, 'b110');
  assert.equal(ctx.state.fav.b110, true);
  assert.ok(!Object.hasOwn(ctx.state.fav, 'b109'));
  ctx.histBid = 'b110';
  assert.deepEqual(Array.from(ctx.histFilteredList(), r => r.bid).sort(), ['b109','b110']);
  ctx.pick6 = () => '歪掉的六星';
  ctx.rollRar = () => 6;
  assert.equal(ctx.pullOne(ctx.bannerById('b109')).op, '歪掉的六星');
  assert.ok(ctx.bannerById('b110').six.includes(ctx.pullOne(ctx.bannerById('b110')).op));
  assert.equal(ctx.state.cnt.b110, 151);
  assert.equal(ctx.state.cnt.b109, 155);
  delete ctx.state.fav.b110;
  ctx.save();
  const reloaded = bootstrap(storage.get('akgacha_v2')).ctx.state;
  assert.deepEqual(JSON.parse(JSON.stringify(reloaded.history)), history);
  assert.deepEqual(Array.from(reloaded.collection), ['澄闪','掠风']);
  assert.ok(!Object.hasOwn(reloaded.fav, 'b110'));
});

test('承诺 preserves the 70% primary share and both six-star paths use exact 5:1 off-banner weights', () => {
  const {ctx, math} = bootstrap();
  const b = ctx.bannerById('b25');
  const returning = ['新约能天使', '荒芜拉普兰德', '维什戴尔'];
  const others = Array.from(ctx.poolOthers(b, 6));
  assert.equal(b.name, '承诺');
  assert.equal(ctx.upShare(b, b.six), 70);
  assert.equal(new Set(others).size, others.length);
  for (const name of returning) assert.ok(others.includes(name), name);
  for (const pick of [() => ctx.pick6(b), () => ctx.simPick6(b, {})]) {
    let seq = [0.699999, 0.99];
    math.random = () => seq.shift();
    assert.equal(pick(), '可露希尔');
    const slots = others.length + 12;
    const counts = new Map();
    for (let i = 0; i < slots; i++) {
      seq = [0.70, (i + 0.5) / slots];
      math.random = () => seq.shift();
      const name = pick();
      counts.set(name, (counts.get(name) || 0) + 1);
    }
    for (const name of others) assert.equal(counts.get(name), returning.includes(name) ? 5 : 1, name);
    assert.equal(counts.size, others.length);
  }
});

test('承诺 exchange is banner-specific and independent of the 300-pull free gift', () => {
  const {ctx, storage} = bootstrap();
  const b = ctx.bannerById('b25');
  ctx.state.cur = b.id;
  ctx.state.spark[b.id] = 300;
  ctx.state.cnt[b.id] = 300;
  ctx.state.pity[ctx.pityKey(b)] = { fails: 29, batch: [] };
  const originalState = JSON.stringify(ctx.state);
  assert.deepEqual(Array.from(ctx.sparkTargets(b, 300)), ['凯尔希·思衡托','可露希尔','新约能天使','荒芜拉普兰德','维什戴尔','塑心','缪尔赛思','缄默德克萨斯']);
  assert.deepEqual(Array.from(ctx.sparkTargets(b, 200)), ['归溟幽灵鲨','耀骑士临光','浊心斯卡蒂','迷迭香','W']);
  assert.deepEqual(Array.from(ctx.sparkTargets(b, 75)), ['裂响']);
  assert.deepEqual(Array.from(ctx.sparkTargets(b, 100)), []);
  assert.equal(JSON.stringify(ctx.state), originalState);
  for (const name of ['toast','closeModal','renderBannerInfo','renderStats','renderCollection']) ctx[name] = () => {};
  let lastOffer;
  ctx.sparkPickModal = (_b, list, _title, pick) => { lastOffer = Array.from(list); pick(list[0], false); };
  ctx.sparkExchange(75);
  assert.deepEqual(lastOffer, ['裂响']);
  assert.equal(ctx.state.spark[b.id], 225);
  ctx.sparkClaim();
  assert.deepEqual(lastOffer, ['凯尔希·思衡托']);
  ctx.sparkClaim();
  assert.equal(ctx.state.opCnt['凯尔希·思衡托'], 1);
  assert.equal(ctx.state.spark[b.id], 225);
  assert.equal(ctx.state.pity[ctx.pityKey(b)].fails, 29);
  assert.equal(ctx.state.cnt[b.id], 300);
  assert.deepEqual(Array.from(ctx.state.history), []);
  const saved = bootstrap(storage.get('akgacha_v2')).ctx.state;
  assert.equal(saved.spark[b.id], 225);
  assert.equal(saved.claimed[b.id], true);
});

test('承诺 renders and wires each contract button at the correct threshold', () => {
  const {ctx} = bootstrap();
  const b = ctx.bannerById('b25');
  ctx.state.cur = b.id;
  ctx.state.spark[b.id] = 199;
  const rendered = ctx.bannerInfoHtml(b);
  assert.match(rendered, /id="spark75"\s*>75契约兑换5★/);
  assert.match(rendered, /id="spark200" disabled>200契约兑换6★/);
  assert.match(rendered, /id="spark300" disabled>300契约兑换6★/);
  assert.match(rendered, /新约能天使 ×5、荒芜拉普兰德 ×5、维什戴尔 ×5/);
  ctx.state.spark[b.id] = 74;
  assert.match(ctx.bannerInfoHtml(b), /id="spark75" disabled/);
  assert.doesNotMatch(ctx.bannerInfoHtml(ctx.bannerById('b0')), /id="spark75"/);
  const elements = {bannerInfo: {querySelectorAll: () => []}, spark75: {}, spark200: {}, spark300: {}};
  ctx.document.getElementById = id => elements[id] || null;
  ctx.updateRateNote = () => {};
  const calls = [];
  ctx.sparkExchange = x => calls.push(x);
  ctx.renderBannerInfo();
  for (const id of ['spark75','spark200','spark300']) elements[id].onclick();
  assert.deepEqual(calls, [75, 200, 300]);
});

test('one first-ten floor per banner, independent of shared six-star pity', () => {
  const {ctx, math, b} = bootstrap();
  const old = ctx.bannerById('b0');
  assert.equal(ctx.pityKey(b), ctx.pityKey(old));
  math.random = () => 0.05;
  assert.equal(ctx.pullOne(old).rar, 5);
  math.random = () => 0.95;
  const out = Array.from({length:20}, () => ctx.pullOne(b).rar);
  assert.deepEqual(out, [3,3,3,3,3,3,3,3,3,5,3,3,3,3,3,3,3,3,3,3]);
  assert.equal(ctx.state.pity.std.fails, 21);
});

test('a natural first-ten 5★ or 6★ satisfies the floor across save/reload', () => {
  for (const [rng, rar] of [[0.05,5],[0.001,6]]) {
    const {ctx, math, b, storage} = bootstrap();
    math.random = () => rng;
    assert.equal(ctx.pullOne(b).rar, rar);
    ctx.save();
    const reloaded = bootstrap(storage.get('akgacha_v2'));
    reloaded.math.random = () => 0.95;
    assert.deepEqual(Array.from({length:19}, () => reloaded.ctx.pullOne(reloaded.b).rar), Array(19).fill(3));
  }
});

test('old saves preserve known first-ten progress without importing a shared batch', () => {
  for (const [history, prior, expected] of [
    [[{bid:'b0',rar:5}, ...Array.from({length:9},()=>({bid:bannerId,rar:3}))],9,5],
    [[{bid:bannerId,rar:6}, ...Array.from({length:8},()=>({bid:bannerId,rar:3}))],9,3],
    [[{bid:bannerId,rar:3}],9,3],
    [[],19,3],
  ]) {
    const {ctx, math, b} = bootstrap(JSON.stringify({jade:60000,cnt:{[bannerId]:prior},history,pity:{std:{fails:12,batch:[3,3,3,3,3,3,3,3,3]}}}));
    math.random=()=>0.95;
    const oldHistory=JSON.stringify(ctx.state.history);
    assert.equal(ctx.pullOne(b).rar,expected);
    assert.equal(JSON.stringify(ctx.state.history),oldHistory);
    assert.equal(ctx.state.pity.std.fails,13);
  }
});

test('each isolated simulation starts with one first-ten floor and leaves live saves unchanged', () => {
  const {ctx, math, b}=bootstrap();
  math.random=()=>0.95;
  ctx.pullOne(b);
  const saved=JSON.stringify(ctx.state);
  assert.equal(ctx.simRunOnce(b,9,0).c5,0);
  assert.equal(ctx.simRunOnce(b,10,0).c5,1);
  assert.equal(ctx.simRunOnce(b,20,0).c5,1);
  assert.equal(ctx.simRunOnce(b,20,ctx.SIX_MAX_MISSES).c5,0);
  assert.equal(JSON.stringify(ctx.state),saved);
});
