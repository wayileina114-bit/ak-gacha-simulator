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
