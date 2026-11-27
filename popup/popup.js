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
  const vaultCard = document.getElementById('popup-vault-card');
  const vaultBadge = document.getElementById('popup-vault-badge');
  const btnBindGoogle = document.getElementById('btn-bind-google-popup');
  const fallbackBindRow = document.getElementById('popup-fallback-bind-row');
  const inputFallbackEmail = document.getElementById('popup-fallback-email');
  const btnBindFallback = document.getElementById('btn-bind-fallback-popup');
  const btnResetVault = document.getElementById('btn-reset-vault-popup');
  const keyHint = document.getElementById('popup-key-hint');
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

  let vaultStatus = {
    bound: false,
    accountMatch: false,
    email: '',
    hasKey: false,
    backupCount: 0
  };

  function applyVaultStatusUI(status) {
    vaultStatus = status || vaultStatus;
    vaultCard?.classList.remove('locked', 'mismatch');
    if (fallbackBindRow) fallbackBindRow.style.display = 'none';

    if (!vaultStatus.bound) {
      btnBindGoogle.style.display = 'block';
      btnResetVault.style.display = 'none';
      vaultBadge.textContent = 'First-time setup: Bind your Google account once to lock & protect your API key (no re-bind needed unless removed).';
      inputApiKey.disabled = true;
      inputApiKey.placeholder = 'Bind Google account first...';
      updateStatus(false, 'Bind Google Account Required');
      return;
    }

    if (!vaultStatus.accountMatch) {
      vaultCard?.classList.add('mismatch');
      btnBindGoogle.style.display = 'none';
      btnResetVault.style.display = 'inline-block';
      vaultBadge.textContent = `Account mismatch: locked to ${vaultStatus.email} (active Chrome account: ${vaultStatus.mismatchEmail || 'other'}). Switch Chrome profile or reset vault.`;
      inputApiKey.disabled = true;
      inputApiKey.placeholder = 'Vault locked for another account';
      updateStatus(false, 'Account Mismatch');
      return;
    }

    vaultCard?.classList.add('locked');
    btnBindGoogle.style.display = 'none';
    btnResetVault.style.display = 'inline-block';
    inputApiKey.disabled = false;
    inputApiKey.value = '';
    vaultBadge.textContent = `🔒 Bound to ${vaultStatus.email} • 5 Protocol Locks Active`;

    if (vaultStatus.hasKey) {
      inputApiKey.placeholder = '•••••••••••••••••••• (Sealed — enter only to replace)';
      if (keyHint) {
        keyHint.textContent = vaultStatus.backupCount > 0
          ? `Key sealed (${vaultStatus.backupCount} backup key(s)) and never displayed. Leave blank to keep existing key.`
          : 'Key is sealed and never displayed again. Leave blank to keep existing key.';
      }
      updateStatus(true);
    } else {
      inputApiKey.placeholder = 'Paste Gemini API key (write-only, never displayed)';
      if (keyHint) {
        keyHint.textContent = 'Protected by 5 Protocol Locks. Once saved, your key is never revealed anywhere.';
      }
      updateStatus(false);
    }
  }

  function refreshVaultStatus() {
    if (typeof chrome?.runtime?.sendMessage !== 'function') return;
    chrome.runtime.sendMessage({ type: 'GET_VAULT_STATUS' }, (resp) => {
      if (chrome.runtime.lastError || !resp || !resp.ok) return;
      applyVaultStatusUI(resp);
    });
  }

  // Load non-secret preferences & sealed vault status (never loads plaintext API keys)
  chrome.storage.sync.get(
    ['model', 'showFab', 'showSelectionTooltip', 'autoFallback', 'autoReadPage', 'brainEnabled'],
    (res) => {
      if (!chrome.runtime.lastError && res) {
        const loadedModel = sanitizeModel(res.model);
        applyModelToUI(loadedModel);

        checkShowFab.checked = res.showFab !== undefined ? res.showFab : true;
        checkShowSelection.checked = res.showSelectionTooltip !== undefined ? res.showSelectionTooltip : true;
        checkAutoFallback.checked = res.autoFallback !== undefined ? res.autoFallback : true;
        checkAutoRead.checked = res.autoReadPage !== undefined ? res.autoReadPage : true;
        checkBrainEnabled.checked = res.brainEnabled !== undefined ? res.brainEnabled : true;
      }
      refreshVaultStatus();
    }
  );

  if (chrome.storage.local?.get && brainCountLabel) {
    chrome.storage.local.get(['antigravityMemories'], (localRes) => {
      if (chrome.runtime.lastError || !localRes) return;
      const count = Array.isArray(localRes.antigravityMemories) ? localRes.antigravityMemories.length : 0;
      brainCountLabel.textContent = count > 0 ? `(${count} saved)` : '(empty)';
    });
  }

  function updateStatus(ready, errorLabel = null) {
    if (errorLabel) {
      statusIndicator.classList.remove('ready');
      statusIndicator.classList.add('error');
      statusText.textContent = errorLabel;
    } else if (ready) {
      statusIndicator.classList.remove('error');
      statusIndicator.classList.add('ready');
      statusText.textContent = 'Account Bound & Sealed';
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

  function handleBindAccount(fallbackEmail = '') {
    showNotice('');
    btnBindGoogle.disabled = true;
    btnBindGoogle.textContent = 'Binding Google Account...';
    chrome.runtime.sendMessage({ type: 'BIND_GOOGLE_ACCOUNT', fallbackEmail }, (resp) => {
      btnBindGoogle.disabled = false;
      btnBindGoogle.textContent = '🔗 Bind Google Account';
      if (chrome.runtime.lastError || !resp) {
        showNotice('Could not reach extension service worker to bind account.', true);
        return;
      }
      if (!resp.ok) {
        if (resp.needsChromeSignIn && fallbackBindRow) {
          fallbackBindRow.style.display = 'flex';
        }
        showNotice(resp.error || 'Google account binding failed.', true);
        return;
      }
      if (resp.status) applyVaultStatusUI(resp.status);
      else refreshVaultStatus();
      saveToast.textContent = resp.status?.hasKey
        ? 'Bound & existing key sealed with 5 locks!'
        : 'Google account bound! Now paste your API key.';
      saveToast.classList.add('visible');
      setTimeout(() => saveToast.classList.remove('visible'), 2500);
    });
  }

  btnBindGoogle?.addEventListener('click', () => handleBindAccount(''));
  btnBindFallback?.addEventListener('click', () => handleBindAccount(inputFallbackEmail?.value || ''));
  btnResetVault?.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'RESET_VAULT' }, (resp) => {
      if (chrome.runtime.lastError || !resp?.ok) return;
      inputApiKey.value = '';
      applyVaultStatusUI(resp.status);
      showNotice('Vault reset and unbound.', false);
    });
  });

  function persistNonSecretSettings(payload, callback) {
    chrome.storage.sync.set(payload, () => {
      if (chrome.runtime.lastError) {
        showNotice(`Could not save settings: ${chrome.runtime.lastError.message}`, true);
        return;
      }
      if (callback) callback();
    });
  }

  // Verify & Seal API key inside 5-Protocol Vault (key is wiped immediately from input and never shown again)
  btnSave.addEventListener('click', () => {
    const newKey = normalizeApiKey(inputApiKey.value);
    inputApiKey.value = '';

    let model = selectModel.value;
    if (model === 'custom') {
      model = inputCustomModel.value.trim() || 'gemini-4-hydrogen';
    }
    model = sanitizeModel(model);
    applyModelToUI(model);

    const prefsPayload = {
      model,
      showFab: checkShowFab.checked,
      showSelectionTooltip: checkShowSelection.checked,
      autoFallback: checkAutoFallback.checked,
      autoReadPage: checkAutoRead.checked,
      brainEnabled: checkBrainEnabled.checked
    };

    showNotice('');

    if (!vaultStatus.bound) {
      persistNonSecretSettings(prefsPayload);
      showNotice('Please click "Bind Google Account" above first before sealing an API key.', true);
      return;
    }

    if (!newKey && vaultStatus.hasKey) {
      persistNonSecretSettings(prefsPayload, () => {
        saveToast.textContent = 'Settings updated (sealed key kept)!';
        saveToast.classList.add('visible');
        setTimeout(() => saveToast.classList.remove('visible'), 2200);
      });
      return;
    }

    if (!newKey && !vaultStatus.hasKey) {
      persistNonSecretSettings(prefsPayload);
      showNotice('Enter your Gemini API key once to lock it in the 5-Protocol Vault.', true);
      return;
    }

    btnSave.disabled = true;
    btnSave.textContent = 'Verifying & Locking...';
    statusText.textContent = 'Verifying & sealing API key...';

    chrome.runtime.sendMessage({ type: 'SAVE_AND_LOCK_KEYS', apiKey: newKey }, (resp) => {
      btnSave.disabled = false;
      btnSave.textContent = 'Verify & Save Settings';

      if (chrome.runtime.lastError || !resp) {
        showNotice('Could not reach service worker to verify & lock key.', true);
        return;
      }

      if (!resp.ok) {
        persistNonSecretSettings(prefsPayload);
        updateStatus(false, `API Key Error (${resp.status || 'Locked'})`);
        showNotice(resp.error || 'Gemini API rejected this API key.', true);
        return;
      }

      persistNonSecretSettings(prefsPayload, () => {
        if (resp.vaultStatus) applyVaultStatusUI(resp.vaultStatus);
        else refreshVaultStatus();
        if (resp.networkWarning) {
          showNotice(resp.networkWarning, true);
        }
        saveToast.textContent = 'Key verified & sealed with 5 Protocol Locks!';
        saveToast.classList.add('visible');
        setTimeout(() => saveToast.classList.remove('visible'), 2500);
      });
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
