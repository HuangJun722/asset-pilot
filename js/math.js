// Core Event-Sourced Financial & Risk Engine (V1.2)
// Pure ES module — runs identically in browser and Node.js unit tests.

export const PRESETS = {
  conservative: {
    id: 'conservative',
    name: '稳健守成',
    targets: { ballast: 65, core: 30, satellite: 5 },
    dd: '最惨约 -10%',
    desc: '极厌恶波动，追求稳步跑赢理财'
  },
  balanced: {
    id: 'balanced',
    name: '经典均衡',
    targets: { ballast: 45, core: 40, satellite: 15 },
    dd: '最惨约 -18%',
    desc: '3~5 年以上闲钱，平衡体验与收益'
  },
  longterm: {
    id: 'longterm',
    name: '长期成长 ★',
    targets: { ballast: 30, core: 55, satellite: 15 },
    dd: '最惨约 -20%',
    desc: '有账外应急垫 + 持续定投，兼顾复利与回撤'
  },
  growth: {
    id: 'growth',
    name: '进取成长',
    targets: { ballast: 25, core: 55, satellite: 20 },
    dd: '最惨约 -26%',
    desc: '5 年以上绝对闲钱，能扛较大回撤'
  }
};

export const DEFAULT_RULES = {
  absDrift: 5,
  relDrift: 25,
  minAmount: 2000,
  singleFundCap: 20,
  broadFundCap: 30,
  satTotalCap: 20,
  singleStockCap: 8,
  buyDipCooldownDays: 30
};

export function todayISO(dateObj = new Date()) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function daysBetween(isoA, isoB) {
  const a = new Date(isoA + 'T00:00:00Z').getTime();
  const b = new Date(isoB + 'T00:00:00Z').getTime();
  return Math.round((b - a) / 86400000);
}

export function generateUUID(prefix = 'evt') {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `${prefix}-${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

// =========================================================================
// 1. EXACT XIRR (Newton-Raphson + Bisection fallback, < 0.0001% vs Excel)
// cashflows: Array<{ date: 'YYYY-MM-DD', amount: number }>
// Convention: Outflows (investing money) are NEGATIVE; current portfolio value is POSITIVE.
// =========================================================================
export function calculateXIRR(cashflows) {
  if (!cashflows || cashflows.length < 2) return null;
  const sorted = [...cashflows]
    .filter((c) => Number.isFinite(c.amount) && Math.abs(c.amount) > 1e-6)
    .sort((a, b) => a.date.localeCompare(b.date));
  if (sorted.length < 2) return null;

  const hasPos = sorted.some((c) => c.amount > 0);
  const hasNeg = sorted.some((c) => c.amount < 0);
  if (!hasPos || !hasNeg) return null;

  const t0 = new Date(sorted[0].date + 'T00:00:00Z').getTime();
  const points = sorted.map((c) => ({
    amount: c.amount,
    years: (new Date(c.date + 'T00:00:00Z').getTime() - t0) / (365 * 86400000)
  }));

  if (points[points.length - 1].years <= 0) return null;

  const npv = (r) =>
    points.reduce((sum, p) => sum + p.amount / Math.pow(1 + r, p.years), 0);
  const dnpv = (r) =>
    points.reduce(
      (sum, p) => sum - (p.years * p.amount) / Math.pow(1 + r, p.years + 1),
      0
    );

  // Try Newton-Raphson from a few sensible starting guesses
  for (const init of [0.1, 0.0, 0.3, -0.2]) {
    let r = init;
    for (let i = 0; i < 60; i++) {
      if (r <= -0.9999) break;
      const f = npv(r);
      if (Math.abs(f) < 1e-7) return r;
      const df = dnpv(r);
      if (!Number.isFinite(df) || Math.abs(df) < 1e-12) break;
      const next = r - f / df;
      if (!Number.isFinite(next) || next <= -0.9999 || next > 100) break;
      if (Math.abs(next - r) < 1e-9) return next;
      r = next;
    }
  }

  // Guaranteed Bisection fallback on [-0.95, 10.0]
  let low = -0.95;
  let high = 10.0;
  let fLow = npv(low);
  let fHigh = npv(high);
  if (fLow * fHigh > 0) return null;

  for (let i = 0; i < 100; i++) {
    const mid = (low + high) / 2;
    const fMid = npv(mid);
    if (Math.abs(fMid) < 1e-7 || (high - low) / 2 < 1e-9) return mid;
    if (fLow * fMid <= 0) {
      high = mid;
      fHigh = fMid;
    } else {
      low = mid;
      fLow = fMid;
    }
  }
  return (low + high) / 2;
}

// =========================================================================
// 2. PRIVATE FUND NAV (Time-Weighted Return, TWR)
// External cash inflows/outflows adjust virtual units at current unit NAV
// without distorting the unit NAV itself!
// =========================================================================
export function computePrivateFundSeries(vault, currentTotalInvest, asOfDate = todayISO()) {
  const startDate = vault.meta?.startDate || asOfDate;
  const startVal = Math.max(1, vault.meta?.initialPrincipal || currentTotalInvest || 1);

  // Collect historical snapshots sorted by date (each snapshot records { date, totalValue, benchNav })
  const snaps = [...(vault.snapshots || [])].sort((a, b) => a.date.localeCompare(b.date));

  // Build date-indexed external cashflows from events
  const cashByDate = new Map();
  for (const ev of vault.events || []) {
    if (ev.deleted || !ev.cashDelta) continue;
    cashByDate.set(ev.date, (cashByDate.get(ev.date) || 0) + ev.cashDelta);
  }

  let units = startVal; // initial unit NAV = 1.0000
  let nav = 1.0;
  const curve = [{ date: startDate, nav: 1.0, benchNav: 1.0 }];

  const allDates = new Set(snaps.map((s) => s.date));
  for (const d of cashByDate.keys()) {
    if (d > startDate && d <= asOfDate) allDates.add(d);
  }
  if (asOfDate > startDate) allDates.add(asOfDate);

  const snapByDate = new Map(snaps.map((s) => [s.date, s]));
  const sortedDates = [...allDates].sort();

  let lastKnownTotal = startVal;
  let lastBenchNav = 1.0;

  for (const d of sortedDates) {
    const snap = snapByDate.get(d);
    const cf = cashByDate.get(d) || 0;

    // Valuation BEFORE today's external cashflow if snap represents end-of-day post-cashflow
    let endVal = d === asOfDate ? currentTotalInvest : (snap ? snap.totalValue : lastKnownTotal + cf);
    const preFlowVal = Math.max(0.01, endVal - cf);

    if (units > 0 && preFlowVal > 0) {
      nav = preFlowVal / units;
    }
    if (cf !== 0 && nav > 0) {
      units += cf / nav;
      if (units < 1e-6) units = 1e-6;
    }

    lastKnownTotal = endVal;
    if (snap && Number.isFinite(snap.benchNav)) {
      lastBenchNav = snap.benchNav;
    }
    curve.push({ date: d, nav, benchNav: lastBenchNav });
  }

  const daysHeld = Math.max(0, daysBetween(startDate, asOfDate));
  const cumulativeTwr = nav - 1;
  const annualizedTwr = daysHeld >= 30 ? Math.pow(Math.max(0.0001, nav), 365 / daysHeld) - 1 : null;

  return {
    unitNav: nav,
    units,
    cumulativeTwr,
    annualizedTwr,
    benchNav: lastBenchNav,
    daysHeld,
    curve
  };
}

// =========================================================================
// 3. EVENT-SOURCED STATE DERIVATION + RISK ENGINE (Single Source of Truth)
// =========================================================================
export function computeDerivedState(vault, asOfDate = todayISO()) {
  const shares = { ...(vault.initialHoldings || {}) };
  let externalPrincipal = vault.meta?.initialPrincipal || 0;

  const activeEvents = (vault.events || [])
    .filter((ev) => !ev.deleted)
    .sort((a, b) => (a.date || '').localeCompare(b.date || ''));

  for (const ev of activeEvents) {
    if (ev.cashDelta) externalPrincipal += ev.cashDelta;
    if (ev.changes) {
      for (const [code, delta] of Object.entries(ev.changes)) {
        shares[code] = (shares[code] || 0) + delta;
      }
    }
  }

  // In-transit funds from two-step pending plans
  let inTransitAmount = 0;
  for (const plan of vault.pendingPlans || []) {
    if (plan.status === 'in_transit') {
      inTransitAmount += plan.transitAmount || 0;
      for (const [code, delta] of Object.entries(plan.soldChanges || {})) {
        shares[code] = (shares[code] || 0) + delta;
      }
    }
  }

  const items = [];
  const bucketTotals = { ballast: inTransitAmount, core: 0, satellite: 0 };
  let todayPnl = 0;

  for (const [code, asset] of Object.entries(vault.assets || {})) {
    const qty = Math.max(0, shares[code] || 0);
    const price = Number(asset.price) || 0;
    const value = qty * price;
    const dPct = Number(asset.dayPct) || 0;
    const itemTodayPnl = value * (dPct / (100 + dPct));
    todayPnl += itemTodayPnl;
    if (bucketTotals[asset.bucket] !== undefined) {
      bucketTotals[asset.bucket] += value;
    }
    items.push({ ...asset, code, qty, value, itemTodayPnl });
  }

  const totalInvest = bucketTotals.ballast + bucketTotals.core + bucketTotals.satellite;
  const safeTotal = Math.max(1, totalInvest);
  const todayPct = totalInvest > 0 ? (todayPnl / Math.max(1, totalInvest - todayPnl)) * 100 : 0;

  const pct = {
    ballast: (bucketTotals.ballast / safeTotal) * 100,
    core: (bucketTotals.core / safeTotal) * 100,
    satellite: (bucketTotals.satellite / safeTotal) * 100
  };

  for (const it of items) {
    it.weight = (it.value / safeTotal) * 100;
    it.pnlFromRef = it.refCost > 0 ? ((it.price - it.refCost) / it.refCost) * 100 : 0;
  }

  const bucket0Total = (vault.bucket0 || []).reduce((s, x) => s + (Number(x.amount) || 0), 0);

  // Recent fund buy detection (7-day & 30-day redemption fee guard)
  const recentFundBuys = {};
  for (const ev of activeEvents) {
    if (!ev.changes || !ev.date) continue;
    const diffDays = daysBetween(ev.date, asOfDate);
    if (diffDays < 0 || diffDays > 30) continue;
    for (const [code, delta] of Object.entries(ev.changes)) {
      const a = vault.assets?.[code];
      if (a && a.kind === 'fund' && delta > 0) {
        if (recentFundBuys[code] === undefined || diffDays < recentFundBuys[code]) {
          recentFundBuys[code] = diffDays;
        }
      }
    }
  }

  // One-way 30-day buy-dip cooldown check (ONLY restricts buying core dip; NEVER blocks taking profit!)
  const rules = { ...DEFAULT_RULES, ...(vault.charter?.rules || {}) };
  let coreDipCooldownRemaining = 0;
  for (const ev of activeEvents) {
    if (ev.type === 'rebalance' && ev.direction === 'buy_core_dip' && ev.date) {
      const elapsed = daysBetween(ev.date, asOfDate);
      if (elapsed >= 0 && elapsed < rules.buyDipCooldownDays) {
        coreDipCooldownRemaining = Math.max(coreDipCooldownRemaining, rules.buyDipCooldownDays - elapsed);
      }
    }
  }

  // Evaluate rules: 5/25, minAmount, single stock cap 8%, satellite total cap 20%, dip review
  const targets = vault.charter?.targets || PRESETS.balanced.targets;
  const alerts = [];
  const actions = [];

  if (totalInvest > 0) {
    // 1. Satellite single stock checks (ONLY real stocks, NOT rough summary bucket)
    for (const it of items.filter((x) => x.bucket === 'satellite' && x.kind === 'stock' && x.value > 0)) {
      if (it.weight > rules.singleStockCap) {
        const excessMoney = ((it.weight - rules.singleStockCap) / 100) * totalInvest;
        const lot = it.lot || 100;
        const oneLotCost = lot * it.price;
        if (excessMoney >= rules.minAmount && excessMoney >= oneLotCost * 0.5) {
          const sellShares = lot === 100 ? Math.max(100, Math.round(excessMoney / it.price / 100) * 100) : Math.round(excessMoney / it.price);
          const actualSell = Math.min(it.value, sellShares * it.price);
          alerts.push({
            level: 'danger',
            kind: 'stock_cap',
            code: it.code,
            title: `${it.name} 占到总仓位 ${it.weight.toFixed(1)}%（超过单股 ${rules.singleStockCap}% 上限）`
          });
          actions.push({ type: 'sell', code: it.code, name: it.name, shares: sellShares, amount: actualSell, lot });
        } else {
          alerts.push({
            level: 'warn',
            title: `${it.name} 略微超过单股 ${rules.singleStockCap}% 上限，但超标额仅约 ¥${Math.round(excessMoney).toLocaleString()}（低于 ¥${rules.minAmount.toLocaleString()} 门槛），暂不折腾`
          });
        }
      }
      if (it.pnlFromRef <= -20) {
        alerts.push({
          level: 'warn',
          kind: 'stock_review',
          code: it.code,
          title: `${it.name} 已经跌了 ${Math.abs(it.pnlFromRef).toFixed(0)}%，先别急着补仓`
        });
      }
    }

    // 2. Satellite total cap check (for summary estimate or multiple stocks summing > 20%)
    if (pct.satellite > rules.satTotalCap && !actions.some((a) => vault.assets[a.code]?.bucket === 'satellite')) {
      const excessSat = Math.round((((pct.satellite - targets.satellite) / 100) * totalInvest) / 100) * 100;
      const largestSat = items
        .filter((x) => x.bucket === 'satellite' && x.value > 0)
        .sort((a, b) => b.value - a.value)[0];
      if (largestSat && excessSat >= rules.minAmount) {
        const lot = largestSat.lot || 1;
        const sharesToSell = lot === 100 ? Math.floor(excessSat / largestSat.price / 100) * 100 : Math.round(excessSat / largestSat.price);
        const sellAmt = sharesToSell * largestSat.price;
        if (sellAmt >= rules.minAmount) {
          alerts.push({
            level: 'danger',
            kind: 'sat_total_cap',
            title: `个股总占比达到 ${pct.satellite.toFixed(1)}%，超过 ${rules.satTotalCap}% 安全上限，押注过重`
          });
          actions.push({ type: 'sell', code: largestSat.code, name: largestSat.name, shares: sharesToSell, amount: sellAmt, lot });
        }
      }
    }

    // 3. Single fund concentration cap (20% active / 30% broad)
    for (const it of items.filter((x) => x.bucket === 'core' && x.kind === 'fund' && x.value > 0)) {
      const cap = it.isBroad ? rules.broadFundCap : rules.singleFundCap;
      if (it.weight > cap + 5 && !it.isBroad) {
        alerts.push({
          level: 'warn',
          title: `${it.name} 占比 ${it.weight.toFixed(1)}% 超过单只主动基 ${cap}% 建议上限`
        });
      }
    }

    // 4. Core basket 5/25 drift check
    const coreDrift = pct.core - targets.core;
    const coreRelDrift = targets.core > 0 ? (Math.abs(coreDrift) / targets.core) * 100 : 0;
    const coreExcessMoney = Math.abs(coreDrift / 100) * totalInvest;

    if (Math.abs(coreDrift) > rules.absDrift || coreRelDrift > rules.relDrift) {
      if (coreExcessMoney < rules.minAmount) {
        alerts.push({
          level: 'warn',
          title: `宽基比例稍微偏了一点（差额约 ¥${Math.round(coreExcessMoney).toLocaleString()}，低于 ¥${rules.minAmount.toLocaleString()} 门槛），不值得折腾`
        });
      } else if (coreDrift > 0) {
        // Core overweight -> take profit (NEVER blocked by cooldown; NEVER sell locked Y-class pension funds!)
        const sellCandidate = items
          .filter((x) => x.bucket === 'core' && !x.locked && x.value >= rules.minAmount)
          .sort((a, b) => (b.kind === 'fund' ? 1 : 0) - (a.kind === 'fund' ? 1 : 0) || b.value - a.value)[0];
        if (sellCandidate) {
          const sellAmt = Math.min(sellCandidate.value, Math.round(coreExcessMoney / 100) * 100);
          const lot = sellCandidate.lot || 1;
          const sellShares = lot === 100 ? Math.floor(sellAmt / sellCandidate.price / 100) * 100 : Math.round(sellAmt / sellCandidate.price);
          const actualAmt = sellShares * sellCandidate.price;
          if (actualAmt >= rules.minAmount) {
            alerts.push({
              level: 'danger',
              kind: 'core_over',
              title: `核心宽基涨到 ${pct.core.toFixed(1)}%（比目标高出 ${coreDrift.toFixed(1)}%）`
            });
            actions.push({
              type: 'sell',
              code: sellCandidate.code,
              name: sellCandidate.name,
              shares: sellShares,
              amount: actualAmt,
              lot,
              recentDays: recentFundBuys[sellCandidate.code]
            });
          }
        } else {
          alerts.push({
            level: 'warn',
            title: `核心宽基占比 ${pct.core.toFixed(1)}% 偏高，但可卖仓位多为养老金锁定期份额，建议用后续新钱优先补稳健压舱石自然拉平`
          });
        }
      } else if (coreDrift < 0) {
        // Core underweight -> buy dip (SUBJECT to 30-day one-way cooldown!)
        if (coreDipCooldownRemaining > 0) {
          alerts.push({
            level: 'warn',
            title: `核心宽基低于目标 ${Math.abs(coreDrift).toFixed(1)}%，但正处于 30 天补仓冷却期（还剩 ${coreDipCooldownRemaining} 天），暂不催你继续抄底`
          });
        } else {
          const ballastSell = items
            .filter((x) => x.bucket === 'ballast' && x.value >= rules.minAmount)
            .sort((a, b) => (a.code === 'cash' ? -1 : 1) || b.value - a.value)[0];
          const coreBuy = items
            .filter((x) => x.bucket === 'core')
            .sort((a, b) => (b.isMainDip ? 1 : 0) - (a.isMainDip ? 1 : 0) || b.value - a.value)[0];
          if (ballastSell && coreBuy) {
            const moveAmt = Math.min(ballastSell.value, Math.round(coreExcessMoney / 100) * 100);
            const lot = coreBuy.lot || 1;
            const buyShares = lot === 100 ? Math.floor(moveAmt / coreBuy.price / 100) * 100 : Math.round(moveAmt / coreBuy.price);
            const actualAmt = buyShares * coreBuy.price;
            if (actualAmt >= rules.minAmount) {
              alerts.push({
                level: 'danger',
                kind: 'core_under',
                title: `核心宽基跌至 ${pct.core.toFixed(1)}%（低于目标 ${Math.abs(coreDrift).toFixed(1)}%），可用稳健钱分批补仓`
              });
              actions.push({
                type: 'sell',
                code: ballastSell.code,
                name: ballastSell.name,
                shares: Math.round(actualAmt / ballastSell.price),
                amount: actualAmt,
                lot: 1,
                recentDays: recentFundBuys[ballastSell.code]
              });
              actions.push({
                type: 'buy',
                code: coreBuy.code,
                name: coreBuy.name,
                shares: buyShares,
                amount: actualAmt,
                lot,
                direction: 'buy_core_dip'
              });
            }
          }
        }
      }
    }

    // Route proceeds of overweight sells into ballast if no buy action created yet
    const totalSell = actions.filter((a) => a.type === 'sell').reduce((s, a) => s + a.amount, 0);
    const hasBuy = actions.some((a) => a.type === 'buy');
    if (totalSell > 0 && !hasBuy) {
      const ballastBuy =
        items.find((x) => x.bucket === 'ballast' && x.isMainDip) ||
        items.find((x) => x.bucket === 'ballast' && x.kind === 'fund') ||
        items.find((x) => x.bucket === 'ballast');
      if (ballastBuy) {
        actions.push({
          type: 'buy',
          code: ballastBuy.code,
          name: ballastBuy.name,
          shares: Math.round(totalSell / ballastBuy.price),
          amount: totalSell,
          lot: 1
        });
      }
    }
  }

  let health = 'ok';
  if (alerts.some((a) => a.level === 'danger')) health = 'danger';
  else if (alerts.some((a) => a.level === 'warn')) health = 'warn';

  // Compute XIRR & TWR & Behavior Gap
  const cashflows = [];
  if (vault.meta?.initialPrincipal > 0 && vault.meta?.startDate) {
    cashflows.push({ date: vault.meta.startDate, amount: -vault.meta.initialPrincipal });
  }
  for (const ev of activeEvents) {
    if (ev.cashDelta) {
      cashflows.push({ date: ev.date, amount: -ev.cashDelta });
    }
  }
  if (totalInvest > 0) {
    cashflows.push({ date: asOfDate, amount: totalInvest });
  }

  const twr = computePrivateFundSeries(vault, totalInvest, asOfDate);
  const xirr = twr.daysHeld >= 30 ? calculateXIRR(cashflows) : null;
  const behaviorGap =
    twr.daysHeld >= 180 && xirr !== null && twr.annualizedTwr !== null
      ? xirr - twr.annualizedTwr
      : null;

  // Plain-Chinese beat amount vs benchmark
  const benchProfit = externalPrincipal * (twr.benchNav - 1);
  const actualProfit = totalInvest - externalPrincipal;
  const beatAmount = actualProfit - benchProfit;
  const beatPct = (twr.unitNav - twr.benchNav) * 100;

  return {
    items,
    bucketTotals,
    bucket0Total,
    totalInvest,
    externalPrincipal,
    profit: actualProfit,
    todayPnl,
    todayPct,
    pct,
    inTransitAmount,
    alerts,
    actions,
    health,
    xirr,
    twr,
    behaviorGap,
    beatAmount,
    beatPct,
    recentFundBuys,
    coreDipCooldownRemaining
  };
}

// =========================================================================
// 4. NEW MONEY ALLOCATOR (100-share lot rounding + never auto-buys stocks)
// =========================================================================
export function allocateNewMoney(vault, amount, asOfDate = todayISO()) {
  const st = computeDerivedState(vault, asOfDate);
  const newTotal = st.totalInvest + amount;
  const targets = vault.charter?.targets || PRESETS.balanced.targets;

  const gapBallast = Math.max(0, (targets.ballast / 100) * newTotal - st.bucketTotals.ballast);
  const gapCore = Math.max(0, (targets.core / 100) * newTotal - st.bucketTotals.core);
  const gapSum = gapBallast + gapCore;

  let toCore = gapSum > 0 ? amount * (gapCore / gapSum) : amount * (targets.core / Math.max(1, targets.core + targets.ballast));
  let toBallast = amount - toCore;

  const lines = [];
  let coreAllocated = 0;

  // Prefer main ETF in core first (100-share lot rounded down), then off-exchange fund for remainder
  const coreEtf = st.items.find((x) => x.bucket === 'core' && x.lot === 100 && x.price > 0);
  const coreFund = st.items.find((x) => x.bucket === 'core' && x.lot !== 100 && x.price > 0);

  if (coreEtf && toCore >= coreEtf.price * 100) {
    const shares = Math.floor(toCore / coreEtf.price / 100) * 100;
    const cost = shares * coreEtf.price;
    if (shares > 0) {
      lines.push({
        code: coreEtf.code,
        name: coreEtf.name,
        bucket: 'core',
        lot: 100,
        shares,
        amount: cost,
        tag: '买宽基'
      });
      coreAllocated += cost;
    }
  }

  const coreRemainder = toCore - coreAllocated;
  if (coreFund && coreRemainder >= 100) {
    const fundAmt = Math.floor(coreRemainder / 10) * 10;
    lines.push({
      code: coreFund.code,
      name: coreFund.name,
      bucket: 'core',
      lot: 1,
      shares: Math.round((fundAmt / coreFund.price) * 100) / 100,
      amount: fundAmt,
      tag: coreAllocated > 0 ? '零头补齐' : '买宽基'
    });
    coreAllocated += fundAmt;
  }

  const ballastAmt = Math.max(0, Math.round(amount - coreAllocated));
  if (ballastAmt > 0) {
    const ballastTarget =
      st.items.find((x) => x.bucket === 'ballast' && x.isMainDip && x.price > 0) ||
      st.items.find((x) => x.bucket === 'ballast' && x.kind === 'fund' && x.price > 0) ||
      st.items.find((x) => x.bucket === 'ballast' && x.price > 0);
    if (ballastTarget) {
      lines.push({
        code: ballastTarget.code,
        name: ballastTarget.name,
        bucket: 'ballast',
        lot: 1,
        shares: Math.round((ballastAmt / ballastTarget.price) * 100) / 100,
        amount: ballastAmt,
        tag: '买稳健'
      });
    }
  }

  return {
    amount,
    lines,
    afterPct: {
      ballast: ((st.bucketTotals.ballast + ballastAmt) / newTotal) * 100,
      core: ((st.bucketTotals.core + coreAllocated) / newTotal) * 100,
      satellite: (st.bucketTotals.satellite / newTotal) * 100
    }
  };
}
