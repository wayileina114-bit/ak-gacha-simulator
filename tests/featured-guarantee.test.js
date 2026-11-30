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
