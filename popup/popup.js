// Antigravity Copilot Popup Script

const KNOWN_MODELS = [
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-4-argon',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.1-pro-preview'
];

const OUTDATED_MODELS = [
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-2.0-flash',
  'gemini-2.0-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.5-pro',
  'gemini-3.7-flash'
];

function sanitizeModel(m) {
  if (!m || OUTDATED_MODELS.includes(m)) {
    return 'gemini-4-hydrogen';
  }
  if (m === 'gemini-3.8-pro') {
    return 'gemini-4-argon';
  }
  return m;
}

function normalizeApiKey(raw) {
  let k = String(raw || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  k = k.replace(/^(?:export\s+)?(?:GEMINI_API_KEY|GOOGLE_API_KEY)\s*=\s*/i, '');
  k = k.replace(/^x-goog-api-key\s*:\s*/i, '');
  k = k.replace(/^Bearer\s+/i, '');
  k = k.trim().replace(/^(['"`])(.*)\1$/, '$2').replace(/\s+/g, '');
  return k;
}

document.addEventListener('DOMContentLoaded', () => {
  const statusIndicator = document.getElementById('status-indicator');
  const statusText = document.getElementById('status-text');
  const inputApiKey = document.getElementById('popup-api-key');
  const selectModel = document.getElementById('popup-model');
  const inputCustomModel = document.getElementById('popup-custom-model');
  const checkShowFab = document.getElementById('popup-show-fab');
  const checkShowSelection = document.getElementById('popup-show-selection');
  const checkAutoFallback = document.getElementById('popup-auto-fallback');
  const checkAutoRead = document.getElementById('popup-auto-read');
  const checkBrainEnabled = document.getElementById('popup-brain-enabled');
  const brainCountLabel = document.getElementById('popup-brain-count');
  const btnToggleKey = document.getElementById('btn-toggle-key-visibility');
  const btnSave = document.getElementById('btn-save-popup');
  const saveToast = document.getElementById('save-toast');
  const popupNotice = document.getElementById('popup-notice');
  const btnToggleTab = document.getElementById('btn-toggle-tab');
  const btnSummarizeTab = document.getElementById('btn-summarize-tab');

  function applyModelToUI(modelValue) {
    if (KNOWN_MODELS.includes(modelValue)) {
      selectModel.value = modelValue;
      inputCustomModel.style.display = 'none';
      inputCustomModel.value = '';
    } else {
      selectModel.value = 'custom';
      inputCustomModel.style.display = 'block';
      inputCustomModel.value = modelValue;
    }
  }

  selectModel.addEventListener('change', () => {
    if (selectModel.value === 'custom') {
      inputCustomModel.style.display = 'block';
      inputCustomModel.focus();
    } else {
      inputCustomModel.style.display = 'none';
    }
  });

  // Load existing configuration
  chrome.storage.sync.get(
    ['apiKey', 'model', 'showFab', 'showSelectionTooltip', 'autoFallback', 'autoReadPage', 'brainEnabled'],
    (res) => {
      if (chrome.runtime.lastError || !res) {
        updateStatus('');
        return;
      }
      inputApiKey.value = res.apiKey || '';
      const loadedModel = sanitizeModel(res.model);
      applyModelToUI(loadedModel);

      checkShowFab.checked = res.showFab !== undefined ? res.showFab : true;
      checkShowSelection.checked = res.showSelectionTooltip !== undefined ? res.showSelectionTooltip : true;
      checkAutoFallback.checked = res.autoFallback !== undefined ? res.autoFallback : true;
      checkAutoRead.checked = res.autoReadPage !== undefined ? res.autoReadPage : true;
      checkBrainEnabled.checked = res.brainEnabled !== undefined ? res.brainEnabled : true;
      updateStatus(res.apiKey);
    }
  );

  if (chrome.storage.local?.get && brainCountLabel) {
    chrome.storage.local.get(['antigravityMemories'], (localRes) => {
      if (chrome.runtime.lastError || !localRes) return;
      const count = Array.isArray(localRes.antigravityMemories) ? localRes.antigravityMemories.length : 0;
      brainCountLabel.textContent = count > 0 ? `(${count} saved)` : '(empty)';
    });
  }

  function updateStatus(key, errorLabel = null) {
    if (errorLabel) {
      statusIndicator.classList.remove('ready');
      statusIndicator.classList.add('error');
      statusText.textContent = errorLabel;
    } else if (key && key.trim().length >= 20) {
      statusIndicator.classList.remove('error');
      statusIndicator.classList.add('ready');
      statusText.textContent = 'Ready & Connected';
    } else {
      statusIndicator.classList.remove('ready', 'error');
      statusText.textContent = 'API Key Required';
    }
  }

  let noticeTimer = null;
  function showNotice(msg, persist = false) {
    if (!popupNotice) return;
    if (noticeTimer) {
      clearTimeout(noticeTimer);
      noticeTimer = null;
    }
    if (!msg) {
      popupNotice.textContent = '';
      popupNotice.classList.remove('visible');
      return;
    }
    popupNotice.textContent = msg;
    popupNotice.classList.add('visible');
    if (!persist) {
      noticeTimer = setTimeout(() => {
        popupNotice.classList.remove('visible');
      }, 3500);
    }
  }

  // Toggle API key visibility
  btnToggleKey.addEventListener('click', () => {
    if (inputApiKey.type === 'password') {
      inputApiKey.type = 'text';
      btnToggleKey.textContent = '🔒';
    } else {
      inputApiKey.type = 'password';
      btnToggleKey.textContent = '👁';
    }
  });

  function persistPopupSettings(payload, successText) {
    chrome.storage.sync.set(payload, () => {
      if (chrome.runtime.lastError) {
        showNotice(`Could not save settings: ${chrome.runtime.lastError.message}`, true);
        return;
      }
      if (Object.prototype.hasOwnProperty.call(payload, 'apiKey')) {
        updateStatus(payload.apiKey);
      }
      saveToast.textContent = successText || 'Saved successfully!';
      saveToast.classList.add('visible');
      setTimeout(() => {
        saveToast.classList.remove('visible');
      }, 2200);
    });
  }

  // Save Settings (with live key verification when API key is provided)
  btnSave.addEventListener('click', () => {
    const key = normalizeApiKey(inputApiKey.value);
    inputApiKey.value = key;

    let model = selectModel.value;
    if (model === 'custom') {
      model = inputCustomModel.value.trim() || 'gemini-4-hydrogen';
    }
    model = sanitizeModel(model);
    applyModelToUI(model);

    const basePayload = {
      model,
      showFab: checkShowFab.checked,
      showSelectionTooltip: checkShowSelection.checked,
      autoFallback: checkAutoFallback.checked,
      autoReadPage: checkAutoRead.checked,
      brainEnabled: checkBrainEnabled.checked
    };

    showNotice('');

    if (!key || typeof chrome?.runtime?.sendMessage !== 'function') {
      persistPopupSettings({ ...basePayload, apiKey: key }, 'Saved successfully!');
      return;
    }

    btnSave.disabled = true;
    btnSave.textContent = 'Verifying Key...';
    statusText.textContent = 'Verifying API key...';

    chrome.runtime.sendMessage({ type: 'VERIFY_API_KEY', apiKey: key }, (resp) => {
      btnSave.disabled = false;
      btnSave.textContent = 'Verify & Save Settings';

      if (chrome.runtime.lastError || !resp || resp.ok === undefined) {
        persistPopupSettings({ ...basePayload, apiKey: key }, 'Saved successfully!');
        return;
      }

      if (resp.ok) {
        const finalKey = resp.normalizedKey || key;
        inputApiKey.value = finalKey;
        persistPopupSettings({ ...basePayload, apiKey: finalKey }, 'Verified & saved!');
        return;
      }

      if (resp.networkError) {
        persistPopupSettings({ ...basePayload, apiKey: key }, 'Saved (offline)');
        showNotice('Saved settings, but could not reach Google Gemini API to verify key online.', true);
        return;
      }

      // Explicitly rejected (e.g. 401, 400, 403)
      persistPopupSettings(basePayload, 'Other settings saved (API key rejected)');
      updateStatus(key, `API Key Error (${resp.status || 'Invalid'})`);
      showNotice(resp.error || 'Gemini API rejected this API key.', true);
    });
  });

  async function sendToTabOrInject(tab, payload) {
    if (!tab || !tab.id) return false;
    try {
      await chrome.tabs.sendMessage(tab.id, payload);
      return true;
    } catch {
      if (!tab.url || !/^https?:\/\//i.test(tab.url)) {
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
      } catch {
        return false;
      }
    }
  }

  // Check Chrome global shortcut status
  const shortcutStatus = document.getElementById('shortcut-status');
  if (chrome.commands?.getAll && shortcutStatus) {
    chrome.commands.getAll((commands) => {
      if (chrome.runtime.lastError || !commands) return;
      const cmd = commands.find((c) => c.name === 'toggle-overlay');
      if (cmd && cmd.shortcut) {
        shortcutStatus.textContent = `Global Shortcut: ${cmd.shortcut} active`;
        shortcutStatus.style.color = '#34d399';
      } else {
        shortcutStatus.innerHTML =
          'In-tab Alt+A active • <a href="#" id="link-shortcuts" style="color:#818cf8;text-decoration:none;">Set Chrome global shortcut ↗</a>';
        document.getElementById('link-shortcuts')?.addEventListener('click', (e) => {
          e.preventDefault();
          chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
        });
      }
    });
  }

  // Open on active tab
  btnToggleTab.addEventListener('click', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.id) {
      const ok = await sendToTabOrInject(tab, { action: 'TOGGLE_OVERLAY', source: 'popup' });
      if (ok) {
        window.close();
      } else {
        showNotice('Cannot open on Chrome internal pages. Switch to any website tab.');
      }
    }
  });

  // Summarize on active tab
  btnSummarizeTab.addEventListener('click', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.id) {
      const ok = await sendToTabOrInject(tab, { action: 'TRIGGER_ACTION', subAction: 'SUMMARIZE' });
      if (ok) {
        window.close();
      } else {
        showNotice('Cannot read Chrome internal pages. Switch to any website tab.');
      }
    }
  });
});
