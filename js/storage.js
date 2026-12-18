// Local-First Persistence, Demo Sandbox & 30-Second Quick-Start Builder (V1.2)
import { DEFAULT_RULES, PRESETS, todayISO, generateUUID } from './math.js';

const VAULT_KEY = 'asset_pilot_vault_v1';
const SYNC_CFG_KEY = 'asset_pilot_sync_cfg_v1';

export function loadVault() {
  try {
    const raw = localStorage.getItem(VAULT_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function saveVault(vault) {
  try {
    vault.meta = vault.meta || {};
    vault.meta.updatedAt = new Date().toISOString();
    localStorage.setItem(VAULT_KEY, JSON.stringify(vault));
    return true;
  } catch {
    return false;
  }
}

export function clearVault() {
  localStorage.removeItem(VAULT_KEY);
}

export function loadSyncConfig() {
  try {
    const raw = localStorage.getItem(SYNC_CFG_KEY);
    return raw ? JSON.parse(raw) : { enabled: false, repo: '', token: '', sha: null, tokenExpiresAt: '' };
  } catch {
    return { enabled: false, repo: '', token: '', sha: null, tokenExpiresAt: '' };
  }
}

export function saveSyncConfig(cfg) {
  localStorage.setItem(SYNC_CFG_KEY, JSON.stringify(cfg));
}

// 30-Second Zero-Friction Quick Start Builder (3 rough numbers -> immediate verdict!)
export function createQuickStartVault({ ballastAmt, coreAmt, satelliteAmt, bucket0Amt = 0, presetId = 'balanced' }) {
  const today = todayISO();
  const b = Math.max(0, Number(ballastAmt) || 0);
  const c = Math.max(0, Number(coreAmt) || 0);
  const s = Math.max(0, Number(satelliteAmt) || 0);
  const b0 = Math.max(0, Number(bucket0Amt) || 0);
  const total = b + c + s;
  const preset = PRESETS[presetId] || PRESETS.balanced;

  const assets = {
    cash: {
      code: 'cash',
      name: '账户待投资现金 / 稳健汇总',
      bucket: 'ballast',
      kind: 'manual',
      lot: 1,
      price: 1,
      dayPct: 0,
      refCost: 1,
      updatedAt: today,
      source: '极速速记'
    },
    '510300': {
      code: '510300',
      name: '沪深300ETF（宽基汇总参考）',
      bucket: 'core',
      kind: 'etf',
      lot: 100,
      price: 4.069,
      dayPct: 0,
      refCost: 4.069,
      updatedAt: today,
      source: '自动反推份额',
      isBroad: true,
      isMainDip: true
    }
  };

  const initialHoldings = {
    cash: b,
    '510300': c > 0 ? Math.round(c / 4.069) : 0
  };

  if (s > 0) {
    assets.sat_est = {
      code: 'sat_est',
      name: '个股持仓汇总（有空再拆明细）',
      bucket: 'satellite',
      kind: 'manual',
      lot: 1,
      price: 1,
      dayPct: 0,
      refCost: 1,
      updatedAt: today,
      source: '极速速记'
    };
    initialHoldings.sat_est = s;
  }

  return {
    meta: {
      vaultId: generateUUID('vault'),
      version: '1.2',
      isDemo: false,
      startDate: today,
      initialPrincipal: total,
      benchInit: { eq110020: 1.657, bd003376: 1.4121 },
      updatedAt: new Date().toISOString()
    },
    bucket0: b0 > 0 ? [{ id: 'b0-1', name: '家庭应急与 3 年内刚需', note: '单独隔离保护，绝不拿去补仓', amount: b0 }] : [],
    charter: {
      currentVersion: 'v1.0',
      presetId: preset.id,
      targets: { ...preset.targets },
      rules: { ...DEFAULT_RULES },
      history: [
        { ver: 'v1.0', date: today, reason: `30 秒极速建账，选用「${preset.name}」默认方案（${preset.targets.ballast}/${preset.targets.core}/${preset.targets.satellite}）` }
      ]
    },
    assets,
    initialHoldings,
    events: [
      {
        id: generateUUID('evt'),
        date: today,
        type: 'init',
        title: '30 秒极速建账起跑',
        desc: `初始投资池 ¥${Math.round(total).toLocaleString('zh-CN')}（稳健 ${Math.round((b / Math.max(1, total)) * 100)}% / 宽基 ${Math.round((c / Math.max(1, total)) * 100)}% / 个股 ${Math.round((s / Math.max(1, total)) * 100)}%）`,
        cashDelta: 0,
        changes: {},
        updatedAt: new Date().toISOString()
      }
    ],
    snapshots: [{ date: today, totalValue: total, benchNav: 1.0 }],
    pendingPlans: []
  };
}

// Realistic Demo Sandbox so first-time visitors can explore before putting in real numbers
export function createDemoVault() {
  return {
    meta: {
      vaultId: 'demo-sandbox-v1',
      version: '1.2',
      isDemo: true,
      startDate: '2026-04-16',
      initialPrincipal: 300000,
      benchInit: { eq110020: 1.54, bd003376: 1.365 },
      updatedAt: new Date().toISOString()
    },
    bucket0: [
      { id: 'b0-1', name: '家庭 6 个月应急金', note: '突发开支/失业缓冲 · 随时可取', amount: 70000 },
      { id: 'b0-2', name: '2027 年换车刚需储备', note: '预计 2027-09 使用 · 货基/短存', amount: 50000 }
    ],
    charter: {
      currentVersion: 'v1.2',
      presetId: 'balanced',
      targets: { ballast: 45, core: 40, satellite: 15 },
      rules: { ...DEFAULT_RULES },
      history: [
        { ver: 'v1.2', date: '2026-09-01', reason: '工作现金流变稳，将压舱石从 50% 调到 45%，补给宽基底仓' },
        { ver: 'v1.0', date: '2026-04-16', reason: '期初建账，选均衡主力型默认方案，隔离 12 万家庭备用金' }
      ]
    },
    assets: {
      cash: { code: 'cash', name: '账户待投资现金', bucket: 'ballast', kind: 'manual', lot: 1, price: 1, dayPct: 0, refCost: 1, updatedAt: '实时', source: '内部现金袋' },
      cmb_wm: { code: 'cmb_wm', name: '招行R2纯固收理财', bucket: 'ballast', kind: 'manual', lot: 1, price: 1, dayPct: 0.01, refCost: 1, updatedAt: '12-15 手动', source: '手动更新' },
      '003376': { code: '003376', name: '广发中债7-10年国开债A', bucket: 'ballast', kind: 'fund', lot: 1, price: 1.4121, dayPct: 0.13, refCost: 1.365, updatedAt: '12-17', source: '腾讯直连', isMainDip: true },
      '510300': { code: '510300', name: '沪深300ETF华泰柏瑞', bucket: 'core', kind: 'etf', lot: 100, price: 4.069, dayPct: 0.58, refCost: 3.82, updatedAt: '12-17', source: '腾讯直连', isBroad: true, isMainDip: true },
      '110020': { code: '110020', name: '易方达沪深300ETF联接A', bucket: 'core', kind: 'fund', lot: 1, price: 1.657, dayPct: 0.56, refCost: 1.54, updatedAt: '12-17', source: '腾讯直连', isBroad: true, isMainDip: true },
      '600036': {
        code: '600036', name: '招商银行', bucket: 'satellite', kind: 'stock', lot: 100,
        price: 38.6, dayPct: 0.92, refCost: 34.8, updatedAt: '12-17', source: '腾讯直连',
        falsify: '连续两季净利润或核心零售中收下滑超 15%，或股息率低于 3.5%，就卖掉换回宽基。'
      },
      '000001': {
        code: '000001', name: '平安银行', bucket: 'satellite', kind: 'stock', lot: 100,
        price: 11.78, dayPct: -0.35, refCost: 11.95, updatedAt: '12-17', source: '腾讯直连',
        falsify: '若跌超 25% 必须复核不良率；若不良率破 1.35% 或分红率低于 25%，认错清仓不死扛。'
      }
    },
    initialHoldings: {
      cash: 14000,
      cmb_wm: 60000,
      '003376': 46000,
      '510300': 19000,
      '110020': 25000,
      '600036': 600,
      '000001': 2000
    },
    events: [
      { id: 'evt-demo-01', date: '2026-04-16', type: 'init', title: '期初建账起跑', desc: '投资池起跑本金 ¥300,000，家里备用金 ¥120,000 单独隔离', cashDelta: 0, changes: {}, updatedAt: '2026-04-16T10:00:00Z' },
      { id: 'evt-demo-02', date: '2026-06-18', type: 'deposit_buy', title: '发薪新投入 +¥10,000', desc: '按缺口买入 沪深300ETF 1,500股 + 广发国开债 ¥3,900', cashDelta: 10000, changes: { '510300': 1500, '003376': 2760 }, updatedAt: '2026-06-18T10:00:00Z' },
      { id: 'evt-demo-03', date: '2026-07-15', type: 'dividend', title: '收到现金分红 +¥1,180', desc: '招商银行分红打入待投资现金（算作内部收益）', cashDelta: 0, changes: { cash: 1180 }, updatedAt: '2026-07-15T10:00:00Z' },
      { id: 'evt-demo-04', date: '2026-09-25', type: 'calibrate', title: '一键对账校准 +¥640', desc: '平掉招行纯固收理财利息与零头差额', cashDelta: 0, changes: { cmb_wm: 640 }, updatedAt: '2026-09-25T10:00:00Z' },
      { id: 'evt-demo-05', date: '2026-12-13', type: 'deposit_buy', title: '发薪定投 +¥8,000', desc: '补入 易方达沪深300联接A ¥5,000 + 广发国开债 ¥3,000', cashDelta: 8000, changes: { '110020': 3010, '003376': 2120 }, updatedAt: '2026-12-13T10:00:00Z' }
    ],
    snapshots: [
      { date: '2026-04-16', totalValue: 300000, benchNav: 1.0 },
      { date: '2026-06-18', totalValue: 314500, benchNav: 1.012 },
      { date: '2026-08-20', totalValue: 319800, benchNav: 1.028 },
      { date: '2026-10-20', totalValue: 315200, benchNav: 1.019 },
      { date: '2026-12-13', totalValue: 332500, benchNav: 1.051 }
    ],
    pendingPlans: []
  };
}
