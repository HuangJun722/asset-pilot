// Zero-Proxy Market Quotes Engine (V1.2)
// Primary: Tencent Finance (qt.gtimg.cn) — ACAO:* domestic direct for A-shares, ETFs, and Mutual Funds (jj prefix)
// Backup:  Eastmoney push2 (push2.eastmoney.com) — ACAO:* domestic direct for A-shares & ETFs

const gbkDecoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('gbk') : null;

export function toTencentSymbol(code, kind) {
  const c = String(code || '').trim();
  if (!/^\d{6}$/.test(c)) return null;
  if (kind === 'fund') return `jj${c}`;
  if (c.startsWith('6') || c.startsWith('5')) return `sh${c}`;
  if (c.startsWith('0') || c.startsWith('3') || c.startsWith('1')) return `sz${c}`;
  if (c.startsWith('4') || c.startsWith('8') || c.startsWith('9')) return `bj${c}`;
  return `sz${c}`;
}

export function toEastmoneySecid(code, kind) {
  const c = String(code || '').trim();
  if (!/^\d{6}$/.test(c) || kind === 'fund') return null;
  if (c.startsWith('6') || c.startsWith('5')) return `1.${c}`;
  return `0.${c}`;
}

export function parseTencentResponse(text) {
  const result = {};
  if (!text) return result;
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    const m = line.match(/^v_(\w+)="([\s\S]*?)";?$/);
    if (!m) continue;
    const sym = m[1];
    const body = m[2];
    if (!body) continue;
    const f = body.split('~');

    if (sym.startsWith('jj')) {
      const code = sym.slice(2);
      const nav = parseFloat(f[5]);
      const accNav = parseFloat(f[6]);
      const dayPct = parseFloat(f[7]);
      if (Number.isFinite(nav) && nav > 0) {
        result[code] = {
          code,
          name: f[1] || code,
          kind: 'fund',
          price: nav,
          accNav: Number.isFinite(accNav) ? accNav : nav,
          dayPct: Number.isFinite(dayPct) ? dayPct : 0,
          updatedAt: f[8] || '',
          source: '腾讯直连'
        };
      }
    } else if (/^(sh|sz|bj)\d{6}$/.test(sym)) {
      const code = sym.slice(2);
      const price = parseFloat(f[3]);
      const prevClose = parseFloat(f[4]);
      const dayPct = parseFloat(f[32]);
      const rawTime = f[30] || '';
      const formattedTime =
        rawTime.length >= 14
          ? `${rawTime.slice(4, 6)}-${rawTime.slice(6, 8)} ${rawTime.slice(8, 10)}:${rawTime.slice(10, 12)}`
          : rawTime;
      if (Number.isFinite(price) && price > 0) {
        result[code] = {
          code,
          name: f[1] || code,
          kind: code.startsWith('5') || code.startsWith('15') || code.startsWith('16') ? 'etf' : 'stock',
          price,
          prevClose: Number.isFinite(prevClose) ? prevClose : price,
          dayPct: Number.isFinite(dayPct) ? dayPct : 0,
          updatedAt: formattedTime,
          source: '腾讯直连'
        };
      }
    }
  }
  return result;
}

export function parseEastmoneyResponse(json) {
  const result = {};
  const list = json?.data?.diff || [];
  for (const item of list) {
    const code = String(item.f12 || '');
    const price = Number(item.f2);
    const dayPct = Number(item.f3);
    if (code && Number.isFinite(price) && price > 0) {
      result[code] = {
        code,
        name: item.f14 || code,
        kind: code.startsWith('5') || code.startsWith('15') || code.startsWith('16') ? 'etf' : 'stock',
        price,
        dayPct: Number.isFinite(dayPct) ? dayPct : 0,
        updatedAt: '实时',
        source: '东财备源'
      };
    }
  }
  return result;
}

async function fetchTextGBK(url, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    return gbkDecoder ? gbkDecoder.decode(buf) : new TextDecoder('utf-8').decode(buf);
  } finally {
    clearTimeout(timer);
  }
}

// Fetch batch quotes for all tracked assets + benchmark funds (110020 & 003376)
export async function fetchBatchQuotes(assetList, includeBenchmarks = true) {
  const symbols = new Set();
  const stockBackupCodes = [];

  for (const a of assetList || []) {
    if (!a || a.kind === 'manual') continue;
    const sym = toTencentSymbol(a.code, a.kind);
    if (sym) symbols.add(sym);
    const secid = toEastmoneySecid(a.code, a.kind);
    if (secid) stockBackupCodes.push({ code: a.code, secid });
  }

  if (includeBenchmarks) {
    symbols.add('jj110020'); // 易方达沪深300ETF联接A (17年0分红)
    symbols.add('jj003376'); // 广发中债7-10年国开债A (日涨跌幅复利复权)
  }

  let quotes = {};
  let usedFallback = false;

  if (symbols.size > 0) {
    try {
      const url = `https://qt.gtimg.cn/q=${[...symbols].join(',')}`;
      const text = await fetchTextGBK(url);
      quotes = parseTencentResponse(text);
    } catch {
      usedFallback = true;
    }
  }

  // Automatic Eastmoney backup for any missing A-share / ETF
  const missingSecids = stockBackupCodes.filter((x) => !quotes[x.code]).map((x) => x.secid);
  if (missingSecids.length > 0) {
    try {
      const emUrl = `https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2&fields=f12,f14,f2,f3,f18&secids=${missingSecids.join(',')}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      try {
        const res = await fetch(emUrl, { signal: controller.signal });
        if (res.ok) {
          const json = await res.json();
          const emQuotes = parseEastmoneyResponse(json);
          quotes = { ...emQuotes, ...quotes };
          if (Object.keys(emQuotes).length > 0) usedFallback = true;
        }
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Offline / network blocked — caller falls back to local cached prices cleanly
    }
  }

  return { quotes, usedFallback };
}

// Smart single 6-digit code lookup when user adds a new holding (tries exchange + fund in 1 call!)
export async function lookupSecurityByCode(code, preferredBucket = 'core') {
  const c = String(code || '').trim();
  if (!/^\d{6}$/.test(c)) return null;

  const candidates = [];
  if (c.startsWith('6') || c.startsWith('5')) candidates.push(`sh${c}`);
  else candidates.push(`sz${c}`);
  candidates.push(`jj${c}`);

  try {
    const text = await fetchTextGBK(`https://qt.gtimg.cn/q=${candidates.join(',')}`);
    // Parse both exchange and fund candidates separately so a 6-digit overlap picks the right kind
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    let stockMatch = null;
    let fundMatch = null;
    for (const line of lines) {
      const parsed = parseTencentResponse(line);
      const val = parsed[c];
      if (!val) continue;
      if (line.startsWith('v_jj')) fundMatch = val;
      else stockMatch = val;
    }
    if (preferredBucket === 'satellite') return stockMatch || fundMatch;
    if (c.startsWith('5') || c.startsWith('15')) return stockMatch || fundMatch;
    return fundMatch || stockMatch;
  } catch {
    return null;
  }
}
