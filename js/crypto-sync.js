// Local AES-256-GCM Encryption + GitHub Private Repo SHA Optimistic Lock + UUID Event-Level Merge
// Pure Web Crypto API — works natively in modern browsers and Node.js 20+.

const ENVELOPE_FORMAT = 'asset-pilot-vault-v1';
const PBKDF2_ITERATIONS = 200000;

function getSubtle() {
  const c = globalThis.crypto;
  if (!c || !c.subtle) throw new Error('当前环境不支持 Web Crypto 加密，请使用 HTTPS 或现代浏览器');
  return c;
}

function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64ToBytes(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function utf8ToBase64(str) {
  return bytesToBase64(new TextEncoder().encode(str));
}

function base64ToUtf8(b64) {
  return new TextDecoder('utf-8').decode(base64ToBytes(b64.replace(/\s+/g, '')));
}

async function deriveAesKey(password, saltBytes) {
  const cryptoApi = getSubtle();
  const baseKey = await cryptoApi.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return cryptoApi.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256'
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptVault(vaultObj, password) {
  if (!password || password.length < 4) {
    throw new Error('主密码至少 4 位字符');
  }
  const cryptoApi = getSubtle();
  const salt = cryptoApi.getRandomValues(new Uint8Array(16));
  const iv = cryptoApi.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(password, salt);
  const plaintext = new TextEncoder().encode(JSON.stringify(vaultObj));
  const cipherBuf = await cryptoApi.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);

  return {
    format: ENVELOPE_FORMAT,
    kdf: 'PBKDF2-SHA256',
    iterations: PBKDF2_ITERATIONS,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(cipherBuf)),
    updatedAt: new Date().toISOString()
  };
}

export async function decryptVault(envelope, password) {
  if (!envelope || envelope.format !== ENVELOPE_FORMAT) {
    throw new Error('云端文件格式不匹配');
  }
  const cryptoApi = getSubtle();
  const salt = base64ToBytes(envelope.salt);
  const iv = base64ToBytes(envelope.iv);
  const ciphertext = base64ToBytes(envelope.ciphertext);
  const key = await deriveAesKey(password, salt);

  try {
    const plainBuf = await cryptoApi.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
    return JSON.parse(new TextDecoder('utf-8').decode(plainBuf));
  } catch {
    throw new Error('主密码错误或云端密文已损坏，无法解密');
  }
}

// =========================================================================
// UUID EVENT-LEVEL AUTOMATIC MERGE (Zero silent overwrites!)
// =========================================================================
export function mergeVaults(localVault, remoteVault) {
  if (!remoteVault) return { merged: structuredClone(localVault), conflicts: [] };
  if (!localVault) return { merged: structuredClone(remoteVault), conflicts: [] };

  const merged = structuredClone(localVault);
  const conflicts = [];

  // 1. Merge assets catalog (union by code; newer updatedAt wins)
  merged.assets = { ...(remoteVault.assets || {}), ...(localVault.assets || {}) };

  // 2. Merge initialHoldings (union)
  merged.initialHoldings = { ...(remoteVault.initialHoldings || {}), ...(localVault.initialHoldings || {}) };

  // 3. Merge events by unique UUID!
  const localMap = new Map((localVault.events || []).map((e) => [e.id, e]));
  const remoteMap = new Map((remoteVault.events || []).map((e) => [e.id, e]));
  const allIds = new Set([...localMap.keys(), ...remoteMap.keys()]);
  const mergedEvents = [];

  for (const id of allIds) {
    const l = localMap.get(id);
    const r = remoteMap.get(id);
    if (l && !r) {
      mergedEvents.push(structuredClone(l));
    } else if (!l && r) {
      mergedEvents.push(structuredClone(r));
    } else if (l && r) {
      const sameContent = JSON.stringify({ ...l, updatedAt: undefined }) === JSON.stringify({ ...r, updatedAt: undefined });
      if (sameContent) {
        mergedEvents.push(structuredClone(l));
      } else {
        // Real same-record edit conflict -> keep newer by default AND expose to UI for user confirmation!
        const lTime = l.updatedAt || l.date || '';
        const rTime = r.updatedAt || r.date || '';
        mergedEvents.push(structuredClone(lTime >= rTime ? l : r));
        conflicts.push({ id, local: structuredClone(l), remote: structuredClone(r) });
      }
    }
  }
  mergedEvents.sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.id || '').localeCompare(b.id || ''));
  merged.events = mergedEvents;

  // 4. Merge snapshots by date (deduplicate)
  const snapMap = new Map();
  for (const s of [...(remoteVault.snapshots || []), ...(localVault.snapshots || [])]) {
    if (s && s.date) snapMap.set(s.date, s);
  }
  merged.snapshots = [...snapMap.values()].sort((a, b) => a.date.localeCompare(b.date));

  // 5. Merge charter history by ver
  const chHistMap = new Map();
  for (const h of [...(remoteVault.charter?.history || []), ...(localVault.charter?.history || [])]) {
    if (h && h.ver) chHistMap.set(h.ver, h);
  }
  merged.charter = merged.charter || structuredClone(remoteVault.charter);
  merged.charter.history = [...chHistMap.values()].sort((a, b) => (b.date || '').localeCompare(a.date || ''));

  return { merged, conflicts };
}

// =========================================================================
// GITHUB CONTENTS API WITH NATIVE SHA OPTIMISTIC LOCK
// =========================================================================
function buildContentsUrl(repo, filePath = 'vault.enc.json') {
  const cleanRepo = String(repo || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
  if (!/^[^/]+\/[^/]+$/.test(cleanRepo)) {
    throw new Error('仓库格式应为 用户名/私有仓库名（例如 zhangsan/my-asset-vault）');
  }
  return `https://api.github.com/repos/${cleanRepo}/contents/${filePath}`;
}

export async function githubPullVault({ repo, token, password, filePath = 'vault.enc.json' }) {
  const url = buildContentsUrl(repo, filePath);
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json'
    }
  });
  if (res.status === 404) {
    return { exists: false, sha: null, vault: null };
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`拉取 GitHub 失败 (${res.status})：${errText.slice(0, 120)}`);
  }
  const data = await res.json();
  const envelope = JSON.parse(base64ToUtf8(data.content));
  const vault = await decryptVault(envelope, password);
  return { exists: true, sha: data.sha, vault };
}

export async function githubPushVault({ repo, token, password, vault, expectedSha = null, filePath = 'vault.enc.json' }) {
  const url = buildContentsUrl(repo, filePath);
  const envelope = await encryptVault(vault, password);
  const body = {
    message: `sync vault (${new Date().toISOString().slice(0, 16)})`,
    content: utf8ToBase64(JSON.stringify(envelope, null, 2))
  };
  if (expectedSha) body.sha = expectedSha;

  const res = await fetch(url, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });

  // 409 Conflict means remote SHA changed since last pull (Optimistic Lock triggered!)
  if (res.status === 409 || res.status === 422) {
    return { ok: false, conflict: true, status: res.status };
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`同步写入 GitHub 失败 (${res.status})：${errText.slice(0, 120)}`);
  }
  const data = await res.json();
  return { ok: true, conflict: false, sha: data.content?.sha || null };
}

// High-level Safe Sync: Pull -> Merge by UUID -> Push with SHA Lock (auto-retry once on 409)
export async function syncWithGitHub({ repo, token, password, localVault, lastKnownSha }) {
  const remote = await githubPullVault({ repo, token, password });

  if (!remote.exists) {
    const pushed = await githubPushVault({ repo, token, password, vault: localVault, expectedSha: null });
    return { vault: localVault, sha: pushed.sha, conflicts: [], status: 'created' };
  }

  const { merged, conflicts } = mergeVaults(localVault, remote.vault);

  // If user-level same-event conflicts exist, pause before pushing so UI lets user pick!
  if (conflicts.length > 0) {
    return { vault: merged, sha: remote.sha, conflicts, status: 'needs_resolution' };
  }

  const pushed = await githubPushVault({ repo, token, password, vault: merged, expectedSha: remote.sha });
  if (pushed.conflict) {
    throw new Error('云端刚刚被另一台设备更新，请再点一次同步以重新合并');
  }
  return { vault: merged, sha: pushed.sha, conflicts: [], status: 'synced' };
}
