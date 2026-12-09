// Antigravity On-Screen Copilot - Background Service Worker (Manifest V3)

const OUTDATED_MODELS = [
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-2.0-flash',
  'gemini-2.0-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.5-pro',
  'gemini-3.7-flash'
];

const ALL_TEXT_MODELS = [
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-4-argon',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3-flash-preview',
  'gemini-4-carbon',
  'gemini-3.1-pro-preview',
  'gemini-4-neon'
];

const FALLBACK_CHAINS = {
  'gemini-4-neon': ['gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-4-argon', 'gemini-3.1-pro-preview', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3-flash-preview'],
  'gemini-4-carbon': ['gemini-4-argon', 'gemini-4-hydrogen', 'gemini-3.1-pro-preview', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3-flash-preview', 'gemini-4-neon'],
  'gemini-4-hydrogen': ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-4-argon', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3-flash-preview', 'gemini-4-carbon', 'gemini-3.1-pro-preview', 'gemini-4-neon'],
  'gemini-4-argon': ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-4-carbon', 'gemini-3-flash-preview', 'gemini-3.1-pro-preview', 'gemini-4-neon'],
  'gemini-3.8-flash': ['gemini-4-hydrogen', 'gemini-3.6-flash', 'gemini-4-argon', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3-flash-preview', 'gemini-4-carbon', 'gemini-3.1-pro-preview'],
  'gemini-3.6-flash': ['gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-4-argon', 'gemini-3-flash-preview'],
  'gemini-3.5-flash-lite': ['gemini-3.1-flash-lite', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-4-hydrogen', 'gemini-4-argon', 'gemini-3-flash-preview'],
  'gemini-3.1-flash-lite': ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-4-hydrogen', 'gemini-4-argon'],
  'gemini-3.1-pro-preview': ['gemini-4-carbon', 'gemini-4-argon', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite']
};

function getFallbackChain(primaryModel) {
  const ordered = FALLBACK_CHAINS[primaryModel] || ALL_TEXT_MODELS;
  const seen = new Set([primaryModel]);
  const result = [];
  for (const m of [...ordered, ...ALL_TEXT_MODELS]) {
    if (!seen.has(m)) {
      seen.add(m);
      result.push(m);
    }
  }
  return result;
}

const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const FALLBACK_STATUSES = new Set([408, 429, 500, 502, 503, 504, 404]);

// Fast-bypass cache: tracks unhealthy (keyId::model) pairs cleanly without storing raw keys
const unhealthyModelUntil = new Map();
const preferredFallbackByPrimary = new Map();
const COOLDOWN_OVERLOAD_MS = 2 * 60 * 1000;
const COOLDOWN_RATE_LIMIT_MS = 65 * 1000;
const COOLDOWN_DAILY_MS = 5 * 60 * 1000;
const COOLDOWN_NOT_FOUND_MS = 10 * 60 * 1000;

function getKeyId(apiKey) {
  let h = 2166136261;
  const s = String(apiKey || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `k_${(h >>> 0).toString(16)}`;
}

function getCooldownRemaining(keyId, modelName) {
  const cacheKey = `${keyId}::${modelName}`;
  const until = unhealthyModelUntil.get(cacheKey);
  if (!until) return 0;
  const remaining = until - Date.now();
  if (remaining <= 0) {
    unhealthyModelUntil.delete(cacheKey);
    return 0;
  }
  return remaining;
}

function isModelInCooldown(keyIdOrModel, maybeModel) {
  const keyId = maybeModel ? keyIdOrModel : 'default';
  const modelName = maybeModel || keyIdOrModel;
  return getCooldownRemaining(keyId, modelName) > 0;
}

function isDailyQuotaMessage(detail = '', reason = '') {
  const combined = `${reason} ${detail}`.toLowerCase();
  return /\b(per[_\s-]?day|daily|rpd|requestsperday|tpd)\b/.test(combined);
}

function isModelTierOrMissingError(status, detail = '', reason = '') {
  if (status === 404 || reason === 'model_not_found') return true;
  if ((status === 400 || status === 403) && /not supported|not enabled|free tier|paid tier|model .* not found/i.test(detail)) {
    return true;
  }
  return false;
}

function isPayloadOrCompatError(status, detail = '', reason = '') {
  if (status === 413 || status === 422) return true;
  if (status === 400 && reason !== 'API_KEY_INVALID') {
    return /token|context|too large|size|limit|exceed|alternat|role|system_instruction|developer_instruction|inline_data|image|invalid_argument|malformed|empty/i.test(
      `${reason} ${detail}`
    );
  }
  return false;
}

function isFallbackableError(err) {
  if (!err) return false;
  return FALLBACK_STATUSES.has(err.status) || isModelTierOrMissingError(err.status, err.detail || err.message, err.reason);
}

function markModelUnhealthy(keyId, modelName, status, detail = '', retryMs = null) {
  let duration = COOLDOWN_OVERLOAD_MS;
  if (status === 404 || isModelTierOrMissingError(status, detail)) {
    duration = COOLDOWN_NOT_FOUND_MS;
  } else if (status === 429) {
    if (isDailyQuotaMessage(detail)) {
      duration = COOLDOWN_DAILY_MS;
    } else if (Number.isFinite(retryMs) && retryMs > 0) {
      duration = Math.min(Math.max(retryMs, 100), 120 * 1000);
    } else {
      duration = COOLDOWN_RATE_LIMIT_MS;
    }
  }
  unhealthyModelUntil.set(`${keyId}::${modelName}`, Date.now() + duration);
}

const LEGACY_SYSTEM_INSTRUCTION =
  'You are Antigravity, an intelligent on-screen copilot. Keep responses insightful, well-structured, and concise. Format output using clean Markdown.';

const PREV_DEFAULT_SYSTEM_INSTRUCTION =
  'You are Antigravity, an intelligent on-screen copilot. Keep responses insightful, well-structured, and concise. Format output using clean Markdown. ' +
  'When answering mathematics, engineering math, or physics numerical questions, always present solutions in Indian University exam/textbook style: ' +
  '(1) Structure cleanly with Given, To Find / To Prove, Formula, Step-by-Step Solution (using symbols like ∵, ∴, ⇒), and a final Answer or Hence Proved. ' +
  '(2) Never use computer programming notation (no * for multiplication, no sqrt(), raw ^, !=, or <=). Write genuine mathematical notation using clean math expressions ($...$ / $$...$$) and standard textbook symbols so equations, fractions, and matrices render visually.';

const PREV2_DEFAULT_SYSTEM_INSTRUCTION =
  'You are Antigravity, an intelligent on-screen copilot. Keep responses insightful, well-structured, and concise. Format output using clean Markdown. ' +
  'When answering mathematics, engineering math, or physics numerical questions, always present solutions in Indian University exam/textbook style: ' +
  '(1) Structure cleanly with Given, To Find / To Prove, Formula, Step-by-Step Solution (using symbols like ∵, ∴, ⇒), and a final Answer or Hence Proved. ' +
  '(2) Never use computer programming notation (no * for multiplication, no sqrt(), raw ^, !=, or <=). Write genuine mathematical notation using clean math expressions ($...$ / $$...$$) and standard textbook symbols so equations, fractions, and matrices render visually. ' +
  '(3) When generating code or terminal/text snippets for websites that block copy/paste, also include a ready-to-run Linux Konsole/Terminal AutoType command (e.g. `for i in 5 4 3 2 1; do sleep 1; done; printf \'%s\' \'<BASE64>\' | base64 -d | xdotool type --clearmodifiers --delay 12 --file -` or using the saved `autotype/autotype.sh`) so the user can auto-type without pasting.';

const PREV3_DEFAULT_SYSTEM_INSTRUCTION =
  PREV2_DEFAULT_SYSTEM_INSTRUCTION +
  ' ' +
  '(4) Before finalizing any answer, silently re-verify every equation step, sign, unit, code syntax, import, variable name, edge case, and Konsole command against the prompt, screenshots, `[MISTAKE GUARD RULES]`, and `[FAILED ATTEMPTS IN THIS CONVERSATION]`. If the user reports an error or wrong answer, NEVER repeat the failing approach — diagnose the root cause cleanly and emit `[[GUARD: mistake to avoid -> verified working fix]]` so the same error is never repeated again.';

const DEFAULT_SYSTEM_INSTRUCTION =
  PREV_DEFAULT_SYSTEM_INSTRUCTION +
  ' ' +
  '(3) STRICTLY NEVER include, print, or display any Linux Konsole/Terminal AutoType command (`xdotool`, `base64 -d`, countdown sleep loops, or `autotype.sh`) inside your response UNLESS the user explicitly asks for an AutoType / Konsole command or help typing on a paste-blocked website. ' +
  '(4) Before finalizing any answer, silently re-verify every equation step, sign, unit, code syntax, import, variable name, edge case, and requirement against the prompt, screenshots, `[MISTAKE GUARD RULES]`, and `[FAILED ATTEMPTS IN THIS CONVERSATION]`. If the user reports an error or wrong answer, NEVER repeat the failing approach — diagnose the root cause cleanly and emit `[[GUARD: mistake to avoid -> verified working fix]]` so the same error is never repeated again.';

function sanitizeModel(model) {
  if (!model || OUTDATED_MODELS.includes(model)) {
    return 'gemini-4-hydrogen';
  }
  if (model === 'gemini-3.8-pro') {
    return 'gemini-4-argon';
  }
  return model;
}

function sanitizeInstruction(instr) {
  const trimmed = instr ? instr.trim() : '';
  if (
    !trimmed ||
    trimmed === LEGACY_SYSTEM_INSTRUCTION ||
    trimmed === PREV_DEFAULT_SYSTEM_INSTRUCTION ||
    trimmed === PREV2_DEFAULT_SYSTEM_INSTRUCTION ||
    trimmed === PREV3_DEFAULT_SYSTEM_INSTRUCTION
  ) {
    return DEFAULT_SYSTEM_INSTRUCTION;
  }
  return instr;
}

function normalizeApiKey(raw) {
  let k = String(raw || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  k = k.replace(/^(?:export\s+)?(?:GEMINI_API_KEY|GOOGLE_API_KEY)\s*=\s*/i, '');
  k = k.replace(/^x-goog-api-key\s*:\s*/i, '');
  k = k.replace(/^Bearer\s+/i, '');
  k = k.trim().replace(/^(['"`])(.*)\1$/, '$2').replace(/\s+/g, '');
  return k;
}

function validateApiKeyFormat(cleanKey) {
  if (!cleanKey) {
    return 'Missing Gemini API Key. Click ⚙️ in Antigravity or the extension popup to enter your key.';
  }
  if (cleanKey.startsWith('ya29.')) {
    return 'OAuth access tokens (ya29....) are not supported. Paste a Gemini API key from Google AI Studio (aistudio.google.com/api-keys).';
  }
  if (/[^\x21-\x7E]/.test(cleanKey)) {
    return 'API key contains invalid non-ASCII characters or whitespace. Copy the raw key again from Google AI Studio.';
  }
  if (cleanKey.length < 20) {
    return 'API key looks too short or incomplete. Copy the full key from Google AI Studio.';
  }
  return null;
}

function parseBackupApiKeys(rawBackup, primaryCleanKey) {
  if (!rawBackup) return [];
  const items = Array.isArray(rawBackup) ? rawBackup : String(rawBackup).split(/[\n,;]+/);
  const seen = new Set(primaryCleanKey ? [primaryCleanKey] : []);
  const out = [];
  for (const item of items) {
    const clean = normalizeApiKey(item);
    if (clean && !seen.has(clean) && !validateApiKeyFormat(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function parseRetryDelayMs(response, detail = '', detailsArray = null) {
  const headerVal = response?.headers?.get?.('retry-after');
  if (headerVal) {
    if (/^\d+(?:\.\d+)?$/.test(headerVal.trim())) {
      return Math.round(Number(headerVal.trim()) * 1000);
    }
    const parsedDate = Date.parse(headerVal);
    if (Number.isFinite(parsedDate)) {
      return Math.max(0, parsedDate - Date.now());
    }
  }
  if (Array.isArray(detailsArray)) {
    const retryInfo = detailsArray.find((d) => d?.retryDelay);
    if (retryInfo?.retryDelay) {
      const m = /^(\d+(?:\.\d+)?)s$/i.exec(String(retryInfo.retryDelay).trim());
      if (m) return Math.round(Number(m[1]) * 1000);
    }
  }
  const msgMatch = /(?:retry|try again)\s+in\s+(\d+(?:\.\d+)?)\s*(ms|s|m)\b/i.exec(detail || '');
  if (msgMatch) {
    const val = Number(msgMatch[1]);
    const unit = msgMatch[2].toLowerCase();
    if (unit === 'ms') return Math.round(val);
    if (unit === 'm') return Math.round(val * 60 * 1000);
    return Math.round(val * 1000);
  }
  return null;
}

async function parseGeminiError(response) {
  let detail = response.statusText || '';
  let reason = '';
  let detailsArray = null;
  try {
    const body = await response.json();
    const err = Array.isArray(body) ? body[0]?.error : body?.error;
    if (err) {
      detail = err.message || detail;
      detailsArray = Array.isArray(err.details) ? err.details : null;
      const errInfo = detailsArray ? detailsArray.find((d) => d?.reason) : null;
      reason = errInfo?.reason || err.status || '';
    }
  } catch {
    // Ignore non-JSON error body
  }
  const retryMs = parseRetryDelayMs(response, detail, detailsArray);
  return { detail, reason, retryMs };
}

function formatGeminiError(status, detail, reason = '') {
  const safeDetail = redactSecrets(detail || 'Request failed');
  const base = `Gemini API error (${status}): ${safeDetail}`;
  if (status === 401 || reason === 'ACCESS_TOKEN_TYPE_UNSUPPORTED' || reason === 'CREDENTIALS_MISSING') {
    return `${base} — Verify that: (1) you copied an active key from Google AI Studio (aistudio.google.com/api-keys), not an expired/revoked key, OAuth token, or Vertex AI-only key; (2) if restricted in Google Cloud Console, allow "Generative Language API" (not "Gemini API").`;
  }
  if (status === 400 && reason === 'API_KEY_INVALID') {
    return `${base} — Double-check the full key from Google AI Studio with no extra text or quotes.`;
  }
  if (status === 408 || reason === 'NETWORK_ERROR') {
    return `${base} — Temporary network drop or request timeout. Retrying cleanly will resume without losing your chat.`;
  }
  if (status === 429) {
    return `${base} — All available Gemini models on your configured API key(s)/project exhausted their server quota (RPM/TPM/RPD). Wait briefly, add backup project API keys in Settings, or link Cloud billing for higher Tier 1+ limits.`;
  }
  return base;
}

// ============================================================================
// GMAIL AUTHENTICATION & 5-PROTOCOL CRYPTOGRAPHIC KEY VAULT
// Keys, sessions, and Brain memories never touch content scripts or sync storage.
// Lock 1: Write-only memory scrub & sync purge (no display, no sync plaintext)
// Lock 2: Non-extractable AES-256-GCM Master CryptoKey stored in IndexedDB
// Lock 3: PBKDF2-SHA256 (120k iter) identity derivation bound to Gmail account
// Lock 4: Dual-layer AES-256-GCM authenticated encryption with AAD binding
// Lock 5: Constant-time HMAC-SHA256 seal + Active Gmail Session Gate
// ============================================================================

const GMAIL_SESSION_KEY = 'antigravityGmailSessionCipher';
const GMAIL_FALLBACK_CRED_KEY = 'antigravityGmailFallbackCred';
const BRAIN_VAULT_PREFIX = 'antigravityBrainVault_';

const VAULT_META_KEY = 'antigravityVaultMeta';
const VAULT_CIPHER_KEY = 'antigravityVaultCipher';
const VAULT_IDB_NAME = 'antigravity_security_vault_v1';
const VAULT_IDB_STORE = 'master_keys';
const VAULT_IDB_RECORD = 'device_master_key';
const VAULT_PBKDF2_ITERATIONS = 120000;

function redactSecrets(text) {
  return String(text || '')
    .replace(/\bAIza[0-9A-Za-z_-]{10,}\b/g, '[REDACTED_KEY]')
    .replace(/\bAQ\.[0-9A-Za-z._-]{10,}\b/g, '[REDACTED_KEY]')
    .replace(/\bya29\.[0-9A-Za-z._-]{10,}\b/g, '[REDACTED_TOKEN]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, 'Bearer [REDACTED_TOKEN]');
}

function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function constantTimeEqual(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function storageGet(area, keys) {
  return new Promise((resolve) => {
    try {
      const store = chrome.storage?.[area];
      if (!store?.get) return resolve({});
      store.get(keys, (res) => {
        if (chrome.runtime?.lastError || !res) resolve({});
        else resolve(res);
      });
    } catch {
      resolve({});
    }
  });
}

function storageSet(area, obj) {
  return new Promise((resolve, reject) => {
    try {
      const store = chrome.storage?.[area];
      if (!store?.set) return resolve();
      store.set(obj, () => {
        if (chrome.runtime?.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else {
          resolve();
        }
      });
    } catch (err) {
      reject(err);
    }
  });
}

function storageRemove(area, keys) {
  return new Promise((resolve) => {
    try {
      const store = chrome.storage?.[area];
      if (!store?.remove) return resolve();
      store.remove(keys, () => resolve());
    } catch {
      resolve();
    }
  });
}

function openVaultIdb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      return reject(new Error('IndexedDB is unavailable in this environment.'));
    }
    const req = indexedDB.open(VAULT_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(VAULT_IDB_STORE)) {
        db.createObjectStore(VAULT_IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open security vault database.'));
  });
}

async function getOrCreateDeviceMasterKey(createIfMissing = false) {
  const db = await openVaultIdb();
  try {
    const existing = await new Promise((resolve, reject) => {
      const tx = db.transaction(VAULT_IDB_STORE, 'readonly');
      const req = tx.objectStore(VAULT_IDB_STORE).get(VAULT_IDB_RECORD);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error || new Error('Failed to read master key.'));
    });
    if (existing) return existing;
    if (!createIfMissing) return null;

    const generated = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
    await new Promise((resolve, reject) => {
      const tx = db.transaction(VAULT_IDB_STORE, 'readwrite');
      const req = tx.objectStore(VAULT_IDB_STORE).put(generated, VAULT_IDB_RECORD);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error || new Error('Failed to persist master key.'));
    });
    return generated;
  } finally {
    try { db.close(); } catch {}
  }
}

async function clearDeviceMasterKey() {
  if (typeof indexedDB === 'undefined') return;
  try {
    const db = await openVaultIdb();
    await new Promise((resolve) => {
      const tx = db.transaction(VAULT_IDB_STORE, 'readwrite');
      const req = tx.objectStore(VAULT_IDB_STORE).delete(VAULT_IDB_RECORD);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    });
    db.close();
  } catch {
    // Ignore IDB clear errors on reset
  }
}

function getChromeGmailIdentity() {
  return new Promise((resolve) => {
    try {
      if (!chrome.identity?.getProfileUserInfo) {
        resolve({ email: '', id: '' });
        return;
      }
      chrome.identity.getProfileUserInfo({ accountStatus: 'ANY' }, (info) => {
        if (chrome.runtime?.lastError || !info) {
          resolve({ email: '', id: '' });
        } else {
          resolve({
            email: (info.email || '').trim(),
            id: (info.id || '').trim()
          });
        }
      });
    } catch {
      resolve({ email: '', id: '' });
    }
  });
}

async function computeSha256Hex(text) {
  const hashBuf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
  return Array.from(new Uint8Array(hashBuf), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function deriveGmailPinHash(emailLower, pin, saltBytes) {
  const material = `${chrome.runtime?.id || 'antigravity-local'}::${emailLower}::${pin}`;
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(material),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations: VAULT_PBKDF2_ITERATIONS, hash: 'SHA-256' },
    baseKey,
    256
  );
  return new Uint8Array(bits);
}

function buildGmailSessionAad(mode, id, emailLower) {
  const extId = chrome.runtime?.id || 'antigravity-local';
  return new TextEncoder().encode(`AGY-GMAIL-SESSION-V1|${extId}|${mode}|${id}|${emailLower}`);
}

async function sealGmailSession(sessionPayload) {
  const masterKey = await getOrCreateDeviceMasterKey(true);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const id = sessionPayload.user.id;
  const emailLower = (sessionPayload.user.email || '').toLowerCase();
  const aad = buildGmailSessionAad(sessionPayload.mode, id, emailLower);
  const plainBytes = new TextEncoder().encode(JSON.stringify(sessionPayload));
  const ctBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, masterKey, plainBytes);
  const envelope = {
    v: 1,
    mode: sessionPayload.mode,
    id,
    email: emailLower,
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(ctBuf)),
    updatedAt: Date.now()
  };
  await storageSet('local', { [GMAIL_SESSION_KEY]: envelope });
  return envelope;
}

async function unsealGmailSession() {
  const data = await storageGet('local', [GMAIL_SESSION_KEY]);
  const envelope = data[GMAIL_SESSION_KEY];
  if (!envelope || !envelope.ct || !envelope.iv || !envelope.id || !envelope.mode) {
    return null;
  }
  try {
    const masterKey = await getOrCreateDeviceMasterKey(false);
    if (!masterKey) return null;
    const aad = buildGmailSessionAad(envelope.mode, envelope.id, (envelope.email || '').toLowerCase());
    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(envelope.iv), additionalData: aad },
      masterKey,
      base64ToBytes(envelope.ct)
    );
    const parsed = JSON.parse(new TextDecoder().decode(plainBuf));
    if (!parsed?.user?.id || !parsed?.mode) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function getVerifiedGmailSession() {
  const [session, chromeUser, credData] = await Promise.all([
    unsealGmailSession(),
    getChromeGmailIdentity(),
    storageGet('local', [GMAIL_FALLBACK_CRED_KEY])
  ]);

  const fallbackCred = credData[GMAIL_FALLBACK_CRED_KEY] || null;
  const chromeSignedIn = Boolean(chromeUser.email || chromeUser.id);

  if (!session || !session.user?.id) {
    return {
      authenticated: false,
      mode: '',
      user: null,
      chromeSignedIn,
      chromeEmail: chromeUser.email || '',
      hasFallbackAccount: Boolean(fallbackCred?.email),
      fallbackEmail: fallbackCred?.email || '',
      needsSignIn: true
    };
  }

  if (session.mode === 'chrome-gmail') {
    const chromeOut = !chromeUser.id && !chromeUser.email;
    const idMismatch = Boolean(chromeUser.id && session.user.id && chromeUser.id !== session.user.id);
    const emailMismatch = Boolean(
      chromeUser.email && session.user.email && chromeUser.email.toLowerCase() !== session.user.email.toLowerCase()
    );
    if (chromeOut || idMismatch || emailMismatch) {
      await storageRemove('local', [GMAIL_SESSION_KEY]);
      return {
        authenticated: false,
        mode: '',
        user: null,
        chromeSignedIn,
        chromeEmail: chromeUser.email || '',
        hasFallbackAccount: Boolean(fallbackCred?.email),
        fallbackEmail: fallbackCred?.email || '',
        accountChanged: true,
        error: 'Chrome Gmail account changed or signed out. Sign in with Gmail to unlock Antigravity Copilot.'
      };
    }
  }

  return {
    authenticated: true,
    mode: session.mode,
    user: session.user,
    authenticatedAt: session.authenticatedAt || 0,
    chromeSignedIn,
    chromeEmail: chromeUser.email || '',
    hasFallbackAccount: Boolean(fallbackCred?.email),
    fallbackEmail: fallbackCred?.email || ''
  };
}

async function ensureVaultBoundToGmailUser(user) {
  const localData = await storageGet('local', [VAULT_META_KEY, VAULT_CIPHER_KEY]);
  const existingMeta = localData[VAULT_META_KEY];
  const existingCipher = localData[VAULT_CIPHER_KEY];

  if (existingMeta?.mode === 'gmail' && existingMeta.id === user.id) {
    await migrateLegacySyncKeysIfAny(existingMeta);
    return;
  }

  const seedBytes = crypto.getRandomValues(new Uint8Array(32));
  const nextMeta = {
    v: 2,
    mode: 'gmail',
    id: user.id,
    email: (user.email || user.id).trim(),
    name: user.name || '',
    lockSeed: bytesToBase64(seedBytes),
    boundAt: Date.now()
  };

  await getOrCreateDeviceMasterKey(true);

  // Seamless migration from earlier Google/Chrome vaults when verified email matches
  const emailsMatch = Boolean(
    existingMeta?.email &&
      user.email &&
      existingMeta.email.toLowerCase() === user.email.toLowerCase() &&
      (user.verified || existingMeta.mode === 'gmail' || existingMeta.mode === 'chrome-identity')
  );
  if (existingMeta && emailsMatch) {
    if (existingCipher?.outerCt) {
      const legacyUnsealed = await decryptCipherWithMeta(existingMeta, existingCipher);
      if (legacyUnsealed.ok) {
        await storageSet('local', { [VAULT_META_KEY]: nextMeta });
        await sealVaultKeys(nextMeta, legacyUnsealed.primary, legacyUnsealed.backups);
        return;
      }
    } else {
      await storageSet('local', { [VAULT_META_KEY]: nextMeta });
      await migrateLegacySyncKeysIfAny(nextMeta);
      return;
    }
  }

  if (!existingMeta || (!existingMeta.id && !existingMeta.email)) {
    await storageSet('local', { [VAULT_META_KEY]: nextMeta });
    await migrateLegacySyncKeysIfAny(nextMeta);
  }
}

async function performGmailLogin({ email = '', pin = '' } = {}) {
  const chromeUser = await getChromeGmailIdentity();
  const hasChromeIdentity = Boolean(chromeUser.email || chromeUser.id);
  const trimmedEmail = String(email || '').trim();
  const trimmedPin = String(pin || '');

  // Primary path: Chrome Profile signed-in Gmail identity (unless user explicitly submits fallback PIN credentials while offline from Chrome profile)
  if (hasChromeIdentity && !trimmedEmail && !trimmedPin) {
    const resolvedEmail = chromeUser.email || `${chromeUser.id}@gmail.com`;
    const user = {
      id: chromeUser.id || resolvedEmail.toLowerCase(),
      email: resolvedEmail,
      name: resolvedEmail.split('@')[0] || 'Gmail User',
      verified: true
    };
    await sealGmailSession({
      mode: 'chrome-gmail',
      user,
      authenticatedAt: Date.now()
    });
    await ensureVaultBoundToGmailUser(user);
    await migrateLegacyPlaintextBrainIfAny(user.id);
    const state = await getAuthStateInternal();
    return { ok: true, state };
  }

  // Fallback path when Chrome profile isn't signed in (or user enters Gmail + Lock PIN directly)
  if (!hasChromeIdentity && !trimmedEmail && !trimmedPin) {
    const credData = await storageGet('local', [GMAIL_FALLBACK_CRED_KEY]);
    const existingCred = credData[GMAIL_FALLBACK_CRED_KEY];
    return {
      ok: false,
      needsChromeSignIn: true,
      hasFallbackAccount: Boolean(existingCred?.email),
      fallbackEmail: existingCred?.email || '',
      error:
        'No Chrome Gmail account detected. Sign in via Chrome\'s top-right profile menu and click Sign In again, or enter your Gmail address & Lock PIN below.'
    };
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
    return {
      ok: false,
      error: 'Enter a valid Gmail email address (e.g. name@gmail.com).'
    };
  }
  if (!trimmedPin || trimmedPin.length < 4) {
    return {
      ok: false,
      error: 'Enter a Lock PIN/passphrase of at least 4 characters.'
    };
  }

  const emailLower = trimmedEmail.toLowerCase();
  const credData = await storageGet('local', [GMAIL_FALLBACK_CRED_KEY]);
  const existingCred = credData[GMAIL_FALLBACK_CRED_KEY];

  let userId = '';
  if (existingCred && existingCred.email) {
    if (existingCred.email.toLowerCase() !== emailLower) {
      return {
        ok: false,
        error: `This browser profile is locked to ${existingCred.email}. Sign in as ${existingCred.email} or reset the vault first.`
      };
    }
    const candidateHash = await deriveGmailPinHash(emailLower, trimmedPin, base64ToBytes(existingCred.salt));
    if (!constantTimeEqual(candidateHash, base64ToBytes(existingCred.pinHash))) {
      return {
        ok: false,
        status: 401,
        error: 'Incorrect Gmail Lock PIN. Please try again.'
      };
    }
    userId = existingCred.id;
  } else {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const pinHash = await deriveGmailPinHash(emailLower, trimmedPin, salt);
    userId = `gmail_${(await computeSha256Hex(emailLower)).slice(0, 20)}`;
    await storageSet('local', {
      [GMAIL_FALLBACK_CRED_KEY]: {
        v: 1,
        id: userId,
        email: trimmedEmail,
        salt: bytesToBase64(salt),
        pinHash: bytesToBase64(pinHash),
        createdAt: Date.now()
      }
    });
  }

  const user = {
    id: userId,
    email: trimmedEmail,
    name: trimmedEmail.split('@')[0] || 'Gmail User',
    verified: false
  };
  await sealGmailSession({
    mode: 'gmail-pin',
    user,
    authenticatedAt: Date.now()
  });
  await ensureVaultBoundToGmailUser(user);
  await migrateLegacyPlaintextBrainIfAny(user.id);
  const state = await getAuthStateInternal();
  return { ok: true, state };
}

async function performGmailLogout() {
  unhealthyModelUntil.clear();
  preferredFallbackByPrimary.clear();
  await storageRemove('local', [GMAIL_SESSION_KEY]);
  const state = await getAuthStateInternal();
  return { ok: true, state };
}

async function getBrainVaultStorageKey(sub) {
  const hashBuf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(sub)));
  const bytes = new Uint8Array(hashBuf).slice(0, 10);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${BRAIN_VAULT_PREFIX}${hex}`;
}

function buildBrainVaultAad(sub) {
  const extId = chrome.runtime?.id || 'antigravity-local';
  return new TextEncoder().encode(`AGY-BRAIN-V1|${extId}|${sub}`);
}

function normalizeBrainMemoryList(rawList) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    const text = String(item?.text || '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const kind = item?.kind === 'guard' ? 'guard' : 'memory';
    const key = `${kind}:${text.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: String(item?.id || `mem_${Date.now()}_${out.length}`),
      text,
      kind,
      createdAt: Number(item?.createdAt) || Date.now()
    });
    if (out.length >= 150) break;
  }
  return out;
}

async function getUserBrainMemories(sub) {
  const storageKey = await getBrainVaultStorageKey(sub);
  const data = await storageGet('local', [storageKey]);
  const envelope = data[storageKey];
  if (!envelope || !envelope.ct || !envelope.iv) {
    return [];
  }
  try {
    const masterKey = await getOrCreateDeviceMasterKey(false);
    if (!masterKey) return [];
    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(envelope.iv), additionalData: buildBrainVaultAad(sub) },
      masterKey,
      base64ToBytes(envelope.ct)
    );
    const parsed = JSON.parse(new TextDecoder().decode(plainBuf));
    return normalizeBrainMemoryList(parsed);
  } catch {
    return [];
  }
}

async function setUserBrainMemories(sub, memories) {
  const cleanList = normalizeBrainMemoryList(memories);
  const masterKey = await getOrCreateDeviceMasterKey(true);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plainBytes = new TextEncoder().encode(JSON.stringify(cleanList));
  const ctBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: buildBrainVaultAad(sub) },
    masterKey,
    plainBytes
  );
  const storageKey = await getBrainVaultStorageKey(sub);
  await storageSet('local', {
    [storageKey]: {
      v: 1,
      iv: bytesToBase64(iv),
      ct: bytesToBase64(new Uint8Array(ctBuf)),
      count: cleanList.length,
      updatedAt: Date.now()
    }
  });
  return cleanList;
}

async function migrateLegacyPlaintextBrainIfAny(sub) {
  const legacyData = await storageGet('local', ['antigravityMemories']);
  const legacyList = legacyData.antigravityMemories;
  if (!Array.isArray(legacyList)) return;
  if (legacyList.length > 0) {
    const existing = await getUserBrainMemories(sub);
    await setUserBrainMemories(sub, [...existing, ...legacyList]);
  }
  await storageRemove('local', ['antigravityMemories']);
}

function buildVaultAad(meta) {
  const extId = chrome.runtime?.id || 'antigravity-local';
  const prefix = meta?.mode === 'gmail' ? 'AGY-LOCK-V2' : 'AGY-LOCK-V1';
  return new TextEncoder().encode(`${prefix}|${extId}|${meta.id || ''}|${meta.email.toLowerCase()}`);
}

async function deriveIdentityProtocolKeys(meta, saltBytes) {
  const extId = chrome.runtime?.id || 'antigravity-local';
  const material = `${extId}::${meta.id || ''}::${meta.email.toLowerCase()}::${meta.lockSeed}`;
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(material),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations: VAULT_PBKDF2_ITERATIONS,
      hash: 'SHA-256'
    },
    baseKey,
    512
  );
  const full = new Uint8Array(derivedBits);
  const encKey = await crypto.subtle.importKey(
    'raw',
    full.slice(0, 32),
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
  const hmacKey = await crypto.subtle.importKey(
    'raw',
    full.slice(32, 64),
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign', 'verify']
  );
  return { encKey, hmacKey };
}

async function sealVaultKeys(meta, primaryKey, backupKeysList = []) {
  const masterKey = await getOrCreateDeviceMasterKey(true);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv1 = crypto.getRandomValues(new Uint8Array(12));
  const iv2 = crypto.getRandomValues(new Uint8Array(12));
  const aad = buildVaultAad(meta);

  const { encKey, hmacKey } = await deriveIdentityProtocolKeys(meta, salt);
  const plaintext = new TextEncoder().encode(
    JSON.stringify({
      primary: primaryKey,
      backups: backupKeysList,
      sealedAt: Date.now()
    })
  );

  // Layer 4a: Gmail identity-bound AES-256-GCM encryption
  const innerCtBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv1, additionalData: aad },
    encKey,
    plaintext
  );
  // Layer 4b: Hardware/IDB non-extractable Master CryptoKey AES-256-GCM wrap
  const outerCtBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv2, additionalData: aad },
    masterKey,
    new Uint8Array(innerCtBuf)
  );

  const saltB64 = bytesToBase64(salt);
  const iv1B64 = bytesToBase64(iv1);
  const iv2B64 = bytesToBase64(iv2);
  const outerCtB64 = bytesToBase64(new Uint8Array(outerCtBuf));

  // Layer 5: HMAC-SHA256 integrity seal
  const macPayload = new TextEncoder().encode(
    `v1|${meta.id || ''}|${meta.email.toLowerCase()}|${saltB64}|${iv1B64}|${iv2B64}|${outerCtB64}`
  );
  const macBuf = await crypto.subtle.sign('HMAC', hmacKey, macPayload);

  const envelope = {
    v: 2,
    locks: 5,
    salt: saltB64,
    iv1: iv1B64,
    iv2: iv2B64,
    outerCt: outerCtB64,
    mac: bytesToBase64(new Uint8Array(macBuf)),
    backupCount: backupKeysList.length,
    sealedAt: Date.now()
  };

  await storageSet('local', { [VAULT_CIPHER_KEY]: envelope });
  await storageRemove('sync', ['apiKey', 'backupApiKeys']);
  return envelope;
}

async function decryptCipherWithMeta(meta, cipher) {
  try {
    const masterKey = await getOrCreateDeviceMasterKey(false);
    if (!masterKey) {
      return {
        ok: false,
        status: 403,
        needsKey: true,
        error: 'Device master vault key is missing (extension data was cleared). Re-enter your Gemini API key once to re-seal it.'
      };
    }

    const salt = base64ToBytes(cipher.salt);
    const iv1 = base64ToBytes(cipher.iv1);
    const iv2 = base64ToBytes(cipher.iv2);
    const outerCt = base64ToBytes(cipher.outerCt);
    const expectedMac = base64ToBytes(cipher.mac);
    const aad = buildVaultAad(meta);

    const { encKey, hmacKey } = await deriveIdentityProtocolKeys(meta, salt);
    const macPayload = new TextEncoder().encode(
      `v1|${meta.id || ''}|${meta.email.toLowerCase()}|${cipher.salt}|${cipher.iv1}|${cipher.iv2}|${cipher.outerCt}`
    );
    const computedMacBuf = await crypto.subtle.sign('HMAC', hmacKey, macPayload);
    if (!constantTimeEqual(new Uint8Array(computedMacBuf), expectedMac)) {
      return {
        ok: false,
        status: 403,
        tampered: true,
        error: 'Security lock integrity check failed (HMAC mismatch). Re-enter your Gemini API key to re-seal.'
      };
    }

    const innerCtBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv2, additionalData: aad },
      masterKey,
      outerCt
    );
    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv1, additionalData: aad },
      encKey,
      new Uint8Array(innerCtBuf)
    );
    const parsed = JSON.parse(new TextDecoder().decode(plainBuf));
    return {
      ok: true,
      primary: normalizeApiKey(parsed.primary),
      backups: Array.isArray(parsed.backups) ? parsed.backups.map((k) => normalizeApiKey(k)).filter(Boolean) : []
    };
  } catch {
    return {
      ok: false,
      status: 403,
      error: 'Unable to unseal vault (extension ID, account, or storage altered). Re-enter your Gemini API key to re-seal.'
    };
  }
}

function checkGmailVaultMatch(meta, authSession) {
  if (!authSession?.authenticated || !authSession.user?.id) {
    return { match: false, reason: 'auth_required' };
  }
  if (!meta || !meta.id) {
    return { match: false, reason: 'not_bound' };
  }
  const emailMatch = Boolean(
    meta.email && authSession.user.email && meta.email.toLowerCase() === authSession.user.email.toLowerCase()
  );
  if (meta.mode !== 'gmail' || (meta.id !== authSession.user.id && !emailMatch)) {
    return {
      match: false,
      reason: 'mismatch',
      currentEmail: authSession.user.email || authSession.user.id
    };
  }
  return { match: true };
}

async function unsealVaultKeys(existingAuthSession = null) {
  const authSession = existingAuthSession || await getVerifiedGmailSession();
  if (!authSession?.authenticated || !authSession.user?.id) {
    return {
      ok: false,
      status: 401,
      authRequired: true,
      error: authSession?.error || 'Gmail sign-in required. Authenticate with Gmail to unlock Antigravity Copilot.'
    };
  }

  await ensureVaultBoundToGmailUser(authSession.user);

  const localData = await storageGet('local', [VAULT_META_KEY, VAULT_CIPHER_KEY]);
  const meta = localData[VAULT_META_KEY];
  const cipher = localData[VAULT_CIPHER_KEY];

  if (!meta || !meta.id) {
    return {
      ok: false,
      status: 403,
      needsBind: true,
      error: 'Vault is not bound to a Gmail account yet.'
    };
  }

  const acctCheck = checkGmailVaultMatch(meta, authSession);
  if (!acctCheck.match) {
    return {
      ok: false,
      status: 403,
      accountMismatch: true,
      error: `Account lock active: sealed keys belong to ${meta.email || meta.id}, not ${acctCheck.currentEmail}. Switch back or reset the vault.`
    };
  }

  if (!cipher || !cipher.outerCt || !cipher.mac) {
    return {
      ok: false,
      status: 400,
      needsKey: true,
      error: 'No Gemini API key is sealed yet. Enter your API key once in Settings or the popup to lock it with the 5-Protocol Vault.'
    };
  }

  return decryptCipherWithMeta(meta, cipher);
}

async function migrateLegacySyncKeysIfAny(meta) {
  const syncData = await storageGet('sync', ['apiKey', 'backupApiKeys']);
  const legacyPrimary = normalizeApiKey(syncData.apiKey);
  if (!legacyPrimary) return false;
  const legacyBackups = parseBackupApiKeys(syncData.backupApiKeys, legacyPrimary);
  await sealVaultKeys(meta, legacyPrimary, legacyBackups);
  return true;
}

async function getVaultStatusInternal(existingAuthSession = null) {
  const authSession = existingAuthSession || await getVerifiedGmailSession();
  const [localData, syncData] = await Promise.all([
    storageGet('local', [VAULT_META_KEY, VAULT_CIPHER_KEY]),
    storageGet('sync', ['apiKey'])
  ]);

  let meta = localData[VAULT_META_KEY] || null;
  let cipher = localData[VAULT_CIPHER_KEY] || null;
  const legacyPrimary = normalizeApiKey(syncData.apiKey);

  if (authSession.authenticated && meta && !cipher && legacyPrimary) {
    const acctCheck = checkGmailVaultMatch(meta, authSession);
    if (acctCheck.match) {
      try {
        await migrateLegacySyncKeysIfAny(meta);
        const refreshed = await storageGet('local', [VAULT_CIPHER_KEY]);
        cipher = refreshed[VAULT_CIPHER_KEY] || null;
      } catch {
        // Ignore auto-migration failure; user can re-save
      }
    }
  } else if (meta && cipher && legacyPrimary) {
    await storageRemove('sync', ['apiKey', 'backupApiKeys']);
  }

  const acctCheck = checkGmailVaultMatch(meta, authSession);
  return {
    ok: true,
    authenticated: Boolean(authSession.authenticated),
    bound: Boolean(meta && meta.id && meta.mode === 'gmail'),
    mode: meta?.mode || '',
    email: meta?.email || '',
    id: meta?.id || '',
    boundAt: meta?.boundAt || 0,
    accountMatch: Boolean(authSession.authenticated && acctCheck.match),
    mismatchEmail: acctCheck.currentEmail || '',
    hasKey: Boolean(cipher && cipher.outerCt),
    backupCount: Number(cipher?.backupCount || 0),
    locksActive: 5,
    hasLegacySyncKey: Boolean(legacyPrimary)
  };
}

async function getAuthStateInternal() {
  const authSession = await getVerifiedGmailSession();
  const vaultStatus = await getVaultStatusInternal(authSession);
  return {
    ok: true,
    authenticated: Boolean(authSession.authenticated),
    mode: authSession.mode || '',
    user: authSession.authenticated ? authSession.user : null,
    chromeSignedIn: Boolean(authSession.chromeSignedIn),
    chromeEmail: authSession.chromeEmail || '',
    hasFallbackAccount: Boolean(authSession.hasFallbackAccount),
    fallbackEmail: authSession.fallbackEmail || '',
    accountChanged: Boolean(authSession.accountChanged),
    error: authSession.error || '',
    vaultStatus
  };
}

async function saveAndLockKeys({ apiKey, backupApiKeys, clearBackups = false }) {
  const authSession = await getVerifiedGmailSession();
  if (!authSession.authenticated || !authSession.user?.id) {
    return {
      ok: false,
      status: 401,
      authRequired: true,
      error: authSession.error || 'Gmail sign-in required before saving or modifying API keys.'
    };
  }

  await ensureVaultBoundToGmailUser(authSession.user);
  const status = await getVaultStatusInternal(authSession);
  if (!status.accountMatch) {
    return {
      ok: false,
      status: 403,
      accountMismatch: true,
      error: `Account mismatch: vault is locked to ${status.email || status.id}. Reset vault to re-seal under ${authSession.user.email}.`
    };
  }

  const localData = await storageGet('local', [VAULT_META_KEY]);
  const meta = localData[VAULT_META_KEY];
  const unsealed = status.hasKey ? await unsealVaultKeys(authSession) : { ok: false, primary: '', backups: [] };
  const existingPrimary = unsealed.ok ? unsealed.primary : '';
  const existingBackups = unsealed.ok ? unsealed.backups : [];

  const cleanNewPrimary = normalizeApiKey(apiKey);
  let nextPrimary = existingPrimary;
  let verifiedOnline = true;
  let networkWarning = '';

  if (cleanNewPrimary) {
    const ver = await verifyApiKey(cleanNewPrimary);
    if (!ver.ok && !ver.networkError) {
      return {
        ok: false,
        status: ver.status || 400,
        invalidFormat: Boolean(ver.invalidFormat),
        error: ver.error
      };
    }
    if (ver.networkError) {
      verifiedOnline = false;
      networkWarning = 'Locked offline — could not reach Google to verify key right now.';
    }
    nextPrimary = cleanNewPrimary;
  } else if (!nextPrimary) {
    return {
      ok: false,
      status: 400,
      error: 'Enter your Gemini API key once to lock it in the 5-Protocol Vault.'
    };
  }

  let nextBackups = existingBackups;
  if (clearBackups) {
    nextBackups = [];
  } else if (backupApiKeys !== undefined && String(backupApiKeys).trim()) {
    nextBackups = parseBackupApiKeys(backupApiKeys, nextPrimary);
  }

  await sealVaultKeys(meta, nextPrimary, nextBackups);
  unhealthyModelUntil.clear();
  const nextStatus = await getVaultStatusInternal(authSession);
  return {
    ok: true,
    status: 200,
    verifiedOnline,
    networkWarning,
    vaultStatus: nextStatus
  };
}

async function resetVault({ includeFallbackCred = false } = {}) {
  unhealthyModelUntil.clear();
  preferredFallbackByPrimary.clear();

  if (includeFallbackCred) {
    await Promise.all([
      storageRemove('local', [VAULT_META_KEY, VAULT_CIPHER_KEY, GMAIL_SESSION_KEY, GMAIL_FALLBACK_CRED_KEY]),
      storageRemove('sync', ['apiKey', 'backupApiKeys']),
      clearDeviceMasterKey()
    ]);
    return getAuthStateInternal();
  }

  const authSession = await getVerifiedGmailSession();
  if (authSession.authenticated && authSession.user?.id) {
    await Promise.all([
      storageRemove('local', [VAULT_META_KEY, VAULT_CIPHER_KEY]),
      storageRemove('sync', ['apiKey', 'backupApiKeys'])
    ]);
    await ensureVaultBoundToGmailUser(authSession.user);
  } else {
    await Promise.all([
      storageRemove('local', [VAULT_META_KEY, VAULT_CIPHER_KEY, GMAIL_SESSION_KEY, GMAIL_FALLBACK_CRED_KEY]),
      storageRemove('sync', ['apiKey', 'backupApiKeys']),
      clearDeviceMasterKey()
    ]);
  }

  return getAuthStateInternal();
}

async function verifyApiKey(rawKey) {
  const normalizedKey = normalizeApiKey(rawKey);
  const formatErr = validateApiKeyFormat(normalizedKey);
  if (formatErr) {
    return {
      ok: false,
      status: 400,
      invalidFormat: true,
      error: formatErr
    };
  }

  try {
    const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', {
      method: 'GET',
      headers: {
        'x-goog-api-key': normalizedKey
      }
    });
    if (response.ok) {
      return { ok: true, status: 200 };
    }
    const { detail, reason } = await parseGeminiError(response);
    return {
      ok: false,
      status: response.status,
      reason,
      error: formatGeminiError(response.status, detail, reason)
    };
  } catch (err) {
    return {
      ok: false,
      networkError: true,
      error: redactSecrets(err?.message || 'Network error while verifying Gemini API key.')
    };
  }
}

function sleepWithAbort(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return reject(new DOMException('Aborted', 'AbortError'));
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function safePost(port, payload) {
  try {
    port.postMessage(payload);
  } catch {
    // Port already disconnected
  }
}

chrome.runtime.onInstalled.addListener(() => {
  // Initialize non-secret UI defaults only; API keys remain exclusively inside the sealed local vault
  chrome.storage.sync.get(
    [
      'model',
      'systemInstruction',
      'showFab',
      'showSelectionTooltip',
      'autoFallback',
      'autoReadPage',
      'brainEnabled',
      'autoVerify',
      'autoSaveConversations',
      'saveSubfolder'
    ],
    (res) => {
      if (chrome.runtime.lastError || !res) return;
      const defaults = {
        model: sanitizeModel(res.model),
        systemInstruction: sanitizeInstruction(res.systemInstruction),
        showFab: res.showFab !== undefined ? res.showFab : true,
        showSelectionTooltip: res.showSelectionTooltip !== undefined ? res.showSelectionTooltip : true,
        autoFallback: res.autoFallback !== undefined ? res.autoFallback : true,
        autoReadPage: res.autoReadPage !== undefined ? res.autoReadPage : true,
        brainEnabled: res.brainEnabled !== undefined ? res.brainEnabled : true,
        autoVerify: res.autoVerify !== undefined ? res.autoVerify : true,
        autoSaveConversations: res.autoSaveConversations !== undefined ? res.autoSaveConversations : true,
        saveSubfolder: sanitizeSubfolderName(res.saveSubfolder)
      };
      chrome.storage.sync.set(defaults, () => {
        if (chrome.runtime.lastError) {
          console.warn('Failed to persist default settings:', chrome.runtime.lastError.message);
        }
      });
    }
  );

  // Validate Gmail session & vault state cleanly on startup/update
  getVerifiedGmailSession().catch(() => {});

  // Setup context menus (adapt shortcut label for macOS vs Linux/Windows)
  const createMenus = (shortcutLabel) => {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({
        id: 'antigravity-toggle',
        title: `Open Antigravity Copilot (${shortcutLabel})`,
        contexts: ['page']
      });

      chrome.contextMenus.create({
        id: 'antigravity-summarize',
        title: '⚡ Summarize this page',
        contexts: ['page']
      });

      chrome.contextMenus.create({
        id: 'antigravity-explain-selection',
        title: '✨ Explain selection with Antigravity',
        contexts: ['selection']
      });
    });
  };
  if (typeof chrome.runtime?.getPlatformInfo === 'function') {
    chrome.runtime.getPlatformInfo((info) => {
      createMenus(info?.os === 'mac' ? 'Command+A' : 'Alt+A');
    });
  } else {
    createMenus('Alt+A');
  }

  // Automatically re-inject content script into already-open tabs after install/reload
  chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] }, (tabs) => {
    if (chrome.runtime.lastError || !tabs) return;
    for (const tab of tabs) {
      if (tab.id && isInjectableUrl(tab.url)) {
        chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['content.js']
        }).catch(() => {});
      }
    }
  });
});

// ============================================================================
// SYSTEM FOLDER CONVERSATION ARCHIVE & KONSOLE AUTOTYPE GENERATOR
// Writes encrypted/authenticated conversations & autotype scripts cleanly into
// ~/Downloads/<Subfolder>/ and any linked File System Access custom directory.
// ============================================================================

const DEFAULT_SAVE_SUBFOLDER = 'Antigravity-Copilot';
const CUSTOM_FOLDER_META_KEY = 'antigravityCustomFolderMeta';
const ARCHIVE_VAULT_PREFIX = 'antigravityConvArchive_';
const FOLDER_IDB_NAME = 'antigravity_folder_vault_v1';
const FOLDER_IDB_STORE = 'handles';
const FOLDER_IDB_RECORD = 'custom_dir_handle';

const antigravityDownloadIds = new Set();
const pendingDownloadByUrl = new Map();
const downloadFilenameById = new Map();
const writtenAutotypeScriptSubfolders = new Set();

if (chrome.downloads?.onDeterminingFilename?.addListener) {
  chrome.downloads.onDeterminingFilename.addListener((downloadItem, suggest) => {
    const extId = chrome.runtime?.id;
    const isOurs =
      (extId && downloadItem?.byExtensionId === extId) ||
      antigravityDownloadIds.has(downloadItem?.id) ||
      downloadFilenameById.has(downloadItem?.id) ||
      (downloadItem?.url && pendingDownloadByUrl.has(downloadItem.url));
    if (!isOurs) return;
    const targetName =
      downloadFilenameById.get(downloadItem.id) ||
      pendingDownloadByUrl.get(downloadItem.url) ||
      '';
    if (downloadItem?.url) pendingDownloadByUrl.delete(downloadItem.url);
    if (targetName) {
      try {
        suggest({ filename: targetName, conflictAction: 'overwrite' });
        return true;
      } catch {}
    }
  });
}

if (chrome.downloads?.onChanged?.addListener) {
  chrome.downloads.onChanged.addListener((delta) => {
    if (!delta || !antigravityDownloadIds.has(delta.id)) return;
    if (delta.state?.current === 'complete' || delta.state?.current === 'interrupted') {
      antigravityDownloadIds.delete(delta.id);
      downloadFilenameById.delete(delta.id);
      if (delta.state?.current === 'complete' && typeof chrome.downloads?.erase === 'function') {
        try {
          chrome.downloads.erase({ id: delta.id }, () => {});
        } catch {}
      }
    }
  });
}

async function getArchiveVaultStorageKey(sub) {
  const hashBuf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(sub)));
  const bytes = new Uint8Array(hashBuf).slice(0, 10);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${ARCHIVE_VAULT_PREFIX}${hex}`;
}

function buildArchiveVaultAad(sub) {
  const extId = chrome.runtime?.id || 'antigravity-local';
  return new TextEncoder().encode(`AGY-ARCHIVE-V1|${extId}|${sub}`);
}

async function getUserConversationArchive(sub) {
  if (!sub) return { conversations: [], latestAutotype: {} };
  const storageKey = await getArchiveVaultStorageKey(sub);
  const data = await storageGet('local', [storageKey]);
  const env = data[storageKey];
  if (!env || !env.ct || !env.iv) {
    return { conversations: [], latestAutotype: {} };
  }
  try {
    const masterKey = await getOrCreateDeviceMasterKey(false);
    if (!masterKey) return { conversations: [], latestAutotype: {} };
    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(env.iv), additionalData: buildArchiveVaultAad(sub) },
      masterKey,
      base64ToBytes(env.ct)
    );
    const parsed = JSON.parse(new TextDecoder().decode(plainBuf));
    return {
      conversations: Array.isArray(parsed?.conversations) ? parsed.conversations : [],
      latestAutotype: parsed?.latestAutotype && typeof parsed.latestAutotype === 'object' ? parsed.latestAutotype : {}
    };
  } catch {
    return { conversations: [], latestAutotype: {} };
  }
}

async function saveUserConversationArchive(sub, archive) {
  if (!sub) return;
  const normalized = {
    conversations: Array.isArray(archive?.conversations) ? archive.conversations.slice(0, 40) : [],
    latestAutotype: archive?.latestAutotype && typeof archive.latestAutotype === 'object' ? archive.latestAutotype : {}
  };
  const masterKey = await getOrCreateDeviceMasterKey(true);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plainBytes = new TextEncoder().encode(JSON.stringify(normalized));
  const ctBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: buildArchiveVaultAad(sub) },
    masterKey,
    plainBytes
  );
  const storageKey = await getArchiveVaultStorageKey(sub);
  await storageSet('local', {
    [storageKey]: {
      v: 1,
      iv: bytesToBase64(iv),
      ct: bytesToBase64(new Uint8Array(ctBuf)),
      count: normalized.conversations.length,
      updatedAt: Date.now()
    }
  });
}

function sanitizeSubfolderName(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/\.\./g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || DEFAULT_SAVE_SUBFOLDER;
}

function sanitizeFileSlug(raw, fallback = 'chat') {
  const cleaned = String(raw || '')
    .toLowerCase()
    .replace(/\.\./g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || fallback;
}

function normalizeAutoTypeText(raw) {
  return String(raw || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/[ \t]+\n/g, '\n');
}

function extractFencedCodeBlocks(markdownText) {
  const blocks = [];
  const re = /```(?:[A-Za-z0-9_+-]*)\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(String(markdownText || ''))) !== null) {
    const code = normalizeAutoTypeText(m[1]).trimEnd();
    if (code) blocks.push(code);
  }
  return blocks;
}

function isMacRuntime(platformHint = '') {
  if (platformHint) {
    return /^mac|darwin/i.test(String(platformHint));
  }
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(
    navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || ''
  );
}

function buildKonsoleAutoTypeCommand(rawText, delayMs = 12, platformHint = '') {
  const normalized = normalizeAutoTypeText(rawText).replace(/\n+$/, '');
  const b64 = bytesToBase64(new TextEncoder().encode(normalized));
  const safeDelay = Number.isFinite(Number(delayMs)) ? Math.max(1, Math.min(100, Math.round(Number(delayMs)))) : 12;
  if (isMacRuntime(platformHint)) {
    const delaySec = (safeDelay / 1000).toFixed(3);
    return `for i in 5 4 3 2 1; do printf "\\rTyping in %ss... " "$i"; sleep 1; done; echo "Go!"; osascript -e 'on run argv' -e 'set txt to do shell script "printf %s " & quoted form of (item 1 of argv) & " | base64 -D"' -e 'tell application "System Events"' -e 'repeat with c in characters of txt' -e 'if (c as text) is linefeed then' -e 'key code 36' -e 'else' -e 'keystroke (c as text)' -e 'end if' -e 'delay ${delaySec}' -e 'end repeat' -e 'end tell' -e 'end run' '${b64}'`;
  }
  return `for i in 5 4 3 2 1; do printf "\\rTyping in %ss... " "$i"; sleep 1; done; echo "Go!"; printf '%s' '${b64}' | base64 -d | xdotool type --clearmodifiers --delay ${safeDelay} --file -`;
}

function buildAutotypeShellScript() {
  return [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"',
    'MODE="${1:-code}"',
    'if [[ "$MODE" == "reply" ]]; then',
    '  SRC_FILE="$SCRIPT_DIR/latest-response.txt"',
    'elif [[ "$MODE" == "code" ]]; then',
    '  SRC_FILE="$SCRIPT_DIR/latest-code.txt"',
    'else',
    '  SRC_FILE="$1"',
    'fi',
    'if [[ ! -f "$SRC_FILE" ]]; then',
    '  echo "AutoType source file not found: $SRC_FILE" >&2',
    '  exit 1',
    'fi',
    'OS_NAME="$(uname -s)"',
    'if [[ "$OS_NAME" != "Darwin" ]] && ! command -v xdotool >/dev/null 2>&1; then',
    '  echo "xdotool is required on Linux. Install with: sudo apt install xdotool" >&2',
    '  exit 1',
    'fi',
    'echo "Click inside the paste-blocked website field now..."',
    'for i in 5 4 3 2 1; do',
    '  printf "\\rTyping %s in %ss... " "$(basename "$SRC_FILE")" "$i"',
    '  sleep 1',
    'done',
    'echo "Go!"',
    'if [[ "$OS_NAME" == "Darwin" ]]; then',
    '  osascript -e \'on run argv\' -e \'set txt to read (POSIX file (item 1 of argv)) as «class utf8»\' -e \'tell application "System Events"\' -e \'repeat with c in characters of txt\' -e \'if (c as text) is linefeed then\' -e \'key code 36\' -e \'else\' -e \'keystroke (c as text)\' -e \'end if\' -e \'delay 0.012\' -e \'end repeat\' -e \'end tell\' -e \'end run\' "$SRC_FILE"',
    'else',
    '  xdotool type --clearmodifiers --delay "${AUTOTYPE_DELAY:-12}" --file "$SRC_FILE"',
    'fi',
    'echo "Finished AutoType!"',
    ''
  ].join('\n');
}

async function openCustomFolderHandle() {
  if (typeof indexedDB === 'undefined') return null;
  try {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open(FOLDER_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains(FOLDER_IDB_STORE)) {
          d.createObjectStore(FOLDER_IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      const handle = await new Promise((resolve) => {
        const tx = db.transaction(FOLDER_IDB_STORE, 'readonly');
        const req = tx.objectStore(FOLDER_IDB_STORE).get(FOLDER_IDB_RECORD);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
      return handle;
    } finally {
      try { db.close(); } catch {}
    }
  } catch {
    return null;
  }
}

async function writeToCustomDirectory(subDir, filename, content) {
  try {
    const rootHandle = await openCustomFolderHandle();
    if (!rootHandle || typeof rootHandle.queryPermission !== 'function') return false;
    const perm = await rootHandle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') return false;
    let targetDir = rootHandle;
    if (subDir) {
      targetDir = await rootHandle.getDirectoryHandle(subDir, { create: true });
    }
    const fileHandle = await targetDir.getFileHandle(filename, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(content);
    await writable.close();
    return true;
  } catch {
    return false;
  }
}

function downloadFileToSubfolder(relativePath, content, mimeType = 'text/plain') {
  return new Promise((resolve) => {
    try {
      if (!chrome.downloads?.download) {
        resolve(false);
        return;
      }
      const bytes = new TextEncoder().encode(String(content ?? ''));
      const dataUrl = `data:${mimeType};charset=utf-8;base64,${bytesToBase64(bytes)}`;
      pendingDownloadByUrl.set(dataUrl, relativePath);
      chrome.downloads.download(
        {
          url: dataUrl,
          filename: relativePath,
          conflictAction: 'overwrite',
          saveAs: false
        },
        (downloadId) => {
          if (chrome.runtime?.lastError || !downloadId) {
            pendingDownloadByUrl.delete(dataUrl);
            resolve(false);
          } else {
            antigravityDownloadIds.add(downloadId);
            downloadFilenameById.set(downloadId, relativePath);
            setTimeout(() => pendingDownloadByUrl.delete(dataUrl), 5000);
            resolve(true);
          }
        }
      );
    } catch {
      resolve(false);
    }
  });
}

async function saveSystemFolderFile(subfolder, subDir, filename, content, mimeType = 'text/plain', { allowChromeDownload = false } = {}) {
  const safeSub = sanitizeSubfolderName(subfolder);
  const relPath = subDir ? `${safeSub}/${subDir}/${filename}` : `${safeSub}/${filename}`;
  const customOk = await writeToCustomDirectory(subDir, filename, content);
  let dlOk = false;
  // Never fire Chrome downloads automatically (avoids repeated desktop download popups/download.txt files);
  // only download when explicitly requested by user and no linked custom folder already wrote to disk.
  if (allowChromeDownload && !customOk) {
    dlOk = await downloadFileToSubfolder(relPath, content, mimeType);
  }
  return { dlOk, customOk, relPath };
}

async function ensureAutotypeScriptExists(subfolder, { allowChromeDownload = false } = {}) {
  const safeSub = sanitizeSubfolderName(subfolder);
  if (writtenAutotypeScriptSubfolders.has(safeSub)) return;
  const scriptText = buildAutotypeShellScript();
  const res = await saveSystemFolderFile(safeSub, 'autotype', 'autotype.sh', scriptText, 'text/x-shellscript', {
    allowChromeDownload
  });
  if (res.dlOk || res.customOk) {
    writtenAutotypeScriptSubfolders.add(safeSub);
  }
}

async function getFolderStatusInternal() {
  const authSession = await getVerifiedGmailSession();
  const [syncData, localData] = await Promise.all([
    storageGet('sync', ['autoSaveConversations', 'saveSubfolder']),
    storageGet('local', [CUSTOM_FOLDER_META_KEY])
  ]);
  const subfolder = sanitizeSubfolderName(syncData.saveSubfolder);
  const autoSaveConversations = syncData.autoSaveConversations !== undefined ? Boolean(syncData.autoSaveConversations) : true;
  const customFolderMeta = localData[CUSTOM_FOLDER_META_KEY] || null;
  const customFolderName = customFolderMeta?.name || '';
  return {
    ok: true,
    authenticated: Boolean(authSession.authenticated),
    autoSaveConversations,
    subfolder,
    defaultFolderPath: customFolderName ? `📁 ${customFolderName}` : `Silent Archive (${subfolder})`,
    customFolderName
  };
}

async function exportConversationToFolders(payload = {}) {
  const authSession = await getVerifiedGmailSession();
  if (!authSession.authenticated || !authSession.user?.id) {
    return {
      ok: false,
      status: 401,
      authRequired: true,
      error: authSession.error || 'Gmail sign-in required before saving conversations.'
    };
  }

  const syncData = await storageGet('sync', ['saveSubfolder']);
  const subfolder = sanitizeSubfolderName(payload.subfolder || syncData.saveSubfolder);
  const convId = sanitizeFileSlug(payload.conversationId, `conv-${Date.now()}`);
  const titleSlug = sanitizeFileSlug(payload.pageTitle || 'conversation', 'chat');
  const fileBase = `${convId}_${titleSlug}`;
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  const manualDownload = Boolean(payload.manualDownload);

  const mdLines = [
    `# Antigravity Conversation`,
    `- **Account**: ${authSession.user.email || authSession.user.id}`,
    `- **Model**: ${payload.model || 'gemini-4-hydrogen'}`,
    payload.pageTitle ? `- **Page**: ${payload.pageTitle}` : '',
    payload.pageUrl ? `- **URL**: ${payload.pageUrl}` : '',
    `- **Saved At**: ${new Date().toISOString()}`,
    '',
    '---',
    ''
  ].filter((l) => l !== '');

  for (const turn of messages) {
    const roleLabel = turn.role === 'user' ? '## 👤 User' : '## ✨ Antigravity';
    mdLines.push(roleLabel, '', String(turn.text || '').trim(), '');
  }
  const mdText = mdLines.join('\n');

  const jsonPayload = JSON.stringify(
    {
      conversationId: convId,
      account: authSession.user.email || authSession.user.id,
      model: payload.model || 'gemini-4-hydrogen',
      pageTitle: payload.pageTitle || '',
      pageUrl: payload.pageUrl || '',
      updatedAt: new Date().toISOString(),
      messages: messages.map((m) => ({
        role: m.role === 'user' ? 'user' : 'model',
        text: String(m.text || '')
      }))
    },
    null,
    2
  );

  // Always save silently into encrypted local conversation & AutoType archive (zero Chrome download popups)
  const archive = await getUserConversationArchive(authSession.user.id);
  const filteredConvs = archive.conversations.filter((c) => c.fileBase !== fileBase);
  filteredConvs.unshift({
    conversationId: convId,
    fileBase,
    pageTitle: payload.pageTitle || 'Conversation',
    updatedAt: Date.now(),
    mdText,
    jsonPayload
  });
  archive.conversations = filteredConvs.slice(0, 40);

  const latestReply = normalizeAutoTypeText(payload.latestReply || '');
  const codeBlocks = latestReply.trim() ? extractFencedCodeBlocks(latestReply) : [];
  if (latestReply.trim()) {
    archive.latestAutotype = {
      ...(archive.latestAutotype || {}),
      latestResponse: `${latestReply.trimEnd()}\n`,
      latestCode: codeBlocks.length > 0 ? `${codeBlocks[0]}\n` : archive.latestAutotype?.latestCode || '',
      updatedAt: Date.now()
    };
  }
  await saveUserConversationArchive(authSession.user.id, archive);

  // Silently sync to linked Custom Folder (if File System Access permission is granted),
  // and ONLY download the single Markdown transcript when user explicitly clicked "Export Chat Now".
  const writes = [
    ensureAutotypeScriptExists(subfolder, { allowChromeDownload: false }),
    saveSystemFolderFile(subfolder, 'conversations', `${fileBase}.md`, mdText, 'text/markdown', {
      allowChromeDownload: manualDownload
    }),
    saveSystemFolderFile(subfolder, 'conversations', `${fileBase}.json`, jsonPayload, 'application/json', {
      allowChromeDownload: false
    })
  ];

  if (latestReply.trim()) {
    writes.push(
      saveSystemFolderFile(subfolder, 'autotype', 'latest-response.txt', `${latestReply.trimEnd()}\n`, 'text/plain', {
        allowChromeDownload: false
      })
    );
    if (codeBlocks.length > 0) {
      writes.push(
        saveSystemFolderFile(subfolder, 'autotype', 'latest-code.txt', `${codeBlocks[0]}\n`, 'text/plain', {
          allowChromeDownload: false
        })
      );
    }
  }

  const writeResults = await Promise.all(writes);
  const mdWrite = writeResults[1];
  const savedMode = mdWrite?.customOk ? 'custom-folder' : mdWrite?.dlOk ? 'downloads' : 'internal-archive';

  const status = await getFolderStatusInternal();
  return {
    ok: true,
    savedMode,
    subfolder: status.subfolder,
    defaultFolderPath: status.defaultFolderPath,
    customFolderName: status.customFolderName,
    conversationFile: `${fileBase}.md`
  };
}

async function saveAutoTypeSnippetToFolders({ text = '', isCode = true, delayMs = 12, platform = '' } = {}) {
  const authSession = await getVerifiedGmailSession();
  if (!authSession.authenticated || !authSession.user?.id) {
    return {
      ok: false,
      status: 401,
      authRequired: true,
      error: authSession.error || 'Gmail sign-in required for AutoType.'
    };
  }
  const syncData = await storageGet('sync', ['saveSubfolder']);
  const subfolder = sanitizeSubfolderName(syncData.saveSubfolder);
  const normalized = normalizeAutoTypeText(text).trimEnd();
  if (!normalized) {
    return { ok: false, error: 'Nothing to AutoType.' };
  }

  const targetFile = isCode ? 'latest-code.txt' : 'latest-response.txt';
  const fileBody = `${normalized}\n`;

  const archive = await getUserConversationArchive(authSession.user.id);
  archive.latestAutotype = {
    ...(archive.latestAutotype || {}),
    [isCode ? 'latestCode' : 'latestResponse']: fileBody,
    updatedAt: Date.now()
  };

  await Promise.all([
    saveUserConversationArchive(authSession.user.id, archive),
    ensureAutotypeScriptExists(subfolder, { allowChromeDownload: false }),
    saveSystemFolderFile(subfolder, 'autotype', targetFile, fileBody, 'text/plain', {
      allowChromeDownload: false
    })
  ]);

  const status = await getFolderStatusInternal();
  const cmdFolder = status.customFolderName ? `~/${status.customFolderName}` : `~/Downloads/${subfolder}`;
  return {
    ok: true,
    subfolder,
    fileSaved: status.customFolderName ? `${status.customFolderName}/autotype/${targetFile}` : targetFile,
    konsoleCommand: buildKonsoleAutoTypeCommand(normalized, delayMs, platform),
    folderCommand: `bash ${cmdFolder}/autotype/autotype.sh ${isCode ? 'code' : 'reply'}`
  };
}

// Handle Gmail Authentication lifecycle, encrypted Brain memory, folder export, AutoType, screenshots, and Vault operations
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'GET_AUTH_STATE') {
    getAuthStateInternal()
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: redactSecrets(err?.message || 'Gmail auth state check failed') }));
    return true;
  }
  if (msg?.type === 'GMAIL_LOGIN') {
    performGmailLogin({
      email: msg.email || '',
      pin: msg.pin || ''
    })
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: redactSecrets(err?.message || 'Gmail sign-in failed') }));
    return true;
  }
  if (msg?.type === 'GMAIL_LOGOUT') {
    performGmailLogout()
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: redactSecrets(err?.message || 'Gmail sign-out failed') }));
    return true;
  }
  if (msg?.type === 'CAPTURE_SCREENSHOT') {
    getVerifiedGmailSession()
      .then((authSession) => {
        if (!authSession.authenticated) {
          sendResponse({
            ok: false,
            status: 401,
            authRequired: true,
            error: authSession.error || 'Gmail sign-in required for screen capture.'
          });
          return;
        }
        const windowId = sender.tab?.windowId;
        chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 85 }, (dataUrl) => {
          if (chrome.runtime.lastError || !dataUrl) {
            sendResponse({ ok: false, error: chrome.runtime.lastError?.message || 'Screen capture failed' });
          } else {
            const base64 = dataUrl.split(',')[1] || '';
            sendResponse({ ok: true, mimeType: 'image/jpeg', data: base64 });
          }
        });
      })
      .catch((err) => sendResponse({ ok: false, error: redactSecrets(err?.message || 'Screen capture failed') }));
    return true;
  }
  if (msg?.type === 'VERIFY_API_KEY') {
    getVerifiedGmailSession()
      .then((authSession) => {
        if (!authSession.authenticated) {
          return {
            ok: false,
            status: 401,
            authRequired: true,
            error: authSession.error || 'Gmail sign-in required before verifying an API key.'
          };
        }
        return verifyApiKey(msg.apiKey);
      })
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: redactSecrets(err?.message || 'Verification failed') }));
    return true;
  }
  if (msg?.type === 'GET_VAULT_STATUS') {
    getVaultStatusInternal()
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: redactSecrets(err?.message || 'Vault status check failed') }));
    return true;
  }
  if (msg?.type === 'SAVE_AND_LOCK_KEYS') {
    saveAndLockKeys({
      apiKey: msg.apiKey || '',
      backupApiKeys: msg.backupApiKeys,
      clearBackups: Boolean(msg.clearBackups)
    })
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: redactSecrets(err?.message || 'Failed to seal keys') }));
    return true;
  }
  if (msg?.type === 'RESET_VAULT') {
    resetVault({ includeFallbackCred: Boolean(msg.includeFallbackCred) })
      .then((state) => sendResponse({ ok: true, state, status: state.vaultStatus }))
      .catch((err) => sendResponse({ ok: false, error: redactSecrets(err?.message || 'Failed to reset vault') }));
    return true;
  }
  if (msg?.type === 'GET_BRAIN_MEMORIES') {
    getVerifiedGmailSession()
      .then(async (authSession) => {
        if (!authSession.authenticated || !authSession.user?.id) {
          return {
            ok: false,
            status: 401,
            authRequired: true,
            error: authSession.error || 'Gmail sign-in required to access Brain memory.'
          };
        }
        await migrateLegacyPlaintextBrainIfAny(authSession.user.id);
        const memories = await getUserBrainMemories(authSession.user.id);
        return { ok: true, memories };
      })
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: redactSecrets(err?.message || 'Failed to load Brain memory') }));
    return true;
  }
  if (msg?.type === 'SET_BRAIN_MEMORIES') {
    getVerifiedGmailSession()
      .then(async (authSession) => {
        if (!authSession.authenticated || !authSession.user?.id) {
          return {
            ok: false,
            status: 401,
            authRequired: true,
            error: authSession.error || 'Gmail sign-in required to save Brain memory.'
          };
        }
        const saved = await setUserBrainMemories(authSession.user.id, msg.memories);
        return { ok: true, memories: saved };
      })
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: redactSecrets(err?.message || 'Failed to save Brain memory') }));
    return true;
  }
  if (msg?.type === 'GET_FOLDER_STATUS') {
    getFolderStatusInternal()
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: redactSecrets(err?.message || 'Folder status check failed') }));
    return true;
  }
  if (msg?.type === 'SET_CUSTOM_FOLDER_META') {
    getVerifiedGmailSession()
      .then(async (authSession) => {
        if (!authSession.authenticated) {
          return { ok: false, status: 401, authRequired: true, error: 'Gmail sign-in required.' };
        }
        const name = String(msg.folderName || '').trim().slice(0, 120);
        if (name) {
          await storageSet('local', { [CUSTOM_FOLDER_META_KEY]: { name, linkedAt: Date.now() } });
        } else {
          await storageRemove('local', [CUSTOM_FOLDER_META_KEY]);
        }
        return getFolderStatusInternal();
      })
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: redactSecrets(err?.message || 'Failed to update folder link') }));
    return true;
  }
  if (msg?.type === 'OPEN_FOLDER_SETUP') {
    getVerifiedGmailSession()
      .then((authSession) => {
        if (!authSession.authenticated) {
          return { ok: false, status: 401, authRequired: true, error: 'Gmail sign-in required.' };
        }
        if (chrome.tabs?.create && chrome.runtime?.getURL) {
          chrome.tabs.create({ url: chrome.runtime.getURL('folder-setup.html') });
        }
        return { ok: true };
      })
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: redactSecrets(err?.message || 'Failed to open folder setup') }));
    return true;
  }
  if (msg?.type === 'GET_ARCHIVED_CONVERSATIONS') {
    getVerifiedGmailSession()
      .then(async (authSession) => {
        if (!authSession.authenticated || !authSession.user?.id) {
          return { ok: false, status: 401, authRequired: true, error: 'Gmail sign-in required.' };
        }
        const archive = await getUserConversationArchive(authSession.user.id);
        return {
          ok: true,
          conversations: archive.conversations,
          latestAutotype: archive.latestAutotype
        };
      })
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: redactSecrets(err?.message || 'Failed to read conversation archive') }));
    return true;
  }
  if (msg?.type === 'SAVE_CONVERSATION_EXPORT') {
    exportConversationToFolders(msg)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: redactSecrets(err?.message || 'Failed to save conversation') }));
    return true;
  }
  if (msg?.type === 'SAVE_AUTOTYPE_SNIPPET') {
    saveAutoTypeSnippetToFolders({
      text: msg.text || '',
      isCode: msg.isCode !== false,
      delayMs: msg.delayMs || 12,
      platform: msg.platform || ''
    })
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: redactSecrets(err?.message || 'Failed to prepare AutoType') }));
    return true;
  }
});

if (chrome.identity?.onSignInChanged?.addListener) {
  chrome.identity.onSignInChanged.addListener(() => {
    unhealthyModelUntil.clear();
    preferredFallbackByPrimary.clear();
    // Enforce live Chrome Gmail sign-out / account-switch lock immediately
    getVerifiedGmailSession().catch(() => {});
  });
}

function isInjectableUrl(url) {
  return Boolean(url && /^https?:\/\//i.test(url));
}

async function sendToTabOrInject(tab, payload) {
  if (!tab || !tab.id) return false;
  try {
    await chrome.tabs.sendMessage(tab.id, payload);
    return true;
  } catch {
    if (!isInjectableUrl(tab.url)) {
      return false;
    }
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['content.js']
      });
      await new Promise((r) => setTimeout(r, 60));
      await chrome.tabs.sendMessage(tab.id, payload);
      return true;
    } catch (err) {
      console.warn('Could not inject Antigravity Copilot into tab:', err);
      return false;
    }
  }
}

// Handle keyboard shortcuts (Alt+A)
chrome.commands.onCommand.addListener(async (command) => {
  if (command === 'toggle-overlay') {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.id) {
      await sendToTabOrInject(tab, { action: 'TOGGLE_OVERLAY', source: 'command' });
    }
  }
});

// Handle context menu clicks
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab || !tab.id) return;

  if (info.menuItemId === 'antigravity-toggle') {
    await sendToTabOrInject(tab, { action: 'TOGGLE_OVERLAY', source: 'contextMenu' });
  } else if (info.menuItemId === 'antigravity-summarize') {
    await sendToTabOrInject(tab, { action: 'TRIGGER_ACTION', subAction: 'SUMMARIZE' });
  } else if (info.menuItemId === 'antigravity-explain-selection') {
    await sendToTabOrInject(tab, {
      action: 'TRIGGER_ACTION',
      subAction: 'EXPLAIN_SELECTION',
      selectionText: info.selectionText || ''
    });
  }
});

async function callStreamGenerate({ apiKey, modelName, requestBody, signal }) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:streamGenerateContent?alt=sse`;
  return fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey
    },
    body: JSON.stringify(requestBody),
    signal
  });
}

function compactAttachedContextText(text, maxChars = 1800) {
  const s = String(text || '');
  if (s.length <= maxChars || !s.includes('[Attached Context:')) {
    return s;
  }
  const head = Math.floor(maxChars * 0.65);
  const tail = maxChars - head;
  return `${s.slice(0, head)}\n\n...[context auto-compacted for recovery]...\n\n${s.slice(-tail)}`;
}

/** Normalize multiturn payload so role alternation, empty parts, and context overflows never cause repeat 400 errors. */
function sanitizeContentsForGemini(rawContents, { compactContext = false, inlineInstruction = '' } = {}) {
  const turns = Array.isArray(rawContents) ? rawContents : [];
  const normalized = [];

  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i];
    if (!turn || typeof turn !== 'object') continue;
    const role = turn.role === 'model' ? 'model' : 'user';
    const rawParts = Array.isArray(turn.parts) ? turn.parts : [];
    const isLastTurn = i === turns.length - 1;
    const parts = [];

    for (const part of rawParts) {
      if (!part || typeof part !== 'object') continue;
      if (typeof part.text === 'string') {
        const cleanedText = compactContext ? compactAttachedContextText(part.text) : part.text;
        if (cleanedText.trim()) {
          parts.push({ text: cleanedText });
        }
      } else if (part.inlineData && part.inlineData.data) {
        if (!compactContext || isLastTurn) {
          parts.push({
            inlineData: {
              mimeType: part.inlineData.mimeType || 'image/jpeg',
              data: part.inlineData.data
            }
          });
        }
      }
    }

    if (parts.length === 0) continue;
    const prev = normalized[normalized.length - 1];
    if (prev && prev.role === role) {
      prev.parts.push(...parts);
    } else {
      normalized.push({ role, parts });
    }
  }

  while (normalized.length > 0 && normalized[0].role !== 'user') {
    normalized.shift();
  }

  if (inlineInstruction && normalized.length > 0) {
    const firstTurn = normalized[0];
    const firstTextIdx = firstTurn.parts.findIndex((p) => typeof p.text === 'string');
    const prefix = `[System Guidance]\n${inlineInstruction}\n\n`;
    if (firstTextIdx >= 0) {
      firstTurn.parts[firstTextIdx] = { text: `${prefix}${firstTurn.parts[firstTextIdx].text}` };
    } else {
      firstTurn.parts.unshift({ text: prefix });
    }
  }

  return normalized;
}

async function attemptModelStream({ apiKey, modelName, requestBody, signal, port, maxAttempts, statusMsgType = 'STATUS' }) {
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let response;
    try {
      response = await callStreamGenerate({ apiKey, modelName, requestBody, signal });
    } catch (networkErr) {
      if (networkErr?.name === 'AbortError' || signal?.aborted) {
        throw networkErr;
      }
      const detail = networkErr?.message || 'Network request failed';
      lastError = {
        status: 503,
        reason: 'NETWORK_ERROR',
        detail,
        retryMs: null,
        message: formatGeminiError(503, detail, 'NETWORK_ERROR')
      };
      if (attempt < maxAttempts) {
        safePost(port, {
          type: statusMsgType,
          text: `Network hiccup on ${modelName} — retrying (${attempt}/${maxAttempts - 1})...`
        });
        await sleepWithAbort(attempt === 1 ? 800 : 1800, signal);
        continue;
      }
      return { ok: false, error: lastError };
    }

    if (response.ok) {
      return { ok: true, response };
    }

    const { detail, reason, retryMs } = await parseGeminiError(response);
    lastError = {
      status: response.status,
      reason,
      detail,
      retryMs,
      message: formatGeminiError(response.status, detail, reason)
    };

    if (RETRYABLE_STATUSES.has(response.status) && attempt < maxAttempts) {
      const delayMs = response.status === 429 && retryMs && retryMs <= 8000
        ? retryMs
        : (attempt === 1 ? 800 : 1800);
      safePost(port, {
        type: statusMsgType,
        text: `${response.status === 429 ? 'Rate limit' : 'High demand'} on ${modelName} (${response.status}) — retrying (${attempt}/${maxAttempts - 1})...`
      });
      await sleepWithAbort(delayMs, signal);
      continue;
    }

    return { ok: false, error: lastError };
  }

  return { ok: false, error: lastError };
}

// Sequential fallback used on 429 rate-limits so we never burst RPM across 8 models at once
async function trySequentialFallbackModels({ apiKey, keyId, models, requestBody, parentSignal, port, statusMsgType = 'STATUS' }) {
  let lastErr = null;
  for (const modelName of models) {
    if (parentSignal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    safePost(port, {
      type: statusMsgType,
      text: `Switching to ${modelName}...`
    });
    const res = await attemptModelStream({
      apiKey,
      modelName,
      requestBody,
      signal: parentSignal,
      port,
      maxAttempts: 1,
      statusMsgType
    });
    if (res.ok) {
      unhealthyModelUntil.delete(`${keyId}::${modelName}`);
      return { ok: true, modelName, response: res.response };
    }
    lastErr = res.error;
    if (isFallbackableError(res.error)) {
      markModelUnhealthy(keyId, modelName, res.error.status, res.error.detail || res.error.message, res.error.retryMs);
      continue;
    }
    // Auth/payload errors that are not model-specific stop sequential key sweep
    return { ok: false, error: lastErr, fatalForKey: true };
  }
  return { ok: false, error: lastErr };
}

async function raceFallbackModels({ apiKey, keyId, models, requestBody, parentSignal }) {
  if (!models || models.length === 0) {
    return { ok: false, error: { status: 503, message: 'All models are currently busy.' } };
  }

  const controllers = [];
  const onParentAbort = () => {
    for (const c of controllers) {
      try { c.abort(); } catch {}
    }
  };
  parentSignal?.addEventListener('abort', onParentAbort, { once: true });

  let lastErr = null;
  try {
    const attempts = models.map(async (modelName) => {
      const childController = new AbortController();
      controllers.push(childController);

      let response;
      try {
        response = await callStreamGenerate({
          apiKey,
          modelName,
          requestBody,
          signal: childController.signal
        });
      } catch (networkErr) {
        if (networkErr?.name === 'AbortError' || childController.signal.aborted || parentSignal?.aborted) {
          throw networkErr;
        }
        const detail = networkErr?.message || 'Network request failed';
        const netErr = {
          status: 503,
          reason: 'NETWORK_ERROR',
          detail,
          retryMs: null,
          message: formatGeminiError(503, detail, 'NETWORK_ERROR')
        };
        markModelUnhealthy(keyId, modelName, 503, detail, null);
        lastErr = netErr;
        throw netErr;
      }

      if (response.ok) {
        return { modelName, response, controller: childController };
      }

      const { detail, reason, retryMs } = await parseGeminiError(response);
      const errObj = {
        status: response.status,
        reason,
        detail,
        retryMs,
        message: formatGeminiError(response.status, detail, reason)
      };
      if (isFallbackableError(errObj)) {
        markModelUnhealthy(keyId, modelName, response.status, detail, retryMs);
      }
      lastErr = errObj;
      throw errObj;
    });

    const winner = await Promise.any(attempts);
    for (const c of controllers) {
      if (c !== winner.controller) {
        try { c.abort(); } catch {}
      }
    }
    unhealthyModelUntil.delete(`${keyId}::${winner.modelName}`);
    return { ok: true, modelName: winner.modelName, response: winner.response };
  } catch (err) {
    parentSignal?.removeEventListener('abort', onParentAbort);
    if (parentSignal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const firstErr = (err?.errors && err.errors[0]) || lastErr;
    return {
      ok: false,
      error: firstErr || { status: 503, message: 'All models are currently experiencing high demand.' }
    };
  }
}

async function acquireStreamForKey({ apiKey, primaryModel, fallbackCandidates, requestBody, signal, port, useFallback, bypassCooldown, statusMsgType = 'STATUS' }) {
  const keyId = getKeyId(apiKey);
  if (bypassCooldown) {
    unhealthyModelUntil.delete(`${keyId}::${primaryModel}`);
  }

  let finalError = null;
  let shouldTryFallback = false;

  if (useFallback && !bypassCooldown && getCooldownRemaining(keyId, primaryModel) > 0) {
    shouldTryFallback = true;
  } else {
    const result = await attemptModelStream({
      apiKey,
      modelName: primaryModel,
      requestBody,
      signal,
      port,
      maxAttempts: useFallback ? 1 : 2,
      statusMsgType
    });
    if (result.ok) {
      unhealthyModelUntil.delete(`${keyId}::${primaryModel}`);
      preferredFallbackByPrimary.delete(`${keyId}::${primaryModel}`);
      return { ok: true, modelName: primaryModel, response: result.response, keyId };
    }
    finalError = result.error;
    if (!useFallback || !isFallbackableError(finalError)) {
      return { ok: false, error: finalError };
    }
    markModelUnhealthy(keyId, primaryModel, finalError.status, finalError.detail || finalError.message, finalError.retryMs);
    shouldTryFallback = true;
  }

  if (shouldTryFallback) {
    const prefKey = `${keyId}::${primaryModel}`;
    const preferred = preferredFallbackByPrimary.get(prefKey);
    if (preferred && getCooldownRemaining(keyId, preferred) === 0) {
      const prefResult = await attemptModelStream({
        apiKey,
        modelName: preferred,
        requestBody,
        signal,
        port,
        maxAttempts: 1,
        statusMsgType
      });
      if (prefResult.ok) {
        unhealthyModelUntil.delete(`${keyId}::${preferred}`);
        return { ok: true, modelName: preferred, response: prefResult.response, keyId };
      }
      finalError = prefResult.error;
      if (!isFallbackableError(finalError)) {
        return { ok: false, error: finalError };
      }
      markModelUnhealthy(keyId, preferred, finalError.status, finalError.detail || finalError.message, finalError.retryMs);
    }

    const healthyPool = fallbackCandidates.filter((m) => m !== preferred && getCooldownRemaining(keyId, m) === 0);
    const pool = healthyPool.length > 0 ? healthyPool : fallbackCandidates;

    if (finalError?.status === 429) {
      // Rate limit: walk sequentially so we don't multiply RPM/TPM bursts across models
      const seqResult = await trySequentialFallbackModels({
        apiKey,
        keyId,
        models: pool,
        requestBody,
        parentSignal: signal,
        port,
        statusMsgType
      });
      if (seqResult.ok) {
        return { ok: true, modelName: seqResult.modelName, response: seqResult.response, keyId };
      }
      finalError = seqResult.error || finalError;
    } else {
      // Overload (503/504/404): fast parallel race on top 3 candidates, then sequential remainder
      const raceSlice = pool.slice(0, 3);
      const tailSlice = pool.slice(3);

      safePost(port, {
        type: statusMsgType,
        text: `Fast-switching from ${primaryModel}...`
      });

      const raceResult = await raceFallbackModels({
        apiKey,
        keyId,
        models: raceSlice,
        requestBody,
        parentSignal: signal
      });
      if (raceResult.ok) {
        return { ok: true, modelName: raceResult.modelName, response: raceResult.response, keyId };
      }
      finalError = raceResult.error || finalError;

      if (tailSlice.length > 0 && isFallbackableError(finalError)) {
        const tailResult = await trySequentialFallbackModels({
          apiKey,
          keyId,
          models: tailSlice,
          requestBody,
          parentSignal: signal,
          port,
          statusMsgType
        });
        if (tailResult.ok) {
          return { ok: true, modelName: tailResult.modelName, response: tailResult.response, keyId };
        }
        finalError = tailResult.error || finalError;
      }
    }
  }

  return { ok: false, error: finalError };
}

/** Shared stream acquisition + payload auto-healing + bounded 429/503 recovery for GENERATE and VERIFY_DRAFT. */
async function resolveGeminiStream({
  keyPool,
  primaryModel,
  fallbackCandidates,
  contents,
  resolvedInstruction,
  signal,
  port,
  useFallback,
  bypassCooldown,
  maxRecoveryCycles = 2,
  statusMsgType = 'STATUS'
}) {
  const buildBody = ({ compactContext = false, inlineSystem = false } = {}) => {
    const sanitized = sanitizeContentsForGemini(contents, {
      compactContext,
      inlineInstruction: inlineSystem ? resolvedInstruction : ''
    });
    const body = {
      contents: sanitized,
      generationConfig: {
        maxOutputTokens: 32768
      }
    };
    if (resolvedInstruction && !inlineSystem) {
      body.systemInstruction = {
        parts: [{ text: resolvedInstruction }]
      };
    }
    return body;
  };

  let requestBody = buildBody();
  let activeResponse = null;
  let usedModel = primaryModel;
  let usedKeyId = getKeyId(keyPool[0]);
  let finalError = null;

  const tryKeyPoolOnce = async (bodyToTry) => {
    for (let kIdx = 0; kIdx < keyPool.length; kIdx++) {
      const keyCandidate = keyPool[kIdx];
      if (kIdx > 0) {
        safePost(port, {
          type: statusMsgType,
          text: `Quota reached on primary key — trying backup key #${kIdx + 1}...`
        });
      }
      const res = await acquireStreamForKey({
        apiKey: keyCandidate,
        primaryModel,
        fallbackCandidates,
        requestBody: bodyToTry,
        signal,
        port,
        useFallback,
        bypassCooldown: kIdx === 0 && Boolean(bypassCooldown),
        statusMsgType
      });
      if (res.ok) {
        return res;
      }
      finalError = res.error || finalError;
    }
    return null;
  };

  const firstWin = await tryKeyPoolOnce(requestBody);
  if (firstWin) {
    activeResponse = firstWin.response;
    usedModel = firstWin.modelName;
    usedKeyId = firstWin.keyId;
  } else if (isPayloadOrCompatError(finalError?.status, finalError?.detail || finalError?.message, finalError?.reason)) {
    const needInlineSys = /system_instruction|developer instruction|system instruction/i.test(
      `${finalError?.detail || ''} ${finalError?.message || ''}`
    );
    safePost(port, {
      type: statusMsgType,
      text: 'Auto-compacting context & fixing payload format before retrying...'
    });
    requestBody = buildBody({ compactContext: true, inlineSystem: needInlineSys });
    const healedWin = await tryKeyPoolOnce(requestBody);
    if (healedWin) {
      activeResponse = healedWin.response;
      usedModel = healedWin.modelName;
      usedKeyId = healedWin.keyId;
    }
  }

  // Bounded automatic wait-and-retry recovery on transient 408/429/503/network spikes when no model succeeded
  const recoveryModels = [primaryModel, ...fallbackCandidates];
  for (let cycle = 1; !activeResponse && cycle <= maxRecoveryCycles; cycle++) {
    if (!RETRYABLE_STATUSES.has(finalError?.status) || isDailyQuotaMessage(finalError?.detail || finalError?.message, finalError?.reason)) {
      break;
    }
    const serverHintMs = Number.isFinite(finalError?.retryMs) ? finalError.retryMs : null;
    if (serverHintMs !== null && serverHintMs > 20000) {
      break;
    }
    const waitMs = serverHintMs !== null
      ? Math.min(Math.max(serverHintMs, 50), 15000)
      : (cycle === 1 ? 3500 : 7500);
    const waitSecs = Math.max(1, Math.ceil(waitMs / 1000));

    safePost(port, {
      type: statusMsgType,
      text: `Rate limit burst — retrying automatically in ${waitSecs}s (${cycle}/${maxRecoveryCycles})...`
    });
    await sleepWithAbort(waitMs, signal);

    const uniqueRetry = useFallback
      ? Array.from(new Set(['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.8-flash', 'gemini-4-hydrogen', ...recoveryModels])).slice(0, 5)
      : [primaryModel];
    for (const keyCandidate of keyPool) {
      const seqRetry = await trySequentialFallbackModels({
        apiKey: keyCandidate,
        keyId: getKeyId(keyCandidate),
        models: uniqueRetry,
        requestBody,
        parentSignal: signal,
        port,
        statusMsgType
      });
      if (seqRetry.ok) {
        activeResponse = seqRetry.response;
        usedModel = seqRetry.modelName;
        usedKeyId = getKeyId(keyCandidate);
        break;
      }
      finalError = seqRetry.error || finalError;
    }
  }

  return { activeResponse, usedModel, usedKeyId, finalError, requestBody };
}

/** Shared SSE line reader returning aggregated visible text and finish metadata. */
async function readSseStream(response, onTextChunk) {
  let fullText = '';
  let finishReason = '';
  let emittedChars = 0;

  function processLine(line) {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith('data: ')) return;
    const jsonStr = trimmed.slice(6).trim();
    if (jsonStr === '[DONE]') return;

    try {
      const data = JSON.parse(jsonStr);
      const candidate = data.candidates?.[0];
      const parts = candidate?.content?.parts || [];
      for (const part of parts) {
        if (part.text && !part.thought) {
          fullText += part.text;
          emittedChars += part.text.length;
          if (onTextChunk) onTextChunk(part.text);
        }
      }
      if (candidate?.finishReason) {
        finishReason = candidate.finishReason;
      }
    } catch (e) {
      console.warn('Failed to parse SSE line:', jsonStr, e);
    }
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) {
      processLine(line);
    }
  }

  buffer += decoder.decode();
  if (buffer.trim()) {
    for (const trailingLine of buffer.split('\n')) {
      processLine(trailingLine);
    }
  }

  return { fullText, finishReason, emittedChars };
}

function buildVerifierRequest({ draftText, userPrompt, lastUserParts, mistakeGuards, failedAttempts, focusFeedback }) {
  const systemInstruction = [
    'You are an adversarial Senior Auditor & Verification Engine for Antigravity Copilot.',
    'Your job is to rigorously re-verify Antigravity\'s DRAFT ANSWER BEFORE the user trusts it, fix ANY bug or mistake cleanly, and produce a permanent anti-repeat rule if an error is found.',
    'Audit checklist:',
    '1. MATH/SCIENCE: Independently recompute every equation, sign, fraction, matrix operation, integral/derivative, and final numerical answer.',
    '2. CODE & COMMANDS: Trace syntax, variable names, imports, edge cases, off-by-one bugs, shell quoting, and API correctness. NEVER inject any xdotool, Konsole countdown, or AutoType command unless USER REQUEST explicitly asked for AutoType or paste-blocked typing.',
    '3. VISION & CONTEXT: Verify every figure, error message, or requirement against the user request and any attached image/screenshot.',
    '4. NON-REPEAT COMPLIANCE: Ensure the draft did NOT repeat any entry in FAILED ATTEMPTS or violate any MISTAKE GUARD RULE.',
    '5. Respond ONLY with a valid JSON object (no surrounding chatter) matching this exact schema:',
    '{"verdict":"PASS"|"CORRECTED","issuesFound":["concise bug description"],"correctedResponse":"complete corrected Markdown answer when verdict is CORRECTED, else empty string","mistakeRule":"concise reusable Mistake Guard rule (max 220 chars) so this error is never repeated, or empty string when PASS"}'
  ].join('\n');

  const blocks = [];
  if (Array.isArray(mistakeGuards) && mistakeGuards.length > 0) {
    blocks.push(
      `[ACTIVE MISTAKE GUARD RULES]\n${mistakeGuards.slice(0, 25).map((g, i) => `${i + 1}. ${g}`).join('\n')}`
    );
  }
  if (Array.isArray(failedAttempts) && failedAttempts.length > 0) {
    blocks.push(
      `[FAILED ATTEMPTS PREVIOUSLY REJECTED — MUST NOT REPEAT]\n${failedAttempts
        .slice(-5)
        .map((f, i) => `${i + 1}. Error/Feedback: ${f.errorReport}\n   Failed draft snippet: ${f.badSnippet}`)
        .join('\n')}`
    );
  }
  if (focusFeedback) {
    blocks.push(`[USER REPORTED ISSUE / FOCUS]\n${String(focusFeedback).slice(0, 1200)}`);
  }
  blocks.push(`[USER REQUEST]\n${String(userPrompt || '').slice(0, 6000)}`);
  blocks.push(`[DRAFT ANSWER TO AUDIT]\n${String(draftText || '').slice(0, 14000)}`);
  blocks.push('Audit carefully and return strictly valid JSON:');

  const parts = [];
  if (Array.isArray(lastUserParts)) {
    let imageCount = 0;
    for (const p of lastUserParts) {
      if (p?.inlineData?.data && imageCount < 2) {
        imageCount += 1;
        parts.push({
          inlineData: {
            mimeType: p.inlineData.mimeType || 'image/jpeg',
            data: p.inlineData.data
          }
        });
      }
    }
  }
  parts.push({ text: blocks.join('\n\n') });

  return {
    systemInstruction,
    contents: [{ role: 'user', parts }]
  };
}

function extractBalancedJsonObjects(text) {
  const candidates = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escapeNext = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escapeNext) {
      escapeNext = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escapeNext = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        candidates.push(text.slice(start, i + 1));
        start = -1;
      }
    }
  }
  return candidates;
}

function parseVerifierJson(rawText) {
  const txt = String(rawText || '').trim();
  if (!txt) return null;

  const strippedOuter = txt.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const candidates = Array.from(
    new Set([strippedOuter, txt, ...extractBalancedJsonObjects(strippedOuter), ...extractBalancedJsonObjects(txt)])
  ).filter(Boolean);

  let parsed = null;
  for (const candidate of candidates) {
    try {
      const obj = JSON.parse(candidate);
      if (obj && typeof obj === 'object' && obj.verdict !== undefined) {
        parsed = obj;
        break;
      }
    } catch {
      // Try next JSON candidate
    }
  }
  if (!parsed) return null;

  const rawVerdict = String(parsed.verdict || '').toUpperCase().trim();
  const verdict = rawVerdict === 'CORRECTED' || rawVerdict === 'FIXED' || rawVerdict === 'FIX'
    ? 'CORRECTED'
    : rawVerdict === 'PASS' || rawVerdict === 'OK' || rawVerdict === 'VERIFIED'
      ? 'PASS'
      : null;
  if (!verdict) return null;

  const issuesFound = Array.isArray(parsed.issuesFound)
    ? parsed.issuesFound.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 6)
    : [];
  const correctedResponse = typeof parsed.correctedResponse === 'string'
    ? parsed.correctedResponse.trim()
    : '';
  const mistakeRule = typeof parsed.mistakeRule === 'string'
    ? parsed.mistakeRule.replace(/\s+/g, ' ').trim().slice(0, 320)
    : '';

  return {
    verdict: verdict === 'CORRECTED' && correctedResponse ? 'CORRECTED' : 'PASS',
    issuesFound,
    correctedResponse,
    mistakeRule
  };
}

// Stream + Self-Verification handler for Gemini API calls from content scripts
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'gemini-stream') return;

  const abortController = new AbortController();
  let isDisconnected = false;

  port.onDisconnect.addListener(() => {
    isDisconnected = true;
    abortController.abort();
  });

  port.onMessage.addListener(async (msg) => {
    if (msg?.type !== 'GENERATE' && msg?.type !== 'VERIFY_DRAFT') return;

    const unsealed = await unsealVaultKeys();
    if (!unsealed.ok) {
      if (msg.type === 'VERIFY_DRAFT') {
        safePost(port, {
          type: 'VERIFY_RESULT',
          ok: false,
          verdict: 'SKIPPED',
          authRequired: Boolean(unsealed.authRequired),
          error: redactSecrets(unsealed.error)
        });
      } else {
        safePost(port, {
          type: 'ERROR',
          status: unsealed.status || 403,
          authRequired: Boolean(unsealed.authRequired),
          needsBind: Boolean(unsealed.needsBind),
          needsKey: Boolean(unsealed.needsKey),
          accountMismatch: Boolean(unsealed.accountMismatch),
          error: redactSecrets(unsealed.error)
        });
      }
      return;
    }

    const cleanKey = unsealed.primary;
    const keyFormatError = validateApiKeyFormat(cleanKey);
    if (keyFormatError) {
      if (msg.type === 'VERIFY_DRAFT') {
        safePost(port, { type: 'VERIFY_RESULT', ok: false, verdict: 'SKIPPED', error: keyFormatError });
      } else {
        safePost(port, { type: 'ERROR', status: 400, needsKey: true, error: keyFormatError });
      }
      return;
    }

    const keyPool = [cleanKey, ...unsealed.backups.filter((k) => k && k !== cleanKey)];

    if (msg.type === 'VERIFY_DRAFT') {
      try {
        const draftModel = sanitizeModel(msg.draftModel);
        const useFallback = msg.autoFallback !== false;
        const peerModel = useFallback
          ? (draftModel === 'gemini-4-hydrogen' ? 'gemini-3.8-flash' : 'gemini-4-hydrogen')
          : draftModel;
        const verifierPrimary = peerModel;
        const verifierFallbacks = useFallback
          ? Array.from(new Set([draftModel, ...getFallbackChain(verifierPrimary)])).filter((m) => m !== verifierPrimary)
          : [];

        const verifierReq = buildVerifierRequest({
          draftText: msg.draftText,
          userPrompt: msg.userPrompt,
          lastUserParts: msg.lastUserParts,
          mistakeGuards: msg.mistakeGuards,
          failedAttempts: msg.failedAttempts,
          focusFeedback: msg.focusFeedback
        });

        safePost(port, {
          type: 'VERIFY_STATUS',
          text: `Re-verifying answer (${verifierPrimary})...`
        });

        const { activeResponse, usedModel, finalError } = await resolveGeminiStream({
          keyPool,
          primaryModel: verifierPrimary,
          fallbackCandidates: verifierFallbacks,
          contents: verifierReq.contents,
          resolvedInstruction: verifierReq.systemInstruction,
          signal: abortController.signal,
          port,
          useFallback,
          bypassCooldown: Boolean(msg.manual),
          maxRecoveryCycles: msg.manual ? 1 : 0,
          statusMsgType: 'VERIFY_STATUS'
        });

        if (!activeResponse) {
          safePost(port, {
            type: 'VERIFY_RESULT',
            ok: false,
            verdict: 'SKIPPED',
            error: redactSecrets(finalError?.message || 'Re-verification temporarily unavailable.')
          });
          return;
        }

        const { fullText } = await readSseStream(activeResponse, null);
        const parsed = parseVerifierJson(fullText);
        if (!parsed) {
          safePost(port, {
            type: 'VERIFY_RESULT',
            ok: false,
            verdict: 'SKIPPED',
            error: 'Verifier returned non-structured feedback; keeping original answer.'
          });
          return;
        }

        const isSameAsDraft =
          parsed.verdict === 'CORRECTED' &&
          parsed.correctedResponse.trim() === String(msg.draftText || '').trim();

        safePost(port, {
          type: 'VERIFY_RESULT',
          ok: true,
          verdict: isSameAsDraft ? 'PASS' : parsed.verdict,
          issuesFound: isSameAsDraft ? [] : parsed.issuesFound,
          correctedResponse: isSameAsDraft ? '' : parsed.correctedResponse,
          mistakeRule: parsed.mistakeRule,
          verifierModel: usedModel
        });
      } catch (err) {
        if (err?.name !== 'AbortError') {
          safePost(port, {
            type: 'VERIFY_RESULT',
            ok: false,
            verdict: 'SKIPPED',
            error: redactSecrets(err?.message || 'Verification interrupted.')
          });
        }
      }
      return;
    }

    // Standard Streaming Generation (msg.type === 'GENERATE')
    const { model, contents, systemInstruction, autoFallback, bypassCooldown } = msg;

    try {
      const primaryModel = sanitizeModel(model);
      const useFallback = autoFallback !== false;
      const fallbackCandidates = getFallbackChain(primaryModel);
      const resolvedInstruction = sanitizeInstruction(systemInstruction);

      let { activeResponse, usedModel, usedKeyId, finalError } = await resolveGeminiStream({
        keyPool,
        primaryModel,
        fallbackCandidates,
        contents,
        resolvedInstruction,
        signal: abortController.signal,
        port,
        useFallback,
        bypassCooldown,
        maxRecoveryCycles: 2,
        statusMsgType: 'STATUS'
      });

      if (!activeResponse) {
        safePost(port, {
          type: 'ERROR',
          status: finalError?.status || 500,
          retryAfterMs: Number.isFinite(finalError?.retryMs) ? finalError.retryMs : 0,
          error: redactSecrets(finalError?.message || 'Unable to reach Gemini API right now.')
        });
        return;
      }

      if (usedModel !== primaryModel) {
        preferredFallbackByPrimary.set(`${usedKeyId}::${primaryModel}`, usedModel);
        safePost(port, {
          type: 'FALLBACK_USED',
          fromModel: primaryModel,
          toModel: usedModel
        });
      }

      let sseResult = await readSseStream(activeResponse, (chunkText) => {
        safePost(port, { type: 'CHUNK', text: chunkText });
      });

      // Self-heal empty 0-token streams automatically with one healthy fallback retry
      if (
        sseResult.emittedChars === 0 &&
        !isDisconnected &&
        !abortController.signal.aborted &&
        useFallback
      ) {
        markModelUnhealthy(usedKeyId, usedModel, 503, 'Empty response stream');
        const altCandidates = fallbackCandidates.filter((m) => m !== usedModel);
        if (altCandidates.length > 0) {
          safePost(port, {
            type: 'STATUS',
            text: `Empty output on ${usedModel} — auto-retrying on ${altCandidates[0]}...`
          });
          const recovery = await resolveGeminiStream({
            keyPool,
            primaryModel: altCandidates[0],
            fallbackCandidates: altCandidates.slice(1),
            contents,
            resolvedInstruction,
            signal: abortController.signal,
            port,
            useFallback: true,
            bypassCooldown: false,
            maxRecoveryCycles: 0,
            statusMsgType: 'STATUS'
          });
          if (recovery.activeResponse) {
            preferredFallbackByPrimary.set(`${recovery.usedKeyId}::${primaryModel}`, recovery.usedModel);
            safePost(port, {
              type: 'FALLBACK_USED',
              fromModel: usedModel,
              toModel: recovery.usedModel
            });
            sseResult = await readSseStream(recovery.activeResponse, (chunkText) => {
              safePost(port, { type: 'CHUNK', text: chunkText });
            });
          }
        }
      }

      if (sseResult.finishReason && sseResult.finishReason === 'SAFETY') {
        safePost(port, { type: 'CHUNK', text: '\n\n*[Response ended due to safety filters]*' });
      }

      if (!isDisconnected) {
        safePost(port, { type: 'DONE' });
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        console.log('Stream generation aborted by user.');
      } else {
        safePost(port, {
          type: 'ERROR',
          error: redactSecrets(err.message || 'Network error communicating with Gemini API')
        });
      }
    }
  });
});
