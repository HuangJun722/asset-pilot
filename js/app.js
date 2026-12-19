// Main PWA Application Controller (V1.2)
import {
  PRESETS,
  todayISO,
  daysBetween,
  generateUUID,
  computeDerivedState,
  allocateNewMoney
} from './math.js';
import { fetchBatchQuotes, lookupSecurityByCode } from './quotes.js';
import { syncWithGitHub, githubPullVault, githubPushVault } from './crypto-sync.js';
import {
  loadVault,
  saveVault,
  clearVault,
  loadSyncConfig,
  saveSyncConfig,
  createQuickStartVault,
  createDemoVault
} from './storage.js';

let vault = null;
let syncCfg = loadSyncConfig();
let currentTab = 'cockpit';
let cachedSessionPassword = ''; // Kept in memory only during active tab session

// =========================================================================
// UTILITIES
// =========================================================================
function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtMoney(n) {
  return '¥' + Math.round(Number(n) || 0).toLocaleString('zh-CN');
}

function fmtPct(ratio) {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return '--';
  const v = ratio * 100;
  return `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => el.classList.remove('show'), 3000);
}

function openModal(html) {
  document.getElementById('modalContent').innerHTML = html;
  document.getElementById('modalBackdrop').classList.add('open');
}

function closeModal() {
  document.getElementById('modalBackdrop').classList.remove('open');
}

function persistAndRender() {
  if (vault) saveVault(vault);
  renderAll();
}

// =========================================================================
// ONBOARDING (30-Second Zero-Friction First Launch)
// =========================================================================
function showOnboarding() {
  document.getElementById('appRoot').classList.add('hidden');
  const ob = document.getElementById('onboardingView');
  ob.classList.remove('hidden');
  ob.innerHTML = `
    <div class="onboarding-card">
      <div class="ob-head">
        <div class="logo-mark" style="width:42px;height:42px;font-size:21px;border-radius:12px;">舱</div>
        <div>
          <h1 class="ob-title">个人资产驾驶舱</h1>
          <div style="font-size:12.5px;color:var(--ink-3);">零注册 · 数据存本机 · 30 秒看清你的钱配得合不合理</div>
        </div>
      </div>
      <p style="font-size:13px;color:var(--ink-2);margin:0 0 14px;">
        不用先抄 6 位代码和份额，也不用配任何云账号。先大概填 3 个数，<strong>3 秒出你的第一条诊断和“下笔钱怎么投”</strong>，以后有空再慢慢补明细：
      </p>
      <div class="field">
        <label>1. 稳健钱大概多少？（货基 / 纯债 / R1-R2 银行理财 / 账户现金，元）</label>
        <input class="input num" id="obBallast" type="number" placeholder="例如 100000" value="100000" step="5000" />
      </div>
      <div class="field">
        <label>2. 基金 / ETF 大概多少？（宽基指数、公募基金，元）</label>
        <input class="input num" id="obCore" type="number" placeholder="例如 120000" value="120000" step="5000" />
      </div>
      <div class="field">
        <label>3. 个股大概多少？（没买填 0，元）</label>
        <input class="input num" id="obSat" type="number" placeholder="例如 40000" value="40000" step="5000" />
      </div>
      <div class="field">
        <label>选填：家里应急钱 / 3 年内刚需（单独隔离保护，不参与投资计算，元）</label>
        <input class="input num" id="obB0" type="number" placeholder="例如 100000（可留空）" value="100000" step="10000" />
      </div>
      <button class="btn btn-primary btn-block" id="btnObStart">3 秒出诊断结论，进入首页</button>
      <button class="btn btn-outline btn-block" style="margin-top:9px;" id="btnObCloudPull">☁️ 已有云端账本？直接从 GitHub 拉取</button>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:12px;gap:8px;flex-wrap:wrap;">
        <button class="btn-link" id="btnObDemo">先看示范账本逛逛</button>
        <button class="btn-link" id="btnObImport">从本地备份文件 (.json) 恢复</button>
      </div>
    </div>
  `;

  document.getElementById('btnObStart').onclick = () => {
    const ballastAmt = Number(document.getElementById('obBallast').value || 0);
    const coreAmt = Number(document.getElementById('obCore').value || 0);
    const satelliteAmt = Number(document.getElementById('obSat').value || 0);
    const bucket0Amt = Number(document.getElementById('obB0').value || 0);
    if (ballastAmt + coreAmt + satelliteAmt < 100) {
      showToast('请至少填写一项大于 ¥100 的投资金额');
      return;
    }
    vault = createQuickStartVault({ ballastAmt, coreAmt, satelliteAmt, bucket0Amt });
    saveVault(vault);
    enterApp();
    refreshLiveQuotes(true);
    showToast('30 秒建账完成！以后随时可以在「持仓与对账」慢慢补录具体基金/股票');
  };

  document.getElementById('btnObDemo').onclick = () => {
    vault = createDemoVault();
    saveVault(vault);
    enterApp();
    showToast('已进入示范账本，数据为模拟示例，放心点击体验');
  };

  document.getElementById('btnObCloudPull').onclick = () => {
    openCloudSyncModal(true);
  };

  document.getElementById('btnObImport').onclick = () => {
    document.getElementById('importJsonInput').click();
  };
}

function enterApp() {
  document.getElementById('onboardingView').classList.add('hidden');
  document.getElementById('appRoot').classList.remove('hidden');
  renderAll();
}

// =========================================================================
// MAIN RENDERERS
// =========================================================================
function renderAll() {
  if (!vault) return showOnboarding();
  const st = computeDerivedState(vault);

  document.getElementById('demoBar').classList.toggle('hidden', !vault.meta?.isDemo);

  renderCockpit(st);
  renderHoldings(st);
  renderCharter(st);
  updateBadgesAndSyncStatus(st);
}

function updateBadgesAndSyncStatus(st) {
  const badgeCount = (vault.pendingPlans?.length || 0) + (st.health === 'danger' ? 1 : 0);
  const sideB = document.getElementById('sideBadge');
  const mobB = document.getElementById('mobBadge');
  sideB.classList.toggle('hidden', badgeCount === 0);
  sideB.textContent = badgeCount;
  mobB.classList.toggle('hidden', badgeCount === 0);

  // Token expiry warning ONLY shown gently in Tab 3 badge (NEVER nagging on homepage!)
  let tokenWarn = false;
  if (syncCfg.enabled && syncCfg.tokenExpiresAt) {
    const left = daysBetween(todayISO(), syncCfg.tokenExpiresAt);
    if (left <= 14) tokenWarn = true;
  }
  document.getElementById('syncWarnBadge').classList.toggle('hidden', !tokenWarn);
  document.getElementById('mobSyncDot').classList.toggle('hidden', !tokenWarn);

  const sideSync = document.getElementById('syncStatusSide');
  if (syncCfg.enabled) {
    sideSync.innerHTML = `<span class="sync-dot ${tokenWarn ? 'warn' : ''}"></span>${tokenWarn ? '云令牌即将到期' : 'GitHub 加密同步已开'}`;
  } else {
    sideSync.innerHTML = '<span class="sync-dot"></span>本机零配置运行中';
  }
}

function buildSvgCurve(curve) {
  if (!curve || curve.length < 2) {
    return `<div style="padding:18px 12px;text-align:center;font-size:12px;color:var(--ink-3);background:var(--surface-tint);border:1px solid var(--border);border-radius:11px;">建账满 2 天后自动绘制净值对比曲线</div>`;
  }
  const vals = curve.flatMap((p) => [p.nav, p.benchNav]);
  const minV = Math.min(...vals) * 0.995;
  const maxV = Math.max(...vals) * 1.005;
  const span = Math.max(0.01, maxV - minV);

  const toX = (i) => 16 + (i / (curve.length - 1)) * 328;
  const toY = (v) => 84 - ((v - minV) / span) * 66;

  const userPts = curve.map((p, i) => `${toX(i).toFixed(1)},${toY(p.nav).toFixed(1)}`).join(' ');
  const benchPts = curve.map((p, i) => `${toX(i).toFixed(1)},${toY(p.benchNav).toFixed(1)}`).join(' ');
  const lastU = curve[curve.length - 1];

  return `
    <svg viewBox="0 0 360 102" style="width:100%;height:auto;display:block;background:var(--surface-tint);border:1px solid var(--border);border-radius:11px;">
      <line x1="12" y1="84" x2="348" y2="84" stroke="#E5DFD3" stroke-dasharray="3 3"/>
      <line x1="12" y1="51" x2="348" y2="51" stroke="#E5DFD3" stroke-dasharray="3 3"/>
      <polyline points="${benchPts}" fill="none" stroke="#B08949" stroke-width="2" stroke-dasharray="4 3"/>
      <polyline points="${userPts}" fill="none" stroke="#183A32" stroke-width="2.5"/>
      <circle cx="${toX(curve.length - 1).toFixed(1)}" cy="${toY(lastU.nav).toFixed(1)}" r="3.5" fill="#183A32"/>
      <circle cx="${toX(curve.length - 1).toFixed(1)}" cy="${toY(lastU.benchNav).toFixed(1)}" r="3" fill="#B08949"/>
      <text x="16" y="97" font-size="9" fill="#7D8984">${esc(curve[0].date)}</text>
      <text x="292" y="97" font-size="9" fill="#7D8984">${esc(lastU.date)}</text>
    </svg>
  `;
}

function renderCockpit(st) {
  // 1. First-Glance Wealth & Today PnL
  document.getElementById('kpiTotal').textContent = fmtMoney(st.totalInvest);
  document.getElementById('transitTagTop').textContent = st.inTransitAmount > 0 ? `含在途 ${fmtMoney(st.inTransitAmount)}` : '';

  const tUp = st.todayPnl >= 0;
  const todayEl = document.getElementById('kpiTodayPnl');
  todayEl.textContent = `${tUp ? '+' : '-'}${fmtMoney(Math.abs(st.todayPnl))}`;
  todayEl.className = `ws-val num ${tUp ? 'today-up' : 'today-down'}`;
  document.getElementById('kpiTodayPct').textContent = `今日估算 ${tUp ? '+' : ''}${st.todayPct.toFixed(2)}%`;

  const pUp = st.profit >= 0;
  const profEl = document.getElementById('kpiProfit');
  profEl.textContent = `${pUp ? '+' : '-'}${fmtMoney(Math.abs(st.profit))}`;
  profEl.className = `ws-val num ${pUp ? 'today-up' : 'today-down'}`;

  if (st.twr.daysHeld < 7) {
    document.getElementById('kpiBeatPlain').textContent = '刚建账起步，往后自动对比躺平基准';
  } else {
    const bUp = st.beatAmount >= 0;
    document.getElementById('kpiBeatPlain').textContent = bUp
      ? `比无脑买股债多赚 ${fmtMoney(st.beatAmount)}`
      : `比无脑买股债少赚 ${fmtMoney(Math.abs(st.beatAmount))}`;
  }

  // 2. Pro Drawer Body (Hidden by default)
  const gapHtml =
    st.twr.daysHeld < 180
      ? `<strong>资金进出时机影响（年化 XIRR − 年化 TWR）</strong>：建账满 180 天后自动解锁（当前第 ${st.twr.daysHeld} 天，短期样本易失真，暂不评判）。`
      : `
        <div style="display:flex;justify-content:space-between;margin-bottom:3px;">
          <strong>资金进出时机影响（年化 XIRR − 年化 TWR）</strong>
          <span class="num" style="font-weight:700;color:var(--warn);">${fmtPct(st.behaviorGap)}</span>
        </div>
        <div style="color:var(--ink-3);">按同口径年化相减。除加减仓时机影响外，定投遇上“先涨后跌”行情也会自然出现负值，仅供长期客观复盘参考。</div>
      `;

  document.getElementById('proDrawerBody').innerHTML = `
    <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--ink-3);margin-bottom:10px;">
      <span>建账日期：${esc(vault.meta.startDate)}（第 ${st.twr.daysHeld} 天）</span>
      <span>净投入本金：${fmtMoney(st.externalPrincipal)}</span>
    </div>
    <div class="kpi-grid">
      <div class="kpi-box">
        <div class="kpi-label">口袋真实年化（XIRR）</div>
        <div class="kpi-val num ${st.xirr !== null && st.xirr >= 0 ? 'pos' : ''}">${st.twr.daysHeld < 30 ? '满 30 天显示' : fmtPct(st.xirr)}</div>
        <div class="kpi-foot">扣除新充资金干扰</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-label">私人基金净值（TWR）</div>
        <div class="kpi-val num">${st.twr.unitNav.toFixed(4)}</div>
        <div class="kpi-foot">累计 ${fmtPct(st.twr.cumulativeTwr)} ${st.twr.annualizedTwr !== null ? `· 年化 ${fmtPct(st.twr.annualizedTwr)}` : ''}</div>
      </div>
    </div>
    <div style="margin-top:12px;">
      <div style="display:flex;justify-content:space-between;font-size:11.5px;color:var(--ink-3);margin-bottom:5px;flex-wrap:wrap;gap:4px;">
        <span>我的净值 vs 躺平基准（110020 零分红 + 003376 复权）</span>
        <strong style="color:${st.beatPct >= 0 ? 'var(--ok)' : 'var(--warn)'};">${st.beatPct >= 0 ? '跑赢' : '跑输'} ${st.beatPct >= 0 ? '+' : ''}${st.beatPct.toFixed(2)}%</strong>
      </div>
      ${buildSvgCurve(st.twr.curve)}
    </div>
    <div class="gap-strip">${gapHtml}</div>
  `;

  // 3. Bucket 0
  document.getElementById('bucket0Total').textContent = fmtMoney(st.bucket0Total);
  const b0List = (vault.bucket0 || []).map((b, i) => `
    <div style="display:flex;justify-content:space-between;align-items:center;padding:7px 0;border-bottom:1px dashed var(--border);font-size:12.5px;">
      <div><strong>${esc(b.name)}</strong><div style="font-size:11px;color:var(--ink-3);">${esc(b.note)}</div></div>
      <div style="display:flex;align-items:center;gap:8px;">
        <span class="num" style="font-weight:700;">${fmtMoney(b.amount)}</span>
        <button class="btn-link" data-edit-b0="${i}">改</button>
      </div>
    </div>
  `).join('');
  document.getElementById('bucket0Body').innerHTML = `
    ${b0List || '<div style="font-size:12px;color:var(--ink-3);padding:4px 0 8px;">暂未登记应急备用金</div>'}
    <button class="btn btn-outline btn-sm" style="margin-top:8px;" id="btnAddBucket0">+ 登记一笔应急/刚需备用金</button>
  `;
  document.getElementById('btnAddBucket0').onclick = () => openBucket0Modal(-1);
  document.querySelectorAll('[data-edit-b0]').forEach((btn) => {
    btn.onclick = () => openBucket0Modal(Number(btn.dataset.editB0));
  });

  // 4. Plain-Chinese Action Verdict Card
  let pillText = '状态安心 · 今天不用动';
  let verdict = '比例很健康，今天不用操作，安心关掉页面。';
  let desc = '你的稳健钱、宽基基金和个股都在安全范围内，没必要折腾。等下次发薪再用新钱自然微调就行。';
  let extraHtml = '';
  let primaryActionHtml = '';

  if (st.health === 'warn') {
    pillText = '有一件事要留意 · 先别急着交易';
    const rev = st.alerts.find((a) => a.kind === 'stock_review');
    verdict = rev ? `${vault.assets[rev.code]?.name || '卫星个股'}跌了不少，先别急着补仓。` : '比例稍微偏了一点，先不用卖，等下次发薪用新钱拉平。';
    desc = st.alerts.map((a) => a.title).join('；') + '。';
    if (rev) {
      extraHtml = `
        <div class="order-box">
          <div class="order-row">
            <div><span class="tag-review">防接飞刀</span> <strong>${esc(vault.assets[rev.code].name)}</strong></div>
            <button class="btn btn-warn btn-sm" id="btnHeroStockReview">看当初定的底线 →</button>
          </div>
          <div style="font-size:12px;color:var(--ink-2);padding-top:6px;">
            宽基跌了可以补，个股跌了必须先看公司有没有变坏——系统不会自动催你抄底个股。
          </div>
        </div>
      `;
    }
  } else if (st.health === 'danger') {
    const isDipBuy = st.actions.some((a) => a.direction === 'buy_core_dip');
    const totalMove = st.actions.filter((a) => a.type === 'sell').reduce((s, a) => s + a.amount, 0);
    pillText = isDipBuy ? '宽基跌入低配区 · 建议分批补仓' : '涨超安全线 · 建议落袋减仓';
    verdict = isDipBuy
      ? `宽基占比跌得太低，建议从稳健池转 ${fmtMoney(totalMove)} 补进宽基。`
      : `建议落袋卖出 ${fmtMoney(totalMove)}，把多出来的利润转进稳健压舱石。`;
    desc = st.alerts.filter((a) => a.level === 'danger').map((a) => a.title).join('；') + '。';

    const recentSell = st.actions.find((a) => a.type === 'sell' && a.recentDays !== undefined && a.recentDays < 30);
    const feeWarnHtml = recentSell
      ? `<div class="fee-alert"><span>⚠️</span><span>注意：<strong>${esc(recentSell.name)}</strong> ${recentSell.recentDays} 天前刚有买入记录，卖出可能触发 ${recentSell.recentDays < 7 ? '<strong>1.5% 短期惩罚性赎回费</strong>' : '阶梯赎回费'}！操作前请先在支付宝/券商核对免罚老份额。</span></div>`
      : '';

    const rowsHtml = st.actions.map((a) => `
      <div class="order-row">
        <div>
          <span class="${a.type === 'sell' ? 'tag-sell' : 'tag-buy'}">${a.type === 'sell' ? '卖出' : '转入'}</span>
          <strong style="margin-left:5px;">${esc(a.name)}</strong>
        </div>
        <div class="num" style="text-align:right;font-weight:700;">
          ${fmtMoney(a.amount)}
          <div style="font-size:11px;font-weight:500;color:var(--ink-3);">${a.lot === 100 ? `约 ${a.shares} 股（整手）` : `约 ${Math.round(a.shares).toLocaleString()} 份`}</div>
        </div>
      </div>
    `).join('');

    extraHtml = `${feeWarnHtml}<div class="order-box">${rowsHtml}</div>`;
    primaryActionHtml = `
      <button class="btn btn-danger" id="btnOneTapRebalance">我已按建议操作（1 秒记账）</button>
      <button class="btn-link" id="btnTwoStepTransit">卖场外基金还没到账？挂入在途</button>
    `;
  }

  document.getElementById('heroContainer').innerHTML = `
    <div class="hero-card state-${st.health}">
      <div class="status-pill"><span class="dot"></span>${pillText}</div>
      <h2 class="hero-verdict">${verdict}</h2>
      <p class="hero-desc">${esc(desc)}</p>
      ${extraHtml}
      <div class="btn-row">
        ${primaryActionHtml}
        <button class="btn btn-primary" id="btnHeroNewMoney">+ 有笔新钱要投，帮我算怎么分</button>
      </div>
    </div>
  `;

  document.getElementById('btnHeroNewMoney').onclick = () => openNewMoneyModal();
  const revBtn = document.getElementById('btnHeroStockReview');
  if (revBtn) {
    const rev = st.alerts.find((a) => a.kind === 'stock_review');
    revBtn.onclick = () => openStockReviewModal(rev.code);
  }
  const oneTapBtn = document.getElementById('btnOneTapRebalance');
  if (oneTapBtn) oneTapBtn.onclick = () => oneTapExecuteRebalance(st);
  const transitBtn = document.getElementById('btnTwoStepTransit');
  if (transitBtn) transitBtn.onclick = () => createTwoStepTransitPlan(st);

  // 5. Pending / In-Transit Tasks
  const pendingEl = document.getElementById('pendingContainer');
  if (!vault.pendingPlans || vault.pendingPlans.length === 0) {
    pendingEl.innerHTML = '';
  } else {
    pendingEl.innerHTML = vault.pendingPlans.map((p) => `
      <div class="transit-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
          <span class="transit-badge">${p.status === 'in_transit' ? '⏳ 赎回资金在途（总资产未塌陷）' : '📋 已保存待办'}</span>
          <span style="font-size:11.5px;color:var(--ink-3);">${esc(p.createdAt)}</span>
        </div>
        <div style="font-weight:700;font-size:13.5px;margin-bottom:4px;">${esc(p.title)}</div>
        <div style="font-size:12px;color:var(--ink-2);margin-bottom:10px;">${esc(p.summary)}</div>
        <div class="btn-row">
          <button class="btn btn-primary btn-sm" data-finish-plan="${esc(p.id)}">${p.status === 'in_transit' ? '钱到账并买完了（1 秒入账）' : '我买完了（1 秒入账）'}</button>
          <button class="btn-link" data-tweak-plan="${esc(p.id)}">微调金额</button>
          <button class="btn-link" data-cancel-plan="${esc(p.id)}">取消</button>
        </div>
      </div>
    `).join('');

    pendingEl.querySelectorAll('[data-finish-plan]').forEach((b) => (b.onclick = () => finishPlan(b.dataset.finishPlan)));
    pendingEl.querySelectorAll('[data-tweak-plan]').forEach((b) => (b.onclick = () => openTweakPlanModal(b.dataset.tweakPlan)));
    pendingEl.querySelectorAll('[data-cancel-plan]').forEach((b) => (b.onclick = () => cancelPlan(b.dataset.cancelPlan)));
  }
}

function renderHoldings(st) {
  const targets = vault.charter.targets;
  const rules = vault.charter.rules;
  const buckets = [
    { key: 'ballast', name: '1. 稳健压舱石', color: '#2E6B5E' },
    { key: 'core', name: '2. 核心宽基底仓', color: '#183A32' },
    { key: 'satellite', name: '3. 卫星个股池', color: '#B08949' }
  ];

  document.getElementById('basketMeters').innerHTML = buckets.map((b) => {
    const cur = st.pct[b.key];
    const tgt = targets[b.key];
    const diff = cur - tgt;
    const isOver = Math.abs(diff) > rules.absDrift || (tgt > 0 && (Math.abs(diff) / tgt) * 100 > rules.relDrift);
    return `
      <div class="basket-meter">
        <div class="meter-top">
          <strong>${b.name}</strong>
          <span class="num">
            <strong>${cur.toFixed(1)}%</strong>
            <span style="color:var(--ink-3);"> / 目标 ${tgt}%</span>
            <span class="chip ${isOver ? 'chip-danger' : 'chip-soft'}" style="margin-left:4px;">${diff >= 0 ? '+' : ''}${diff.toFixed(1)}%</span>
          </span>
        </div>
        <div class="meter-track">
          <div class="meter-fill" style="width:${Math.min(100, cur)}%;background:${isOver ? 'var(--danger)' : b.color};"></div>
          <div class="meter-target-line" style="left:${Math.min(100, tgt)}%;"></div>
        </div>
      </div>
    `;
  }).join('');

  const renderGroup = (elId, bucketKey, title, subtitle) => {
    const groupItems = st.items.filter((x) => x.bucket === bucketKey && (x.value > 0.5 || x.code === 'cash'));
    const transitHtml =
      bucketKey === 'ballast' && st.inTransitAmount > 0
        ? `<div class="holding-row" style="background:#F4F7FA;border-color:#C8D9E8;">
             <div><div class="h-name">⏳ 在途资金（已提交赎回待到账）</div><div class="h-meta">到账买完后自动核销</div></div>
             <div class="h-right"><div class="h-val num">${fmtMoney(st.inTransitAmount)}</div></div>
           </div>`
        : '';

    const rows = groupItems.map((it) => {
      const isStockBreach = it.bucket === 'satellite' && it.kind === 'stock' && it.weight > rules.singleStockCap;
      const isStockReview = it.bucket === 'satellite' && it.kind === 'stock' && it.pnlFromRef <= -20;
      const rowCls = isStockBreach ? 'breach-row' : isStockReview ? 'alert-row' : '';
      const dPct = Number(it.dayPct) || 0;

      let chipHtml = '';
      if (it.locked) chipHtml += `<span class="chip chip-soft">🔒 养老金锁仓</span> `;
      if (isStockBreach) chipHtml += `<span class="chip chip-danger">超单股 ${rules.singleStockCap}% 上限</span>`;
      else if (isStockReview) chipHtml += `<span class="chip chip-warn" data-review-stock="${esc(it.code)}">⚠️ 跌 ${Math.abs(it.pnlFromRef).toFixed(0)}% · 看底线</span>`;
      else if (it.bucket === 'satellite' && it.kind === 'stock') chipHtml += `<span class="chip chip-soft" style="cursor:pointer;" data-review-stock="${esc(it.code)}">看底线</span>`;

      const editAction = `<button class="btn-link" style="padding:0 4px;font-size:11px;" data-edit-asset="${esc(it.code)}">改金额</button>`;

      return `
        <div class="holding-row ${rowCls}">
          <div style="min-width:0;">
            <div class="h-name">${esc(it.name)} ${chipHtml}</div>
            <div class="h-meta">
              ${it.kind === 'manual' ? `${esc(it.source)} · ${esc(it.updatedAt)}` : `现价 ${it.price.toFixed(it.kind === 'stock' ? 2 : 4)} · 今日 <span class="${dPct >= 0 ? 'pos' : 'neg'}">${dPct >= 0 ? '+' : ''}${dPct.toFixed(2)}%</span> · ${esc(it.updatedAt)}`}
              · ${editAction}
            </div>
          </div>
          <div class="h-right">
            <div class="h-val num">${fmtMoney(it.value)}</div>
            <div class="h-sub num">占 ${it.weight.toFixed(1)}%</div>
          </div>
        </div>
      `;
    }).join('');

    const el = document.getElementById(elId);
    el.innerHTML = `
      <div class="group-header">
        <div><strong style="font-size:14.5px;">${title}</strong><div style="font-size:11.5px;color:var(--ink-3);">${subtitle}</div></div>
        <div class="num" style="font-weight:700;font-size:15px;">${fmtMoney(st.bucketTotals[bucketKey])}</div>
      </div>
      ${transitHtml}${rows || '<div style="font-size:12.5px;color:var(--ink-3);padding:8px 0;">暂无持仓，点上方「+ 记新标的」即可添加</div>'}
    `;

    el.querySelectorAll('[data-review-stock]').forEach((c) => (c.onclick = () => openStockReviewModal(c.dataset.reviewStock)));
    el.querySelectorAll('[data-edit-asset]').forEach((b) => (b.onclick = () => openEditAssetModal(b.dataset.editAsset)));
  };

  renderGroup('groupBallastCard', 'ballast', '1. 稳健压舱石', '纯债/货基/R1-R2纯固收理财与待投资现金');
  renderGroup('groupCoreCard', 'core', '2. 核心宽基底仓', '长期复利主力，新钱优先补低配');
  renderGroup('groupSatelliteCard', 'satellite', '3. 卫星个股池', '总仓 ≤20% · 单股 ≤8% · 跌了不自动补仓');
}

function renderCharter(st) {
  document.getElementById('charterVerTag').textContent = vault.charter.currentVersion || 'v1.0';
  document.getElementById('presetGrid').innerHTML = Object.values(PRESETS).map((p) => `
    <button class="preset-card ${vault.charter.presetId === p.id ? 'active' : ''}" data-preset="${p.id}">
      <div class="preset-name">${p.name}</div>
      <div class="preset-ratio">${p.targets.ballast}/${p.targets.core}/${p.targets.satellite}</div>
      <div class="preset-dd">${p.dd}</div>
    </button>
  `).join('');
  document.querySelectorAll('[data-preset]').forEach((b) => (b.onclick = () => openEditCharterModal(b.dataset.preset)));

  document.getElementById('charterHistory').innerHTML = (vault.charter.history || []).map((h) => `
    <div style="padding:5px 0;border-bottom:1px dashed var(--border);">
      <strong class="num">${esc(h.ver)}</strong> <span style="color:var(--ink-3);">(${esc(h.date)})</span>：${esc(h.reason)}
    </div>
  `).join('');

  const evs = (vault.events || []).filter((e) => !e.deleted);
  document.getElementById('eventCountTag').textContent = `共 ${evs.length} 条记录`;
  const today = todayISO();
  document.getElementById('timelineList').innerHTML = [...evs].reverse().map((ev) => {
    const dotCls = ev.type === 'dividend' ? 'div' : ev.type === 'calibrate' ? 'cal' : ev.type === 'rebalance' ? 'reb' : '';
    const age = ev.date ? daysBetween(ev.date, today) : 0;
    const reviewPill = age >= 180 && (ev.type === 'rebalance' || ev.type === 'deposit_buy')
      ? `<span class="chip chip-warn" style="margin-left:6px;">满半年可复盘</span>`
      : '';
    return `
      <div class="timeline-item">
        <div class="t-dot ${dotCls}"></div>
        <div style="flex:1;min-width:0;">
          <div style="display:flex;justify-content:space-between;gap:8px;">
            <strong style="font-size:13.5px;">${esc(ev.title)}${reviewPill}</strong>
            <span class="num" style="font-size:11.5px;color:var(--ink-3);">${esc(ev.date)}</span>
          </div>
          <div style="font-size:12px;color:var(--ink-2);margin-top:2px;">${esc(ev.desc)}</div>
        </div>
      </div>
    `;
  }).join('');

  // Optional Cloud Sync Card
  let tokenNotice = '';
  if (syncCfg.enabled && syncCfg.tokenExpiresAt) {
    const left = daysBetween(todayISO(), syncCfg.tokenExpiresAt);
    if (left <= 14) {
      tokenNotice = `<div class="fee-alert" style="margin-top:8px;"><span>🔑</span><span>你的 GitHub 同步令牌还有 <strong>${Math.max(0, left)} 天</strong>到期，点下方设置即可按 3 步指引续期。</span></div>`;
    }
  }

  document.getElementById('cloudSyncCard').innerHTML = `
    <div class="card-title-row">
      <h2 class="card-title">跨设备加密同步与备份</h2>
      <span class="chip ${syncCfg.enabled ? 'chip-ok' : 'chip-soft'}">${syncCfg.enabled ? 'GitHub 加密同步已开' : '本机免配置已启用'}</span>
    </div>
    <p style="font-size:12.5px;color:var(--ink-2);margin:0 0 10px;line-height:1.65;">
      ${syncCfg.enabled
        ? `已连接私有库 <strong>${esc(syncCfg.repo)}</strong>。写入前自动核对云端 SHA 锁，多端离线记录按唯一编号自动无损合并。`
        : '所有数据存在本机，<strong>零注册也能一直正常用</strong>。需要手机和电脑看同一份数据时，再点下方开启免费 GitHub 私有库加密同步。'}
    </p>
    ${tokenNotice}
    <div class="btn-row">
      ${syncCfg.enabled ? `<button class="btn btn-primary btn-sm" id="btnRunSyncNow">☁️ 立即加密同步</button>` : ''}
      <button class="btn ${syncCfg.enabled ? 'btn-outline' : 'btn-primary'} btn-sm" id="btnOpenCloudCfg">⚙️ ${syncCfg.enabled ? '同步设置 / 续期' : '开启跨设备云同步（可选）'}</button>
      <button class="btn btn-outline btn-sm" id="btnExportJsonCard">导出备份 (.json)</button>
      <button class="btn btn-outline btn-sm" id="btnImportJsonCard">导入恢复</button>
    </div>
    <div style="margin-top:12px;padding-top:10px;border-top:1px dashed var(--border);display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;">
      <button class="btn-link" id="btnSwitchToQuickStart">重新 30 秒极速建账</button>
      <button class="btn-link" id="btnLoadDemoFromCharter">${vault.meta?.isDemo ? '清空示范，建真账本' : '切换看示范账本'}</button>
    </div>
  `;

  const runBtn = document.getElementById('btnRunSyncNow');
  if (runBtn) runBtn.onclick = () => runCloudSync();
  document.getElementById('btnOpenCloudCfg').onclick = () => openCloudSyncModal();
  document.getElementById('btnExportJsonCard').onclick = () => exportVaultJson();
  document.getElementById('btnImportJsonCard').onclick = () => document.getElementById('importJsonInput').click();
  document.getElementById('btnSwitchToQuickStart').onclick = () => showOnboarding();
  document.getElementById('btnLoadDemoFromCharter').onclick = () => {
    if (vault.meta?.isDemo) {
      clearVault();
      vault = null;
      showOnboarding();
    } else {
      openModal(`
        <div class="modal-head"><h3 class="modal-title">切换示范账本提示</h3><button class="close-btn" id="cClose">×</button></div>
        <p style="font-size:13px;color:var(--ink-2);">切换示范账本会覆盖当前本机数据，建议先点下面导出备份。</p>
        <div class="btn-row">
          <button class="btn btn-outline" id="cExp">先导出 .json 备份</button>
          <button class="btn btn-danger" id="cGo">确认切到示范账本</button>
        </div>
      `);
      document.getElementById('cClose').onclick = closeModal;
      document.getElementById('cExp').onclick = exportVaultJson;
      document.getElementById('cGo').onclick = () => {
        vault = createDemoVault();
        closeModal();
        persistAndRender();
        showToast('已切换为示范账本');
      };
    }
  };
}

// =========================================================================
// ACTIONS & MODALS
// =========================================================================
function oneTapExecuteRebalance(st) {
  const changes = {};
  const sells = st.actions.filter((a) => a.type === 'sell');
  const buys = st.actions.filter((a) => a.type === 'buy');
  const isDipBuy = buys.some((b) => b.direction === 'buy_core_dip');
  for (const a of sells) changes[a.code] = -a.shares;
  for (const a of buys) changes[a.code] = a.shares;

  vault.events.push({
    id: generateUUID('evt'),
    date: todayISO(),
    type: 'rebalance',
    direction: isDipBuy ? 'buy_core_dip' : 'take_profit',
    title: isDipBuy ? '一键执行低位补仓' : '一键执行落袋调仓',
    desc: `卖：${sells.map((s) => `${s.name} ${fmtMoney(s.amount)}`).join('、')} → 转入：${buys.map((b) => `${b.name} ${fmtMoney(b.amount)}`).join('、')}`,
    cashDelta: 0,
    changes,
    updatedAt: new Date().toISOString()
  });
  persistAndRender();
  showToast('1 秒记账完成！比例已实时拉回安全线');
}

function createTwoStepTransitPlan(st) {
  const sells = st.actions.filter((a) => a.type === 'sell');
  const buys = st.actions.filter((a) => a.type === 'buy');
  const totalSell = sells.reduce((s, a) => s + a.amount, 0);
  const soldChanges = {};
  const allChanges = {};
  for (const a of sells) { soldChanges[a.code] = -a.shares; allChanges[a.code] = -a.shares; }
  for (const a of buys) allChanges[a.code] = a.shares;

  vault.pendingPlans.unshift({
    id: generateUUID('plan'),
    title: `跨品种调仓（资金在途 ${fmtMoney(totalSell)}）`,
    summary: `已提交卖出 ${sells.map((s) => s.name).join('、')}，钱到账后补入 ${buys.map((b) => b.name).join('、')}`,
    createdAt: todayISO(),
    status: 'in_transit',
    transitAmount: totalSell,
    soldChanges,
    cashDelta: 0,
    changes: allChanges,
    actualAmount: totalSell,
    direction: buys.some((b) => b.direction === 'buy_core_dip') ? 'buy_core_dip' : 'take_profit'
  });
  persistAndRender();
  showToast('已挂入在途资金，赎回等待期总资产不会塌陷');
}

function finishPlan(planId) {
  const idx = vault.pendingPlans.findIndex((p) => p.id === planId);
  if (idx < 0) return;
  const p = vault.pendingPlans[idx];
  vault.events.push({
    id: generateUUID('evt'),
    date: todayISO(),
    type: p.status === 'in_transit' ? 'rebalance' : 'deposit_buy',
    direction: p.direction,
    title: p.title.replace('待办', '已完成').replace('（资金在途', '（已入账'),
    desc: p.summary,
    cashDelta: p.cashDelta || 0,
    changes: p.changes,
    updatedAt: new Date().toISOString()
  });
  vault.pendingPlans.splice(idx, 1);
  persistAndRender();
  showToast('1 秒入账成功！');
}

function openTweakPlanModal(planId) {
  const p = vault.pendingPlans.find((x) => x.id === planId);
  if (!p) return;
  openModal(`
    <div class="modal-head"><h3 class="modal-title">微调实际金额（可选）</h3><button class="close-btn" id="mClose">×</button></div>
    <p style="font-size:12.5px;color:var(--ink-2);margin:0 0 12px;">${esc(p.summary)}</p>
    <div class="field"><label>实际成交总额（元）</label><input class="input num" id="twAmt" type="number" value="${Math.round(p.actualAmount || 0)}"/></div>
    <div class="field"><label>备注（可不填）</label><input class="input" id="twNote" placeholder="例如：实际扣了 5 元手续费"/></div>
    <button class="btn btn-primary btn-block" id="twOk">确认入账</button>
  `);
  document.getElementById('mClose').onclick = closeModal;
  document.getElementById('twOk').onclick = () => {
    const note = (document.getElementById('twNote').value || '').trim();
    if (note) p.summary += `（备注：${note}）`;
    closeModal();
    finishPlan(planId);
  };
}

function cancelPlan(planId) {
  vault.pendingPlans = vault.pendingPlans.filter((x) => x.id !== planId);
  persistAndRender();
  showToast('已取消该待办');
}

// New Money Allocator
function openNewMoneyModal() {
  openModal(`
    <div class="modal-head"><h3 class="modal-title">新钱怎么分？</h3><button class="close-btn" id="mClose">×</button></div>
    <p style="font-size:12.5px;color:var(--ink-2);margin:0 0 12px;">优先补最缺的稳健钱和宽基基金（默认不自动买个股），场内 ETF 自动按 100 股整数倍凑单。</p>
    <div class="field">
      <label>准备新投多少钱？（元）</label>
      <input class="input num" id="nmInput" type="number" value="10000" min="100" step="500" />
    </div>
    <div id="nmPreview"></div>
  `);
  document.getElementById('mClose').onclick = closeModal;
  const input = document.getElementById('nmInput');
  const update = () => {
    const amt = Math.max(0, Number(input.value || 0));
    if (amt < 100) {
      document.getElementById('nmPreview').innerHTML = '<div style="font-size:12px;color:var(--ink-3);">请输入不少于 ¥100 的金额</div>';
      return;
    }
    const alloc = allocateNewMoney(vault, amt);
    const rows = alloc.lines.map((l) => `
      <div class="order-row">
        <div>
          <span class="tag-buy">${esc(l.tag)}</span> <strong style="margin-left:4px;">${esc(l.name)}</strong>
          ${l.lot === 100 ? '<div style="font-size:11px;color:var(--ink-3);">已按 100 股整数倍取整</div>' : ''}
        </div>
        <div class="num" style="text-align:right;font-weight:700;">
          ${l.lot === 100 ? `${l.shares} 股` : fmtMoney(l.amount)}
          ${l.lot === 100 ? `<div style="font-size:11px;color:var(--ink-3);">约 ${fmtMoney(l.amount)}</div>` : ''}
        </div>
      </div>
    `).join('');

    document.getElementById('nmPreview').innerHTML = `
      <div class="order-box">${rows}</div>
      <div style="font-size:12px;color:var(--ink-2);margin-bottom:13px;">
        买完后比例：稳健 <strong class="num">${alloc.afterPct.ballast.toFixed(1)}%</strong> ·
        宽基 <strong class="num">${alloc.afterPct.core.toFixed(1)}%</strong> ·
        个股 <strong class="num">${alloc.afterPct.satellite.toFixed(1)}%</strong>
      </div>
      <div class="btn-row">
        <button class="btn btn-primary" style="flex:1;" id="btnNmNow">我已买完，1 秒入账</button>
        <button class="btn btn-outline" id="btnNmPlan">先存待办</button>
      </div>
    `;

    const buildChanges = () => {
      const ch = {};
      const parts = [];
      for (const l of alloc.lines) {
        ch[l.code] = (ch[l.code] || 0) + l.shares;
        parts.push(l.lot === 100 ? `${l.name} ${l.shares}股` : `${l.name} ${fmtMoney(l.amount)}`);
      }
      return { ch, parts };
    };

    document.getElementById('btnNmNow').onclick = () => {
      const { ch, parts } = buildChanges();
      vault.events.push({
        id: generateUUID('evt'),
        date: todayISO(),
        type: 'deposit_buy',
        title: `新钱投入 +${fmtMoney(amt)}`,
        desc: `按建议买入：${parts.join(' + ')}`,
        cashDelta: amt,
        changes: ch,
        updatedAt: new Date().toISOString()
      });
      closeModal();
      persistAndRender();
      showToast('1 秒入账完成！新比例和本金已更新');
    };

    document.getElementById('btnNmPlan').onclick = () => {
      const { ch, parts } = buildChanges();
      vault.pendingPlans.unshift({
        id: generateUUID('plan'),
        title: `新钱买入待办（+${fmtMoney(amt)}）`,
        summary: `计划买入：${parts.join(' + ')}`,
        createdAt: todayISO(),
        status: 'pending',
        cashDelta: amt,
        changes: ch,
        actualAmount: amt
      });
      closeModal();
      persistAndRender();
      showToast('已存入首页待办');
    };
  };
  input.oninput = update;
  update();
}

// Add New Asset with Live 6-Digit Tencent Lookup + Amount -> Auto Shares!
function openAddAssetModal() {
  let lookedUp = null;
  openModal(`
    <div class="modal-head"><h3 class="modal-title">记一只新标的（填金额自动算份额）</h3><button class="close-btn" id="mClose">×</button></div>
    <p style="font-size:12px;color:var(--ink-2);margin:0 0 11px;">输入 6 位代码可自动查实时名称与价格；直接填当前市值，系统自动反推份额，不用抄小数点。</p>
    <div class="field">
      <label>放进哪个篮子？</label>
      <select class="input" id="aaBucket">
        <option value="core">2. 核心宽基底仓（宽基 ETF / 指数基金）</option>
        <option value="ballast">1. 稳健压舱石（纯债 / 货基 / 纯固收银行理财）</option>
        <option value="satellite">3. 卫星个股池（单只 A 股股票）</option>
      </select>
    </div>
    <div class="field">
      <label>6 位代码或自定义名称（如 510880 / 000333 / 招行纯固收理财）</label>
      <div style="display:flex;gap:7px;">
        <input class="input" id="aaCode" placeholder="输入 6 位代码点查询，或直接写理财名" />
        <button class="btn btn-outline btn-sm" id="btnLookup" style="white-space:nowrap;">查行情</button>
      </div>
      <div id="aaLookupInfo" style="font-size:11.5px;color:var(--ok);margin-top:4px;"></div>
    </div>
    <div class="kpi-grid" style="margin-bottom:11px;">
      <div class="field" style="margin:0;"><label>当前总市值（元）</label><input class="input num" id="aaAmt" type="number" value="15000"/></div>
      <div class="field" style="margin:0;"><label>历史参考成本价（选填）</label><input class="input num" id="aaRefCost" type="number" step="0.001" placeholder="可不填"/></div>
    </div>
    <div class="field hidden" id="aaStockRuleField">
      <label>给这只股票留条底线（1 秒点选，也可不填直接保存）</label>
      <input class="input" id="aaFalsify" placeholder="点下方快捷底线，或留空以后再补"/>
      <div class="quick-tags">
        <button type="button" class="q-tag">跌超 25% 必须复核基本面</button>
        <button type="button" class="q-tag">连续两季利润下滑就清仓</button>
        <button type="button" class="q-tag">股息率低于 3% 换回宽基</button>
      </div>
    </div>
    <button class="btn btn-primary btn-block" id="btnAaSubmit">确认添加（自动反推份额）</button>
  `);

  document.getElementById('mClose').onclick = closeModal;
  const bucketEl = document.getElementById('aaBucket');
  const stockRuleField = document.getElementById('aaStockRuleField');
  bucketEl.onchange = () => stockRuleField.classList.toggle('hidden', bucketEl.value !== 'satellite');

  document.querySelectorAll('#aaStockRuleField .q-tag').forEach((tag) => {
    tag.onclick = () => {
      document.getElementById('aaFalsify').value = tag.textContent;
      document.querySelectorAll('#aaStockRuleField .q-tag').forEach((t) => t.classList.remove('picked'));
      tag.classList.add('picked');
    };
  });

  document.getElementById('btnLookup').onclick = async () => {
    const raw = (document.getElementById('aaCode').value || '').trim();
    const infoEl = document.getElementById('aaLookupInfo');
    if (!/^\d{6}$/.test(raw)) {
      infoEl.style.color = 'var(--ink-3)';
      infoEl.textContent = '非 6 位代码将按手动余额型理财录入';
      return;
    }
    infoEl.style.color = 'var(--ink-2)';
    infoEl.textContent = '正在直连腾讯查询...';
    const found = await lookupSecurityByCode(raw, bucketEl.value);
    if (found) {
      lookedUp = found;
      infoEl.style.color = 'var(--ok)';
      infoEl.textContent = `已匹配：${found.name} · 最新价 ${found.price}（今日 ${found.dayPct >= 0 ? '+' : ''}${found.dayPct}%）`;
    } else {
      lookedUp = null;
      infoEl.style.color = 'var(--warn)';
      infoEl.textContent = '未查到公开行情，将按手动余额型资产保存';
    }
  };

  document.getElementById('btnAaSubmit').onclick = async () => {
    const bucket = bucketEl.value;
    const rawInput = (document.getElementById('aaCode').value || '').trim();
    const amt = Math.max(0, Number(document.getElementById('aaAmt').value || 0));
    if (!rawInput || amt <= 0) { showToast('请填写名称/代码和当前金额'); return; }

    // Auto-lookup if user typed a 6-digit code without clicking "查行情"
    if (/^\d{6}$/.test(rawInput) && (!lookedUp || lookedUp.code !== rawInput)) {
      lookedUp = await lookupSecurityByCode(rawInput, bucket);
    }

    const isLive = Boolean(lookedUp);
    const code = isLive ? lookedUp.code : `m_${Date.now().toString().slice(-5)}`;
    const price = isLive ? lookedUp.price : 1;
    const kind = isLive ? (bucket === 'satellite' && lookedUp.kind !== 'fund' ? 'stock' : lookedUp.kind) : 'manual';
    const lot = kind === 'stock' || kind === 'etf' ? 100 : 1;
    const shares = lot === 100 ? Math.max(100, Math.round(amt / price / 100) * 100) : Math.round((amt / price) * 100) / 100;
    const refCostInput = Number(document.getElementById('aaRefCost').value || 0);
    const falsify = (document.getElementById('aaFalsify')?.value || '').trim();

    vault.assets[code] = {
      code,
      name: isLive ? lookedUp.name : rawInput,
      bucket,
      kind,
      lot,
      price,
      dayPct: isLive ? lookedUp.dayPct : 0,
      refCost: refCostInput > 0 ? refCostInput : price,
      updatedAt: isLive ? lookedUp.updatedAt || todayISO() : `${todayISO()} 手动`,
      source: isLive ? lookedUp.source : '手动更新',
      isBroad: bucket === 'core',
      falsify: falsify || undefined
    };

    vault.events.push({
      id: generateUUID('evt'),
      date: todayISO(),
      type: 'deposit_buy',
      title: `新增持仓 · ${vault.assets[code].name}（${fmtMoney(shares * price)}）`,
      desc: isLive ? `按现价 ${price} 自动反推 ${shares}${lot === 100 ? '股' : '份'}` : `手动登记余额 ${fmtMoney(amt)}`,
      cashDelta: shares * price,
      changes: { [code]: shares },
      updatedAt: new Date().toISOString()
    });

    closeModal();
    persistAndRender();
    showToast(`已添加 ${vault.assets[code].name}`);
  };
}

function openEditAssetModal(code) {
  const st = computeDerivedState(vault);
  const cur = st.items.find((x) => x.code === code);
  if (!cur) return;
  openModal(`
    <div class="modal-head"><h3 class="modal-title">调整余额 · ${esc(cur.name)}</h3><button class="close-btn" id="mClose">×</button></div>
    <p style="font-size:12px;color:var(--ink-2);margin:0 0 11px;">填你在券商/支付宝/银行 App 看到的真实当前金额（填 0 即清空这只标的），系统自动写入校准记录。</p>
    <div class="field"><label>当前真实总金额（元）</label><input class="input num" id="eaAmt" type="number" value="${Math.round(cur.value)}"/></div>
    <div class="field">
      <label>这次变动属于？</label>
      <select class="input" id="eaKind">
        <option value="calibrate">对账校准 / 利息收益变动（不改投入本金）</option>
        <option value="external">我新充了钱 / 提现取走了钱（计入本金变动）</option>
      </select>
    </div>
    <button class="btn btn-primary btn-block" id="eaOk">保存更新</button>
  `);
  document.getElementById('mClose').onclick = closeModal;
  document.getElementById('eaOk').onclick = () => {
    const targetVal = Math.max(0, Number(document.getElementById('eaAmt').value || 0));
    const diffVal = targetVal - cur.value;
    if (Math.abs(diffVal) < 0.5) { closeModal(); return; }
    const deltaShares = diffVal / Math.max(0.0001, cur.price);
    const isExt = document.getElementById('eaKind').value === 'external';
    vault.events.push({
      id: generateUUID('evt'),
      date: todayISO(),
      type: isExt ? 'deposit_buy' : 'calibrate',
      title: `${isExt ? '资金调整' : '校准更新'} · ${cur.name}`,
      desc: `余额更新为 ${fmtMoney(targetVal)}（变动 ${diffVal >= 0 ? '+' : '-'}${fmtMoney(Math.abs(diffVal))}）`,
      cashDelta: isExt ? diffVal : 0,
      changes: { [code]: deltaShares },
      updatedAt: new Date().toISOString()
    });
    if (cur.kind === 'manual') vault.assets[code].updatedAt = `${todayISO()} 手动`;
    closeModal();
    persistAndRender();
    showToast('已更新持仓');
  };
}

function openStockReviewModal(code) {
  const it = vault.assets[code];
  if (!it) return;
  openModal(`
    <div class="modal-head"><h3 class="modal-title">${esc(it.name)} · 当初定的底线</h3><button class="close-btn" id="mClose">×</button></div>
    <div style="background:var(--warn-bg);border:1px solid var(--warn-border);border-radius:12px;padding:11px 12px;font-size:12.5px;color:#784500;margin-bottom:12px;">
      系统绝不会自动催你抄底下跌的个股。先对照你清醒时定下的底线，再决定留还是走：
    </div>
    <div class="field">
      <label>证伪清仓底线（可直接补充修改）</label>
      <textarea id="srFalsify" rows="3">${esc(it.falsify || '')}</textarea>
    </div>
    <div class="btn-row">
      <button class="btn btn-primary" style="flex:1;" id="srSave">保存底线 · 暂不盲目加仓</button>
      <button class="btn btn-outline" id="srClose">关闭</button>
    </div>
  `);
  document.getElementById('mClose').onclick = closeModal;
  document.getElementById('srClose').onclick = closeModal;
  document.getElementById('srSave').onclick = () => {
    vault.assets[code].falsify = (document.getElementById('srFalsify').value || '').trim();
    closeModal();
    persistAndRender();
    showToast('已保存个股底线条件');
  };
}

function openReconcileModal() {
  const st = computeDerivedState(vault);
  openModal(`
    <div class="modal-head"><h3 class="modal-title">一键对账校准</h3><button class="close-btn" id="mClose">×</button></div>
    <p style="font-size:12.5px;color:var(--ink-2);margin:0 0 11px;">把各平台看到的投资池真实总金额填进来，差额自动平掉，不用逐笔翻旧账。</p>
    <div class="field"><label>当前账面投资总额</label><input class="input num" value="${fmtMoney(st.totalInvest)}" disabled/></div>
    <div class="field"><label>各平台实际合计金额（元）</label><input class="input num" id="rcReal" type="number" value="${Math.round(st.totalInvest)}"/></div>
    <div id="rcDiff" style="background:var(--surface-tint);border:1px solid var(--border);border-radius:10px;padding:10px 12px;font-size:12.5px;margin-bottom:13px;"></div>
    <button class="btn btn-primary btn-block" id="rcOk">1 秒对齐账目</button>
  `);
  document.getElementById('mClose').onclick = closeModal;
  const inp = document.getElementById('rcReal');
  const upd = () => {
    const diff = Number(inp.value || 0) - st.totalInvest;
    document.getElementById('rcDiff').innerHTML = `账面与实际差额：<strong class="num ${diff >= 0 ? 'pos' : 'neg'}">${diff >= 0 ? '+' : '-'}${fmtMoney(Math.abs(diff))}</strong>（记入校准波动，不污染本金）`;
  };
  inp.oninput = upd;
  upd();
  document.getElementById('rcOk').onclick = () => {
    const real = Number(inp.value || 0);
    const diff = real - st.totalInvest;
    if (Math.abs(diff) < 1) { closeModal(); showToast('账面与实际一致，无需校准'); return; }
    if (!vault.assets.cash) {
      vault.assets.cash = { code: 'cash', name: '账户待投资现金', bucket: 'ballast', kind: 'manual', lot: 1, price: 1, dayPct: 0, refCost: 1, updatedAt: '实时', source: '内部现金袋' };
    }
    vault.events.push({
      id: generateUUID('evt'),
      date: todayISO(),
      type: 'calibrate',
      title: `一键对账校准 ${diff >= 0 ? '+' : '-'}${fmtMoney(Math.abs(diff))}`,
      desc: `与真实平台总额 ${fmtMoney(real)} 对齐`,
      cashDelta: 0,
      changes: { cash: diff },
      updatedAt: new Date().toISOString()
    });
    closeModal();
    persistAndRender();
    showToast('账目已与真实平台完全对齐');
  };
}

function openDividendModal() {
  openModal(`
    <div class="modal-head"><h3 class="modal-title">记一笔现金分红</h3><button class="close-btn" id="mClose">×</button></div>
    <p style="font-size:12.5px;color:var(--ink-2);margin:0 0 11px;">分红钱记入「待投资现金」，<strong>算你赚到的收益、不算新充本金</strong>，防止除权日账面误报亏损。</p>
    <div class="field"><label>哪只发的分红？</label><input class="input" id="dvName" placeholder="例如 招商银行 / 沪深300ETF"/></div>
    <div class="field"><label>实际到账金额（元）</label><input class="input num" id="dvAmt" type="number" value="500"/></div>
    <button class="btn btn-primary btn-block" id="dvOk">1 秒记入收益</button>
  `);
  document.getElementById('mClose').onclick = closeModal;
  document.getElementById('dvOk').onclick = () => {
    const name = (document.getElementById('dvName').value || '').trim() || '持仓标的';
    const amt = Math.max(0, Number(document.getElementById('dvAmt').value || 0));
    if (!amt) return;
    if (!vault.assets.cash) {
      vault.assets.cash = { code: 'cash', name: '账户待投资现金', bucket: 'ballast', kind: 'manual', lot: 1, price: 1, dayPct: 0, refCost: 1, updatedAt: '实时', source: '内部现金袋' };
    }
    vault.events.push({
      id: generateUUID('evt'),
      date: todayISO(),
      type: 'dividend',
      title: `收到现金分红 +${fmtMoney(amt)}`,
      desc: `${name} 分红打入待投资现金（计为内部收益）`,
      cashDelta: 0,
      changes: { cash: amt },
      updatedAt: new Date().toISOString()
    });
    closeModal();
    persistAndRender();
    showToast(`已记录现金分红 +${fmtMoney(amt)}`);
  };
}

function openBucket0Modal(editIdx) {
  const existing = editIdx >= 0 ? vault.bucket0[editIdx] : { name: '', note: '', amount: 50000 };
  openModal(`
    <div class="modal-head"><h3 class="modal-title">${editIdx >= 0 ? '修改' : '新增'} 0 号隔离备用金</h3><button class="close-btn" id="mClose">×</button></div>
    <div class="field"><label>用途名称</label><input class="input" id="b0Name" value="${esc(existing.name)}" placeholder="如 家庭 6 个月应急金 / 2027年还贷"/></div>
    <div class="field"><label>备注与预计使用时间</label><input class="input" id="b0Note" value="${esc(existing.note)}" placeholder="如 随时可取 · 货基"/></div>
    <div class="field"><label>金额（元，填 0 删除）</label><input class="input num" id="b0Amt" type="number" value="${existing.amount}"/></div>
    <button class="btn btn-primary btn-block" id="b0Ok">保存</button>
  `);
  document.getElementById('mClose').onclick = closeModal;
  document.getElementById('b0Ok').onclick = () => {
    const name = (document.getElementById('b0Name').value || '').trim() || '备用金';
    const note = (document.getElementById('b0Note').value || '').trim();
    const amount = Math.max(0, Number(document.getElementById('b0Amt').value || 0));
    vault.bucket0 = vault.bucket0 || [];
    if (editIdx >= 0) {
      if (amount === 0) vault.bucket0.splice(editIdx, 1);
      else vault.bucket0[editIdx] = { ...existing, name, note, amount };
    } else if (amount > 0) {
      vault.bucket0.push({ id: generateUUID('b0'), name, note, amount });
    }
    closeModal();
    persistAndRender();
    showToast('已更新 0 号隔离备用金');
  };
}

function openEditCharterModal(targetPresetId) {
  const p = targetPresetId ? PRESETS[targetPresetId] : PRESETS[vault.charter.presetId] || PRESETS.balanced;
  openModal(`
    <div class="modal-head"><h3 class="modal-title">调整配置规矩</h3><button class="close-btn" id="mClose">×</button></div>
    <div class="kpi-grid" style="grid-template-columns:repeat(3,1fr);margin-bottom:12px;">
      <div class="field" style="margin:0;"><label>稳健 %</label><input class="input num" id="chB" type="number" value="${p.targets.ballast}"/></div>
      <div class="field" style="margin:0;"><label>宽基 %</label><input class="input num" id="chC" type="number" value="${p.targets.core}"/></div>
      <div class="field" style="margin:0;"><label>个股上限 %</label><input class="input num" id="chS" type="number" value="${p.targets.satellite}"/></div>
    </div>
    <div class="field">
      <label>为什么改规矩？（点选或写一句，防大涨大跌冲动改）</label>
      <input class="input" id="chReason" placeholder="点下方快捷理由或自己写一句"/>
      <div class="quick-tags">
        <button type="button" class="q-tag">收入变化，调整风险承受度</button>
        <button type="button" class="q-tag">减少个股折腾，多放宽基</button>
      </div>
    </div>
    <button class="btn btn-primary btn-block" id="chOk">保存新规矩</button>
  `);
  document.getElementById('mClose').onclick = closeModal;
  document.querySelectorAll('#modalContent .q-tag').forEach((t) => (t.onclick = () => (document.getElementById('chReason').value = t.textContent)));
  document.getElementById('chOk').onclick = () => {
    const b = Number(document.getElementById('chB').value);
    const c = Number(document.getElementById('chC').value);
    const s = Number(document.getElementById('chS').value);
    const reason = (document.getElementById('chReason').value || '').trim();
    if (b + c + s !== 100) { showToast('三个比例加起来必须等于 100%'); return; }
    if (!reason) { showToast('请点选或填一句修改理由'); return; }
    const nextVer = 'v1.' + ((vault.charter.history?.length || 0) + 1);
    vault.charter.currentVersion = nextVer;
    vault.charter.presetId = p.id;
    vault.charter.targets = { ballast: b, core: c, satellite: s };
    vault.charter.history = vault.charter.history || [];
    vault.charter.history.unshift({ ver: nextVer, date: todayISO(), reason: `${b}/${c}/${s} — ${reason}` });
    closeModal();
    persistAndRender();
    showToast(`已切换至新规矩 ${nextVer}`);
  };
}

// =========================================================================
// LIVE QUOTES REFRESH (Zero-Proxy Tencent Primary + Eastmoney Backup + Snapshot)
// =========================================================================
async function refreshLiveQuotes(silent = false) {
  if (!vault) return;
  if (!silent) showToast('正在直连国内行情接口刷新...');
  const { quotes, usedFallback } = await fetchBatchQuotes(Object.values(vault.assets || {}), true);
  let updated = 0;

  for (const [code, asset] of Object.entries(vault.assets || {})) {
    const q = quotes[code];
    if (q && q.price > 0) {
      asset.price = q.price;
      asset.dayPct = q.dayPct;
      asset.updatedAt = q.updatedAt || todayISO();
      asset.source = q.source;
      updated++;
    }
  }

  // Update benchmark NAV (110020 0-dividend equity + 003376 pure bond compounded)
  const st = computeDerivedState(vault);
  const qEq = quotes['110020'];
  const qBd = quotes['003376'];
  let benchNav = st.twr.benchNav || 1.0;

  if (qEq && qBd && vault.meta?.benchInit?.eq110020 && vault.meta?.benchInit?.bd003376) {
    const eqW = (vault.charter.targets.core + vault.charter.targets.satellite) / 100;
    const bdW = vault.charter.targets.ballast / 100;
    const eqRatio = qEq.price / vault.meta.benchInit.eq110020;
    const bdRatio = qBd.price / vault.meta.benchInit.bd003376;
    benchNav = eqW * eqRatio + bdW * bdRatio;
  }

  // Save/update today's valuation snapshot so TWR curve stays continuous
  const today = todayISO();
  vault.snapshots = vault.snapshots || [];
  const snapIdx = vault.snapshots.findIndex((s) => s.date === today);
  const newSnap = { date: today, totalValue: st.totalInvest, benchNav };
  if (snapIdx >= 0) vault.snapshots[snapIdx] = newSnap;
  else vault.snapshots.push(newSnap);

  persistAndRender();

  const now = new Date().toTimeString().slice(0, 8);
  if (updated > 0) {
    const srcText = usedFallback ? '腾讯/东财直连' : '腾讯直连';
    document.getElementById('desktopQuoteStamp').textContent = `${srcText}已刷新 ${updated} 只标的（${now}） · 零云函数中转`;
    document.getElementById('mobileQuoteStamp').textContent = `${srcText} · ${now}`;
    document.getElementById('quoteStatusSide').textContent = `行情：${srcText} (${now})`;
    if (!silent) showToast(`刷新成功！已更新 ${updated} 只标的实盘价格与今日盈亏`);
  } else if (!silent) {
    showToast('当前离线或暂无联网标的，已自动展示本地缓存净值');
  }
}

// =========================================================================
// OPTIONAL GITHUB PRIVATE REPO ENCRYPTED SYNC + CONFLICT RESOLUTION
// =========================================================================
function openCloudSyncModal(pullOnlyMode = false) {
  const defaultRepo = syncCfg.repo || 'HuangJun722/asset-pilot-vault';
  openModal(`
    <div class="modal-head"><h3 class="modal-title">${pullOnlyMode ? '从 GitHub 云端直接拉取账本' : 'GitHub 私有库加密同步'}</h3><button class="close-btn" id="mClose">×</button></div>
    <p style="font-size:12.5px;color:var(--ink-2);margin:0 0 10px;line-height:1.6;">
      数据先在你手机/电脑本地 <strong>AES-256-GCM 加密</strong>，再存进你的私有仓库 <code>${esc(defaultRepo)}</code>（别人完全看不懂）。<br/>
      <strong>安全提示</strong>：主密码请存进手机 <strong>iCloud 钥匙串 / 系统密码本</strong> 并留线下纸质备份，<strong>切勿明文存网盘</strong>。
    </p>
    <div style="background:var(--surface-tint);border:1px solid var(--border);border-radius:11px;padding:9px 11px;font-size:12px;color:var(--ink-2);margin-bottom:11px;line-height:1.65;">
      <strong>3 步拿到专用令牌（1 分钟，仅授权这 1 个私有库）：</strong><br/>
      1. 点此直达 <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener" style="color:var(--brand);font-weight:700;">GitHub 生成令牌页 ↗</a>，有效期选 <strong>1 年</strong>；<br/>
      2. Repository access 选 <strong>Only select repositories → asset-pilot-vault</strong>；<br/>
      3. Repository permissions 里的 <strong>Contents</strong> 改为 <strong>Read and write</strong>，点 Generate 复制粘贴到下方即可。
    </div>
    <div class="field"><label>你的 GitHub 私有仓库</label><input class="input" id="csRepo" value="${esc(defaultRepo)}" placeholder="HuangJun722/asset-pilot-vault"/></div>
    <div class="field"><label>Fine-grained Token（仅授权该私有库 Contents 读写）</label><input class="input" id="csToken" type="password" value="${esc(syncCfg.token)}" placeholder="github_pat_..."/></div>
    <div class="field"><label>令牌到期日期（提前 14 天在设置角标温和提醒）</label><input class="input" id="csExp" type="date" value="${esc(syncCfg.tokenExpiresAt || '')}"/></div>
    <div class="field"><label>本地加密主密码（手机和电脑填同一个，忘掉无法找回）</label><input class="input" id="csPwd" type="password" value="${esc(cachedSessionPassword)}" placeholder="至少 4 位字符"/></div>
    <div class="btn-row">
      <button class="btn btn-primary" style="flex:1;" id="csPullOnly">☁️ 仅从云端拉取覆盖本机（新设备推荐）</button>
    </div>
    <div class="btn-row" style="margin-top:8px;">
      ${pullOnlyMode ? '' : '<button class="btn btn-outline" style="flex:1;" id="csSaveSync">双向合并并推送到云端</button>'}
      ${syncCfg.enabled && !pullOnlyMode ? '<button class="btn btn-ghost" id="csDisable">关闭同步</button>' : ''}
    </div>
  `);
  document.getElementById('mClose').onclick = closeModal;
  const disBtn = document.getElementById('csDisable');
  if (disBtn) {
    disBtn.onclick = () => {
      syncCfg = { enabled: false, repo: '', token: '', sha: null, tokenExpiresAt: '' };
      saveSyncConfig(syncCfg);
      closeModal();
      renderAll();
      showToast('已切回纯本机模式，本地数据完整保留');
    };
  }

  const readFormAndSave = () => {
    const repo = (document.getElementById('csRepo').value || '').trim();
    const token = (document.getElementById('csToken').value || '').trim();
    const exp = document.getElementById('csExp').value || '';
    const pwd = document.getElementById('csPwd').value || '';
    if (!repo || !token || pwd.length < 4) {
      showToast('请填全仓库名、Token 和至少 4 位主密码');
      return null;
    }
    syncCfg = { ...syncCfg, enabled: true, repo, token, tokenExpiresAt: exp };
    saveSyncConfig(syncCfg);
    cachedSessionPassword = pwd;
    return { repo, token, pwd };
  };

  document.getElementById('csPullOnly').onclick = async () => {
    const cfg = readFormAndSave();
    if (!cfg) return;
    closeModal();
    await runPullOnlyCloudSync();
  };

  const saveSyncBtn = document.getElementById('csSaveSync');
  if (saveSyncBtn) {
    saveSyncBtn.onclick = async () => {
      const cfg = readFormAndSave();
      if (!cfg) return;
      closeModal();
      await runCloudSync();
    };
  }
}

async function runPullOnlyCloudSync() {
  showToast('正在从云端解密拉取账本（覆盖本机，绝不污染云端）...');
  try {
    const res = await githubPullVault({
      repo: syncCfg.repo,
      token: syncCfg.token,
      password: cachedSessionPassword
    });
    if (!res.exists || !res.vault) {
      showToast('云端还没有账本文件，请先在电脑端点击「双向合并并推送」上传一次');
      return;
    }
    vault = res.vault;
    syncCfg.sha = res.sha;
    saveSyncConfig(syncCfg);
    saveVault(vault);
    enterApp();
    refreshLiveQuotes(true);
    showToast('拉取成功！已用云端真实账本完整覆盖本机');
  } catch (err) {
    showToast(`拉取失败：${err.message}`);
  }
}

async function runCloudSync() {
  if (!syncCfg.enabled || !syncCfg.repo || !syncCfg.token) return openCloudSyncModal();
  if (!cachedSessionPassword) {
    openModal(`
      <div class="modal-head"><h3 class="modal-title">输入主密码解锁云同步</h3><button class="close-btn" id="mClose">×</button></div>
      <div class="field"><label>本地加密主密码</label><input class="input" id="unlockPwd" type="password" placeholder="输入主密码"/></div>
      <button class="btn btn-primary btn-block" id="unlockOk">解锁并同步</button>
    `);
    document.getElementById('mClose').onclick = closeModal;
    document.getElementById('unlockOk').onclick = () => {
      cachedSessionPassword = document.getElementById('unlockPwd').value || '';
      closeModal();
      if (cachedSessionPassword) runCloudSync();
    };
    return;
  }

  showToast('正在加密同步并校验云端 SHA 锁...');
  try {
    const res = await syncWithGitHub({
      repo: syncCfg.repo,
      token: syncCfg.token,
      password: cachedSessionPassword,
      localVault: vault
    });

    if (res.status === 'different_vault') {
      openDifferentVaultModal(res.differentVault, res.sha);
      return;
    }

    if (res.status === 'needs_resolution') {
      openConflictModal(res.vault, res.conflicts, res.sha);
      return;
    }

    vault = res.vault;
    syncCfg.sha = res.sha;
    saveSyncConfig(syncCfg);
    saveVault(vault);
    enterApp();
    if (res.status === 'pulled' || res.status === 'pulled_over_demo') {
      refreshLiveQuotes(true);
      showToast('已用云端真实账本替换本机示范数据！');
    } else {
      showToast(res.status === 'created' ? '首次加密上传成功！' : '同步成功！多端事件已无损对齐');
    }
  } catch (err) {
    showToast(`同步失败：${err.message}`);
  }
}

function openDifferentVaultModal(diff, remoteSha) {
  const localSt = computeDerivedState(diff.local);
  const remoteSt = computeDerivedState(diff.remote);
  openModal(`
    <div class="modal-head"><h3 class="modal-title">检测到本机与云端是两套不同账本</h3><button class="close-btn" id="mClose">×</button></div>
    <p style="font-size:12.5px;color:var(--ink-2);margin:0 0 12px;">
      为防止把两套账本拼成“缝合怪”，系统已暂停自动合并。请选择以哪一份为准：
    </p>
    <div class="order-box">
      <div style="margin-bottom:8px;"><strong>云端账本：</strong>建账 ${esc(diff.remote.meta?.startDate)} · ${Object.keys(diff.remote.assets || {}).length} 只标的 · 约 <strong>${fmtMoney(remoteSt.totalInvest)}</strong></div>
      <div><strong>本机账本：</strong>建账 ${esc(diff.local.meta?.startDate)} · ${Object.keys(diff.local.assets || {}).length} 只标的 · 约 <strong>${fmtMoney(localSt.totalInvest)}</strong></div>
    </div>
    <div class="btn-row">
      <button class="btn btn-primary" style="flex:1;" id="dvUseRemote">以云端为准（新设备推荐）</button>
      <button class="btn btn-outline" style="flex:1;" id="dvUseLocal">以本机覆盖云端</button>
    </div>
  `);
  document.getElementById('mClose').onclick = closeModal;
  document.getElementById('dvUseRemote').onclick = () => {
    vault = diff.remote;
    syncCfg.sha = remoteSha;
    saveSyncConfig(syncCfg);
    saveVault(vault);
    closeModal();
    enterApp();
    refreshLiveQuotes(true);
    showToast('已切换到云端账本！');
  };
  document.getElementById('dvUseLocal').onclick = async () => {
    closeModal();
    showToast('正在用本机账本加密覆盖云端...');
    try {
      const pushed = await githubPushVault({
        repo: syncCfg.repo,
        token: syncCfg.token,
        password: cachedSessionPassword,
        vault: diff.local,
        expectedSha: remoteSha
      });
      if (!pushed.ok) { showToast('云端刚刚变化，请重试'); return; }
      syncCfg.sha = pushed.sha;
      saveSyncConfig(syncCfg);
      showToast('已用本机账本覆盖云端！');
    } catch (err) {
      showToast(`覆盖失败：${err.message}`);
    }
  };
}

function openConflictModal(mergedVault, conflicts, remoteSha) {
  const c = conflicts[0];
  openModal(`
    <div class="modal-head"><h3 class="modal-title">发现同一条记录在两端都被改过</h3><button class="close-btn" id="mClose">×</button></div>
    <p style="font-size:12.5px;color:var(--ink-2);margin:0 0 12px;">其余新增记录已自动无损合并，只有下面这一条请你二选一（被舍弃那版仍留在 Git 历史里可找回）：</p>
    <div class="order-box">
      <div style="margin-bottom:8px;"><strong>本机这版：</strong>${esc(c.local.title)} — ${esc(c.local.desc)}</div>
      <div><strong>云端那版：</strong>${esc(c.remote.title)} — ${esc(c.remote.desc)}</div>
    </div>
    <div class="btn-row">
      <button class="btn btn-primary" style="flex:1;" id="pickLocal">保留本机这版</button>
      <button class="btn btn-outline" style="flex:1;" id="pickRemote">保留云端那版</button>
    </div>
  `);
  document.getElementById('mClose').onclick = closeModal;
  const finish = async (chosen) => {
    const idx = mergedVault.events.findIndex((e) => e.id === c.id);
    if (idx >= 0) mergedVault.events[idx] = chosen;
    closeModal();
    try {
      const pushed = await githubPushVault({
        repo: syncCfg.repo,
        token: syncCfg.token,
        password: cachedSessionPassword,
        vault: mergedVault,
        expectedSha: remoteSha
      });
      if (!pushed.ok) { showToast('云端又更新了，请重新点一次同步'); return; }
      vault = mergedVault;
      syncCfg.sha = pushed.sha;
      saveSyncConfig(syncCfg);
      persistAndRender();
      showToast('冲突已解决并完成加密同步！');
    } catch (err) {
      showToast(`提交失败：${err.message}`);
    }
  };
  document.getElementById('pickLocal').onclick = () => finish(c.local);
  document.getElementById('pickRemote').onclick = () => finish(c.remote);
}

// =========================================================================
// BACKUP EXPORT / IMPORT
// =========================================================================
function downloadFile(name, content, mime) {
  const blob = new Blob([content], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

function exportVaultJson() {
  downloadFile(`资产驾驶舱_备份_${todayISO()}.json`, JSON.stringify(vault, null, 2), 'application/json');
  showToast('已导出单文件备份（请妥善离线保存，切勿明文存网盘）');
}

function exportEventsCsv() {
  const rows = [['日期', '类型', '标题', '外部本金变动', '说明']];
  for (const e of (vault.events || []).filter((x) => !x.deleted)) {
    rows.push([e.date, e.type, e.title, e.cashDelta || 0, (e.desc || '').replace(/,/g, '，')]);
  }
  downloadFile(`资产驾驶舱_流水_${todayISO()}.csv`, '\uFEFF' + rows.map((r) => r.join(',')).join('\n'), 'text/csv;charset=utf-8');
  showToast('已导出 CSV 流水表');
}

// =========================================================================
// NAVIGATION & BOOTSTRAP
// =========================================================================
function switchTab(tab) {
  currentTab = tab;
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
  document.getElementById('panel-' + tab).classList.add('active');
  document.querySelectorAll('.nav-item, .tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.getElementById('mobileTitle').textContent = { cockpit: '今日概览', holdings: '持仓与对账', charter: '规矩与复盘' }[tab];
}

function bindStaticListeners() {
  document.querySelectorAll('.nav-item, .tab-btn').forEach((b) => {
    b.onclick = () => switchTab(b.dataset.tab);
  });

  document.getElementById('modalBackdrop').onclick = (e) => {
    if (e.target.id === 'modalBackdrop') closeModal();
  };

  document.getElementById('btnTogglePro').onclick = () => document.getElementById('proDrawer').classList.toggle('open');
  document.getElementById('btnToggleBucket0').onclick = () => document.getElementById('bucket0Card').classList.toggle('open');
  document.getElementById('btnToggleValuation').onclick = () => document.getElementById('valuationCard').classList.toggle('open');

  document.getElementById('btnDesktopRefresh').onclick = () => refreshLiveQuotes(false);
  document.getElementById('btnMobileRefresh').onclick = () => refreshLiveQuotes(false);
  document.getElementById('btnDesktopNewMoney').onclick = () => openNewMoneyModal();
  document.getElementById('btnStartRealFromDemo').onclick = () => showOnboarding();

  document.getElementById('btnAddAssetDesk').onclick = () => openAddAssetModal();
  document.getElementById('btnAddAssetMob').onclick = () => openAddAssetModal();
  document.getElementById('btnReconcileDesk').onclick = () => openReconcileModal();
  document.getElementById('btnReconcileMob').onclick = () => openReconcileModal();
  document.getElementById('btnDividendDesk').onclick = () => openDividendModal();
  document.getElementById('btnDividendMob').onclick = () => openDividendModal();

  document.getElementById('btnEditCharter').onclick = () => openEditCharterModal();
  document.getElementById('btnExportJsonDesk').onclick = () => exportVaultJson();
  document.getElementById('btnExportCsvDesk').onclick = () => exportEventsCsv();

  document.getElementById('importJsonInput').onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!parsed || !parsed.assets || !parsed.charter) throw new Error('文件结构不完整');
      vault = parsed;
      saveVault(vault);
      enterApp();
      showToast('已从备份文件完整恢复账本！');
    } catch (err) {
      showToast(`导入失败：${err.message}`);
    }
    e.target.value = '';
  };
}

function registerPWA() {
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !reloaded) {
        reloaded = true;
        location.reload();
      }
    });
    navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => reg.update())
      .catch(() => {});
  }
}

bindStaticListeners();
registerPWA();

vault = loadVault();
if (vault) {
  enterApp();
  refreshLiveQuotes(true);
} else {
  showOnboarding();
}
