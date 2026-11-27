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

const FALLBACK_CHAINS = {
  'gemini-4-neon': ['gemini-4-hydrogen', 'gemini-3.8-pro', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'],
  'gemini-4-carbon': ['gemini-4-hydrogen', 'gemini-3.8-pro', 'gemini-3.8-flash'],
  'gemini-4-hydrogen': ['gemini-3.8-flash', 'gemini-4-argon', 'gemini-3.5-flash-lite'],
  'gemini-4-argon': ['gemini-3.8-flash', 'gemini-3.5-flash-lite'],
  'gemini-3.8-pro': ['gemini-3.8-flash', 'gemini-3.5-flash-lite'],
  'gemini-3.8-flash': ['gemini-3.5-flash-lite'],
  'gemini-3.5-flash-lite': ['gemini-3.8-flash']
};

const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);
const FALLBACK_STATUSES = new Set([429, 500, 502, 503, 504, 404]);

// Fast-bypass cache: avoids re-hitting overloaded/unavailable models on every turn
const unhealthyModelUntil = new Map();
const preferredFallbackByPrimary = new Map();
const COOLDOWN_OVERLOAD_MS = 2 * 60 * 1000;
const COOLDOWN_NOT_FOUND_MS = 10 * 60 * 1000;

function isModelInCooldown(modelName) {
  const until = unhealthyModelUntil.get(modelName);
  if (!until) return false;
  if (Date.now() >= until) {
    unhealthyModelUntil.delete(modelName);
    return false;
  }
  return true;
}

function markModelUnhealthy(modelName, status) {
  const duration = status === 404 ? COOLDOWN_NOT_FOUND_MS : COOLDOWN_OVERLOAD_MS;
  unhealthyModelUntil.set(modelName, Date.now() + duration);
}

const LEGACY_SYSTEM_INSTRUCTION =
  'You are Antigravity, an intelligent on-screen copilot. Keep responses insightful, well-structured, and concise. Format output using clean Markdown.';

const DEFAULT_SYSTEM_INSTRUCTION =
  'You are Antigravity, an intelligent on-screen copilot. Keep responses insightful, well-structured, and concise. Format output using clean Markdown. ' +
  'When answering mathematics, engineering math, or physics numerical questions, always present solutions in Indian University exam/textbook style: ' +
  '(1) Structure cleanly with Given, To Find / To Prove, Formula, Step-by-Step Solution (using symbols like ∵, ∴, ⇒), and a final Answer or Hence Proved. ' +
  '(2) Never use computer programming notation (no * for multiplication, no sqrt(), raw ^, !=, or <=). Write genuine mathematical notation using clean math expressions ($...$ / $$...$$) and standard textbook symbols so equations, fractions, and matrices render visually.';

function sanitizeModel(model) {
  if (!model || OUTDATED_MODELS.includes(model)) {
    return 'gemini-4-hydrogen';
  }
  return model;
}

function sanitizeInstruction(instr) {
  if (!instr || instr.trim() === LEGACY_SYSTEM_INSTRUCTION) {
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

async function parseGeminiError(response) {
  let detail = response.statusText || '';
  let reason = '';
  try {
    const body = await response.json();
    const err = Array.isArray(body) ? body[0]?.error : body?.error;
    if (err) {
      detail = err.message || detail;
      const errInfo = Array.isArray(err.details)
        ? err.details.find((d) => d?.reason)
        : null;
      reason = errInfo?.reason || err.status || '';
    }
  } catch {
    // Ignore non-JSON error body
  }
  return { detail, reason };
}

function formatGeminiError(status, detail, reason = '') {
  const base = `Gemini API error (${status}): ${detail || 'Request failed'}`;
  if (status === 401 || reason === 'ACCESS_TOKEN_TYPE_UNSUPPORTED' || reason === 'CREDENTIALS_MISSING') {
    return `${base} — Verify that: (1) you copied an active key from Google AI Studio (aistudio.google.com/api-keys), not an expired/revoked key, OAuth token, or Vertex AI-only key; (2) if restricted in Google Cloud Console, allow "Generative Language API" (not "Gemini API").`;
  }
  if (status === 400 && reason === 'API_KEY_INVALID') {
    return `${base} — Double-check the full key from Google AI Studio with no extra text or quotes.`;
  }
  return base;
}

async function verifyApiKey(rawKey) {
  const normalizedKey = normalizeApiKey(rawKey);
  const formatErr = validateApiKeyFormat(normalizedKey);
  if (formatErr) {
    return {
      ok: false,
      status: 400,
      invalidFormat: true,
      normalizedKey,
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
      return { ok: true, status: 200, normalizedKey };
    }
    const { detail, reason } = await parseGeminiError(response);
    return {
      ok: false,
      status: response.status,
      reason,
      normalizedKey,
      error: formatGeminiError(response.status, detail, reason)
    };
  } catch (err) {
    return {
      ok: false,
      networkError: true,
      normalizedKey,
      error: err?.message || 'Network error while verifying Gemini API key.'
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
  // Initialize default configuration
  chrome.storage.sync.get(
    ['apiKey', 'model', 'systemInstruction', 'showFab', 'showSelectionTooltip', 'autoFallback', 'autoReadPage', 'brainEnabled'],
    (res) => {
      if (chrome.runtime.lastError || !res) return;
      const defaults = {
        apiKey: normalizeApiKey(res.apiKey),
        model: sanitizeModel(res.model),
        systemInstruction: sanitizeInstruction(res.systemInstruction),
        showFab: res.showFab !== undefined ? res.showFab : true,
        showSelectionTooltip: res.showSelectionTooltip !== undefined ? res.showSelectionTooltip : true,
        autoFallback: res.autoFallback !== undefined ? res.autoFallback : true,
        autoReadPage: res.autoReadPage !== undefined ? res.autoReadPage : true,
        brainEnabled: res.brainEnabled !== undefined ? res.brainEnabled : true
      };
      chrome.storage.sync.set(defaults, () => {
        if (chrome.runtime.lastError) {
          console.warn('Failed to persist default settings:', chrome.runtime.lastError.message);
        }
      });
    }
  );

  if (chrome.storage.local?.get) {
    chrome.storage.local.get(['antigravityMemories'], (localRes) => {
      if (chrome.runtime.lastError || !localRes) return;
      if (!Array.isArray(localRes.antigravityMemories)) {
        chrome.storage.local.set({ antigravityMemories: [] });
      }
    });
  }

  // Setup context menus
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'antigravity-toggle',
      title: 'Open Antigravity Copilot (Alt+A)',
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

// Handle screenshot capture and API key verification requests
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'CAPTURE_SCREENSHOT') {
    const windowId = sender.tab?.windowId;
    chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 85 }, (dataUrl) => {
      if (chrome.runtime.lastError || !dataUrl) {
        sendResponse({ ok: false, error: chrome.runtime.lastError?.message || 'Screen capture failed' });
      } else {
        const base64 = dataUrl.split(',')[1] || '';
        sendResponse({ ok: true, mimeType: 'image/jpeg', data: base64 });
      }
    });
    return true;
  }
  if (msg?.type === 'VERIFY_API_KEY') {
    verifyApiKey(msg.apiKey).then(sendResponse);
    return true;
  }
});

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

async function attemptModelStream({ apiKey, modelName, requestBody, signal, port, maxAttempts }) {
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const response = await callStreamGenerate({ apiKey, modelName, requestBody, signal });

    if (response.ok) {
      return { ok: true, response };
    }

    const { detail, reason } = await parseGeminiError(response);
    lastError = {
      status: response.status,
      reason,
      message: formatGeminiError(response.status, detail, reason)
    };

    if (RETRYABLE_STATUSES.has(response.status) && attempt < maxAttempts) {
      const delayMs = attempt === 1 ? 800 : 1800;
      safePost(port, {
        type: 'STATUS',
        text: `High demand on ${modelName} (${response.status}) — retrying (${attempt}/${maxAttempts - 1})...`
      });
      await sleepWithAbort(delayMs, signal);
      continue;
    }

    return { ok: false, error: lastError };
  }

  return { ok: false, error: lastError };
}

async function raceFallbackModels({ apiKey, models, requestBody, parentSignal }) {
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

      const response = await callStreamGenerate({
        apiKey,
        modelName,
        requestBody,
        signal: childController.signal
      });

      if (response.ok) {
        return { modelName, response, controller: childController };
      }

      const { detail, reason } = await parseGeminiError(response);
      const errObj = {
        status: response.status,
        reason,
        message: formatGeminiError(response.status, detail, reason)
      };
      if (FALLBACK_STATUSES.has(response.status)) {
        markModelUnhealthy(modelName, response.status);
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

// Stream handler for Gemini API calls from content scripts
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'gemini-stream') return;

  const abortController = new AbortController();
  let isDisconnected = false;

  port.onDisconnect.addListener(() => {
    isDisconnected = true;
    abortController.abort();
  });

  port.onMessage.addListener(async (msg) => {
    if (msg.type !== 'GENERATE') return;

    const { apiKey, model, contents, systemInstruction, autoFallback, bypassCooldown } = msg;
    const cleanKey = normalizeApiKey(apiKey);
    const keyFormatError = validateApiKeyFormat(cleanKey);

    if (keyFormatError) {
      safePost(port, {
        type: 'ERROR',
        status: 400,
        error: keyFormatError
      });
      return;
    }

    try {
      const primaryModel = sanitizeModel(model);
      if (bypassCooldown) {
        unhealthyModelUntil.delete(primaryModel);
      }
      const useFallback = autoFallback !== false;

      const fallbackCandidates = (
        FALLBACK_CHAINS[primaryModel] || ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite']
      ).filter((m) => m !== primaryModel);

      const requestBody = {
        contents: contents || [],
        generationConfig: {
          maxOutputTokens: 32768
        }
      };

      const resolvedInstruction = sanitizeInstruction(systemInstruction);
      if (resolvedInstruction) {
        requestBody.systemInstruction = {
          parts: [{ text: resolvedInstruction }]
        };
      }

      let activeResponse = null;
      let usedModel = primaryModel;
      let finalError = null;
      let shouldTryFallback = false;

      if (useFallback && !bypassCooldown && isModelInCooldown(primaryModel)) {
        // Primary recently returned 503/404: bypass it immediately without wasting a round-trip
        shouldTryFallback = true;
      } else {
        const result = await attemptModelStream({
          apiKey: cleanKey,
          modelName: primaryModel,
          requestBody,
          signal: abortController.signal,
          port,
          maxAttempts: useFallback ? 1 : 2
        });

        if (result.ok) {
          activeResponse = result.response;
          usedModel = primaryModel;
          unhealthyModelUntil.delete(primaryModel);
          preferredFallbackByPrimary.delete(primaryModel);
        } else {
          finalError = result.error;
          if (useFallback && FALLBACK_STATUSES.has(result.error?.status)) {
            markModelUnhealthy(primaryModel, result.error.status);
            shouldTryFallback = true;
          }
        }
      }

      if (!activeResponse && shouldTryFallback) {
        const preferred = preferredFallbackByPrimary.get(primaryModel);
        if (preferred && !isModelInCooldown(preferred)) {
          const prefResult = await attemptModelStream({
            apiKey: cleanKey,
            modelName: preferred,
            requestBody,
            signal: abortController.signal,
            port,
            maxAttempts: 1
          });
          if (prefResult.ok) {
            activeResponse = prefResult.response;
            usedModel = preferred;
          } else {
            finalError = prefResult.error;
            if (FALLBACK_STATUSES.has(prefResult.error?.status)) {
              markModelUnhealthy(preferred, prefResult.error.status);
            }
          }
        }

        if (!activeResponse) {
          const healthyPool = fallbackCandidates.filter((m) => m !== preferred && !isModelInCooldown(m));
          const racePool = healthyPool.length > 0 ? healthyPool : fallbackCandidates;

          safePost(port, {
            type: 'STATUS',
            text: `Fast-switching from ${primaryModel}...`
          });

          const raceResult = await raceFallbackModels({
            apiKey: cleanKey,
            models: racePool,
            requestBody,
            parentSignal: abortController.signal
          });
          if (raceResult.ok) {
            activeResponse = raceResult.response;
            usedModel = raceResult.modelName;
          } else {
            finalError = raceResult.error || finalError;
          }
        }
      }

      if (!activeResponse) {
        safePost(port, {
          type: 'ERROR',
          status: finalError?.status || 500,
          error: finalError?.message || 'Unable to reach Gemini API right now.'
        });
        return;
      }

      if (usedModel !== primaryModel) {
        preferredFallbackByPrimary.set(primaryModel, usedModel);
        safePost(port, {
          type: 'FALLBACK_USED',
          fromModel: primaryModel,
          toModel: usedModel
        });
      }

      function processSseLine(line) {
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
              safePost(port, { type: 'CHUNK', text: part.text });
            }
          }

          if (candidate?.finishReason && candidate.finishReason !== 'STOP') {
            if (candidate.finishReason === 'SAFETY') {
              safePost(port, { type: 'CHUNK', text: '\n\n*[Response ended due to safety filters]*' });
            }
          }
        } catch (e) {
          console.warn('Failed to parse SSE line:', jsonStr, e);
        }
      }

      const reader = activeResponse.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || ''; // Keep incomplete trailing line

        for (const line of lines) {
          processSseLine(line);
        }
      }

      buffer += decoder.decode();
      if (buffer.trim()) {
        for (const trailingLine of buffer.split('\n')) {
          processSseLine(trailingLine);
        }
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
          error: err.message || 'Network error communicating with Gemini API'
        });
      }
    }
  });
});
