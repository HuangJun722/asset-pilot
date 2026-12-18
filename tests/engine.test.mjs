import test from 'node:test';
import assert from 'node:assert/strict';

import {
  calculateXIRR,
  computePrivateFundSeries,
  computeDerivedState,
  allocateNewMoney
} from '../js/math.js';
import {
  parseTencentResponse,
  parseEastmoneyResponse,
  fetchBatchQuotes,
  lookupSecurityByCode
} from '../js/quotes.js';
import { encryptVault, decryptVault, mergeVaults } from '../js/crypto-sync.js';
import { createDemoVault, createQuickStartVault } from '../js/storage.js';

test('1. XIRR matches Excel reference within 0.01%', () => {
  const simple = calculateXIRR([
    { date: '2025-01-01', amount: -10000 },
    { date: '2026-01-01', amount: 11000 }
  ]);
  assert.ok(Math.abs(simple - 0.1) < 1e-6, `Expected 0.10, got ${simple}`);

  // Multi-cashflow NPV check
  const cfs = [
    { date: '2025-01-01', amount: -10000 },
    { date: '2025-07-02', amount: -5000 },
    { date: '2026-01-01', amount: 16500 }
  ];
  const r = calculateXIRR(cfs);
  assert.ok(r !== null && r > 0.11 && r < 0.13, `Unexpected XIRR: ${r}`);
  const t0 = new Date('2025-01-01T00:00:00Z').getTime();
  const npv = cfs.reduce((s, c) => {
    const yrs = (new Date(c.date + 'T00:00:00Z').getTime() - t0) / (365 * 86400000);
    return s + c.amount / Math.pow(1 + r, yrs);
  }, 0);
  assert.ok(Math.abs(npv) < 1e-4, `NPV should be ~0, got ${npv}`);
});

test('2. TWR Private Fund NAV stays invariant when injecting ¥10,000 external cash', () => {
  const vault = {
    meta: { startDate: '2026-01-01', initialPrincipal: 100000 },
    events: [{ id: 'e1', date: '2026-04-01', cashDelta: 10000 }],
    snapshots: [
      { date: '2026-01-01', totalValue: 100000, benchNav: 1.0 },
      // Before deposit portfolio grew +10% to 110,000, then user deposited 10,000 -> end value 120,000
      { date: '2026-04-01', totalValue: 120000, benchNav: 1.05 }
    ]
  };
  const series = computePrivateFundSeries(vault, 120000, '2026-04-01');
  assert.ok(Math.abs(series.unitNav - 1.1) < 1e-6, `Expected unitNav=1.1000, got ${series.unitNav}`);
});

test('3. Bucket 0 emergency funds are strictly isolated from investment weights & returns', () => {
  const v = createDemoVault();
  const st1 = computeDerivedState(v, '2026-12-17');
  v.bucket0.push({ id: 'b0-extra', name: '购房首付', note: '1年内使用', amount: 500000 });
  const st2 = computeDerivedState(v, '2026-12-17');

  assert.equal(st1.totalInvest, st2.totalInvest);
  assert.equal(st1.pct.ballast, st2.pct.ballast);
  assert.equal(st1.profit, st2.profit);
  assert.equal(st2.bucket0Total, st1.bucket0Total + 500000);
});

test('4. Satellite stock dip never auto-buys; upward 8% breach bypasses 30-day cooldown', () => {
  const v = createDemoVault();
  // Active 30-day buy-dip cooldown from 5 days ago
  v.events.push({ id: 'evt-cool', date: '2026-12-12', type: 'rebalance', direction: 'buy_core_dip', cashDelta: 0, changes: {} });
  // 000001 crashes -30%, 600036 surges past 8% cap
  v.assets['000001'].price = 8.2;
  v.assets['600036'].price = 62.5;

  const st = computeDerivedState(v, '2026-12-17');
  assert.equal(st.health, 'danger');
  assert.ok(st.alerts.some((a) => a.kind === 'stock_review' && a.code === '000001'));
  assert.ok(!st.actions.some((a) => a.type === 'buy' && a.code === '000001'), 'Must NEVER auto-buy dipping satellite stock');
  assert.ok(st.actions.some((a) => a.type === 'sell' && a.code === '600036'), 'Upward 8% cap MUST bypass 30-day cooldown');
});

test('5. 30-day buy-dip cooldown blocks repeated core dip buying; 7-day fund redemption fee fires', () => {
  const v = createDemoVault();
  // Core crashes so it is severely underweight
  v.assets['510300'].price = 2.9;
  v.assets['110020'].price = 1.15;
  const stNoCool = computeDerivedState(v, '2026-12-17');
  assert.equal(stNoCool.health, 'danger');
  assert.ok(stNoCool.actions.some((a) => a.direction === 'buy_core_dip'));

  // Add recent buy-dip rebalance 10 days ago -> cooldown MUST downgrade to warn!
  v.events.push({ id: 'evt-cool2', date: '2026-12-07', type: 'rebalance', direction: 'buy_core_dip', cashDelta: 0, changes: {} });
  const stWithCool = computeDerivedState(v, '2026-12-17');
  assert.equal(stWithCool.health, 'warn');
  assert.equal(stWithCool.actions.length, 0);
  assert.equal(stWithCool.coreDipCooldownRemaining, 20);

  // Test 7-day redemption fee warning when 110020 (bought 2026-12-13) is sold on 2026-12-17
  const v2 = createDemoVault();
  v2.assets['510300'].price = 5.42;
  v2.assets['110020'].price = 2.25;
  const stSell = computeDerivedState(v2, '2026-12-17');
  const sell110020 = stSell.actions.find((a) => a.type === 'sell' && a.code === '110020');
  assert.ok(sell110020, 'Should suggest selling overweight 110020');
  assert.equal(sell110020.recentDays, 4, 'Should detect 4-day recent purchase for 1.5% fee warning');
});

test('6. New money allocator rounds ETF to 100-share lots and skips satellite stocks', () => {
  const v = createDemoVault();
  const alloc = allocateNewMoney(v, 10000, '2026-12-17');
  const etfLine = alloc.lines.find((l) => l.code === '510300');
  assert.ok(etfLine && etfLine.shares % 100 === 0, 'ETF must be rounded to 100-share lots');
  assert.ok(!alloc.lines.some((l) => l.bucket === 'satellite'), 'Must not auto-allocate new money to satellite stocks');
});

test('7. Quick-start 30-second vault applies 20% total satellite cap (not 8% single-stock cap)', () => {
  const v = createQuickStartVault({ ballastAmt: 80000, coreAmt: 110000, satelliteAmt: 90000, bucket0Amt: 100000 });
  const st = computeDerivedState(v, v.meta.startDate);
  assert.equal(st.health, 'danger');
  assert.ok(st.alerts.some((a) => a.kind === 'sat_total_cap'));
  assert.ok(!st.alerts.some((a) => a.kind === 'stock_cap'));
});

test('8. Behavior Gap unlocks at 180 days and uses same-unit annualized XIRR - TWR', () => {
  const v = createDemoVault();
  const stShort = computeDerivedState(v, '2026-08-01'); // 107 days
  assert.equal(stShort.behaviorGap, null);

  const stLong = computeDerivedState(v, '2026-12-17'); // 245 days
  assert.ok(stLong.behaviorGap !== null);
  assert.ok(Math.abs(stLong.behaviorGap - (stLong.xirr - stLong.twr.annualizedTwr)) < 1e-9);
});

test('9. AES-256-GCM encryption roundtrip & wrong-password rejection', async () => {
  const v = createDemoVault();
  const env = await encryptVault(v, 'MyStrongPass#2026');
  const raw = JSON.stringify(env);
  assert.ok(!raw.includes('招商银行') && !raw.includes('300000'), 'Ciphertext must not leak plaintext');

  const dec = await decryptVault(env, 'MyStrongPass#2026');
  assert.equal(dec.meta.initialPrincipal, 300000);
  assert.equal(dec.events.length, v.events.length);

  await assert.rejects(() => decryptVault(env, 'WrongPassword'), /主密码错误/);
});

test('10. Multi-device UUID merge keeps offline events from both sides and flags same-ID edits', () => {
  const base = createDemoVault();
  const phone = structuredClone(base);
  const pc = structuredClone(base);

  phone.events.push({ id: 'evt-phone-1', date: '2026-12-16', type: 'dividend', title: '手机离线分红', cashDelta: 0, changes: { cash: 300 } });
  pc.events.push({ id: 'evt-pc-1', date: '2026-12-17', type: 'calibrate', title: '电脑离线校准', cashDelta: 0, changes: { cash: 120 } });

  const res1 = mergeVaults(phone, pc);
  assert.equal(res1.conflicts.length, 0);
  assert.ok(res1.merged.events.some((e) => e.id === 'evt-phone-1'));
  assert.ok(res1.merged.events.some((e) => e.id === 'evt-pc-1'));

  // Same event edited differently on both sides -> must flag conflict
  phone.events[0].desc = '手机修改的描述';
  pc.events[0].desc = '电脑修改的描述';
  const res2 = mergeVaults(phone, pc);
  assert.equal(res2.conflicts.length, 1);
  assert.equal(res2.conflicts[0].id, base.events[0].id);
});

test('11. Quote parsers handle Tencent & Eastmoney payloads cleanly', () => {
  const parsedT = parseTencentResponse(
    'v_sh510300="1~沪深300ETF华泰柏瑞~510300~4.069~4.071~4.070~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~20261217161457~-0.002~-0.05~";\n' +
    'v_jj110020="110020~易方达沪深300ETF联接A~0.0000~0.0000~~1.6570~1.6570~-0.0663~2026-12-17~";'
  );
  assert.equal(parsedT['510300'].price, 4.069);
  assert.equal(parsedT['110020'].price, 1.657);
  assert.equal(parsedT['110020'].dayPct, -0.0663);

  const parsedE = parseEastmoneyResponse({ data: { diff: [{ f12: '600036', f14: '招商银行', f2: 38.6, f3: 0.92 }] } });
  assert.equal(parsedE['600036'].price, 38.6);
});

test('13. Locked personal pension Y-class funds are never suggested for cash-out selling', () => {
  const v = createDemoVault();
  v.assets['110020'].locked = true;
  v.assets['510300'].price = 5.42;
  v.assets['110020'].price = 2.25;
  const st = computeDerivedState(v, '2026-12-17');
  assert.ok(!st.actions.some((a) => a.type === 'sell' && a.code === '110020'), 'Locked pension fund must not be sold');
  assert.ok(st.actions.some((a) => a.type === 'sell' && a.code === '510300'), 'Should sell liquid ETF instead');
});

test('14. Local Demo Sandbox syncing with real remote vault NEVER merges into Frankenstein vault', () => {
  const demo = createDemoVault();
  const realRemote = createQuickStartVault({ ballastAmt: 16000, coreAmt: 59000, satelliteAmt: 24000 });
  delete realRemote.meta.vaultId; // Simulate legacy remote vault before vaultId existed

  const res = mergeVaults(demo, realRemote);
  assert.equal(res.action, 'replaced_demo_with_remote');
  assert.equal(res.merged.meta.isDemo, false);
  assert.equal(res.merged.meta.initialPrincipal, 99000);
  assert.equal(Object.keys(res.merged.assets).length, Object.keys(realRemote.assets).length);
});

test('15. Two different real vaults (e.g. phone quick-start vs PC real vault) pause for explicit choice instead of union-merging', () => {
  const phoneQuick = createQuickStartVault({ ballastAmt: 100000, coreAmt: 120000, satelliteAmt: 40000 });
  const pcReal = createQuickStartVault({ ballastAmt: 16000, coreAmt: 59000, satelliteAmt: 24000 });
  delete pcReal.meta.vaultId; // Even without vaultId, fingerprint catches mismatch!

  const res = mergeVaults(phoneQuick, pcReal);
  assert.equal(res.action, 'different_vault');
  assert.equal(res.merged, null);
  assert.ok(res.differentVault?.local && res.differentVault?.remote);
});

test('12. Live zero-proxy Tencent quote fetch smoke test (skipped on CI runners)', { skip: Boolean(process.env.CI) }, async () => {

  const { quotes } = await fetchBatchQuotes([{ code: '510300', kind: 'etf' }, { code: '600036', kind: 'stock' }], true);
  assert.ok(quotes['510300']?.price > 0, 'Live 510300 quote should load');
  assert.ok(quotes['110020']?.price > 0, 'Live 110020 zero-dividend benchmark should load');
  assert.ok(quotes['003376']?.price > 0, 'Live 003376 bond benchmark should load');

  const found = await lookupSecurityByCode('000333', 'satellite');
  assert.ok(found && found.price > 0 && found.name.includes('美的'), `Expected 美的集团, got ${JSON.stringify(found)}`);
});
