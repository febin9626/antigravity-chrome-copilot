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
  const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(
    navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || ''
  );
  const TOGGLE_SHORTCUT_LABEL = IS_MAC ? 'Command+A' : 'Alt+A';
  const toggleTabLabel = document.getElementById('popup-toggle-tab-label');
  if (toggleTabLabel) {
    toggleTabLabel.textContent = `Open on Current Tab (${TOGGLE_SHORTCUT_LABEL})`;
  }

  const statusIndicator = document.getElementById('status-indicator');
  const statusText = document.getElementById('status-text');

  // Gmail Auth Gate Elements
  const gmailLockedView = document.getElementById('popup-gmail-locked-view');
  const gmailSubtitle = document.getElementById('popup-gmail-subtitle');
  const gmailDetectedPill = document.getElementById('popup-gmail-detected-pill');
  const btnGmailSignin = document.getElementById('btn-gmail-signin-popup');
  const gmailPinRow = document.getElementById('popup-gmail-pin-row');
  const inputGmailEmail = document.getElementById('popup-gmail-email-input');
  const inputGmailPin = document.getElementById('popup-gmail-pin-input');
  const btnGmailPinSignin = document.getElementById('btn-gmail-pin-signin-popup');
  const btnGmailResetCred = document.getElementById('btn-gmail-reset-cred-popup');

  // Protected Content Elements
  const protectedContent = document.getElementById('popup-protected-content');
  const gmailAvatar = document.getElementById('popup-gmail-avatar');
  const gmailUserName = document.getElementById('popup-gmail-user-name');
  const gmailUserEmail = document.getElementById('popup-gmail-user-email');
  const btnGmailSignout = document.getElementById('btn-gmail-signout-popup');

  const inputApiKey = document.getElementById('popup-api-key');
  const selectModel = document.getElementById('popup-model');
  const inputCustomModel = document.getElementById('popup-custom-model');
  const checkShowFab = document.getElementById('popup-show-fab');
  const checkShowSelection = document.getElementById('popup-show-selection');
  const checkAutoFallback = document.getElementById('popup-auto-fallback');
  const checkAutoRead = document.getElementById('popup-auto-read');
  const checkBrainEnabled = document.getElementById('popup-brain-enabled');
  const brainCountLabel = document.getElementById('popup-brain-count');
  const checkAutoVerify = document.getElementById('popup-auto-verify');
  const checkAutoSave = document.getElementById('popup-auto-save');
  const folderPathLabel = document.getElementById('popup-folder-path');
  const btnOpenFolderSetup = document.getElementById('btn-open-folder-setup-popup');
  const vaultCard = document.getElementById('popup-vault-card');
  const vaultBadge = document.getElementById('popup-vault-badge');
  const btnResetVault = document.getElementById('btn-reset-vault-popup');
  const keyHint = document.getElementById('popup-key-hint');
  const btnSave = document.getElementById('btn-save-popup');
  const saveToast = document.getElementById('save-toast');
  const popupNotice = document.getElementById('popup-notice');
  const btnToggleTab = document.getElementById('btn-toggle-tab');
  const btnSummarizeTab = document.getElementById('btn-summarize-tab');

  let authState = {
    authenticated: false,
    mode: '',
    user: null,
    chromeSignedIn: false,
    chromeEmail: '',
    hasFallbackAccount: false,
    fallbackEmail: '',
    error: '',
    vaultStatus: { bound: false, accountMatch: false, email: '', hasKey: false, backupCount: 0 }
  };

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

  function updateStatus(ready, errorLabel = null) {
    if (errorLabel) {
      statusIndicator.classList.remove('ready');
      statusIndicator.classList.add('error');
      statusText.textContent = errorLabel;
    } else if (ready) {
      statusIndicator.classList.remove('error');
      statusIndicator.classList.add('ready');
      statusText.textContent = 'Gmail Verified & Sealed';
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

  function showToastMessage(msg, durationMs = 2500) {
    saveToast.textContent = msg;
    saveToast.classList.add('visible');
    setTimeout(() => saveToast.classList.remove('visible'), durationMs);
  }

  function refreshBrainCount() {
    if (!brainCountLabel || typeof chrome?.runtime?.sendMessage !== 'function') return;
    if (!authState.authenticated) {
      brainCountLabel.textContent = '(locked)';
      return;
    }
    chrome.runtime.sendMessage({ type: 'GET_BRAIN_MEMORIES' }, (res) => {
      if (chrome.runtime.lastError || !res?.ok) return;
      const count = Array.isArray(res.memories) ? res.memories.length : 0;
      brainCountLabel.textContent = count > 0 ? `(${count} saved)` : '(empty)';
    });
  }

  function refreshFolderStatus() {
    if (!folderPathLabel || !authState.authenticated || typeof chrome?.runtime?.sendMessage !== 'function') {
      if (folderPathLabel) folderPathLabel.textContent = 'Silent Archive (Pick 📁 Folder for disk sync)';
      return;
    }
    chrome.runtime.sendMessage({ type: 'GET_FOLDER_STATUS' }, (res) => {
      if (chrome.runtime.lastError || !res?.ok) return;
      folderPathLabel.textContent = res.customFolderName
        ? `📁 ${res.customFolderName} (Silent Disk Sync)`
        : `Silent Archive (${res.subfolder || 'Antigravity-Copilot'}) • Pick 📁 Folder`;
    });
  }

  function applyVaultStatusUI(status) {
    const vStatus = status || authState.vaultStatus || {};
    authState.vaultStatus = vStatus;
    vaultCard?.classList.remove('locked', 'mismatch');

    if (!authState.authenticated) {
      inputApiKey.disabled = true;
      inputApiKey.value = '';
      return;
    }

    if (vStatus.bound && !vStatus.accountMatch) {
      vaultCard?.classList.add('mismatch');
      btnResetVault.style.display = 'inline-block';
      vaultBadge.textContent = `Account mismatch: vault belongs to ${vStatus.email || vStatus.id}, not ${vStatus.mismatchEmail || authState.user?.email}. Reset vault to re-seal for this Gmail user.`;
      inputApiKey.disabled = true;
      inputApiKey.value = '';
      inputApiKey.placeholder = 'Vault locked for another Gmail user';
      updateStatus(false, 'Account Mismatch');
      return;
    }

    vaultCard?.classList.add('locked');
    btnResetVault.style.display = vStatus.hasKey ? 'inline-block' : 'none';
    inputApiKey.disabled = false;
    inputApiKey.value = '';
    const displayId = vStatus.email || authState.user?.email || authState.user?.id || 'Gmail User';
    vaultBadge.textContent = `🔒 Gmail Bound (${displayId}) • 5 Protocol Locks Active`;

    if (vStatus.hasKey) {
      inputApiKey.placeholder = '•••••••••••••••••••• (Sealed — enter only to replace)';
      if (keyHint) {
        keyHint.textContent = vStatus.backupCount > 0
          ? `Key sealed (${vStatus.backupCount} backup key(s)) and never displayed. Leave blank to keep existing key.`
          : 'Key is sealed and never displayed again. Leave blank to keep existing key.';
      }
      updateStatus(true);
    } else {
      inputApiKey.placeholder = 'Paste Gemini API key (write-only, never displayed)';
      if (keyHint) {
        keyHint.textContent = 'Protected by Gmail Identity & 5 Protocol Locks. Once saved, your key is never revealed.';
      }
      updateStatus(false);
    }
  }

  function applyAuthStateUI(nextState) {
    if (!nextState) return;
    authState = nextState;

    if (!authState.authenticated) {
      gmailLockedView.style.display = 'flex';
      protectedContent.style.display = 'none';

      if (gmailDetectedPill) {
        if (authState.chromeEmail) {
          gmailDetectedPill.style.display = 'block';
          gmailDetectedPill.textContent = `Chrome Gmail detected: ${authState.chromeEmail}`;
        } else {
          gmailDetectedPill.style.display = 'none';
        }
      }
      if (gmailPinRow) {
        gmailPinRow.style.display = authState.chromeSignedIn ? 'none' : 'flex';
      }
      if (inputGmailEmail && authState.fallbackEmail && !inputGmailEmail.value) {
        inputGmailEmail.value = authState.fallbackEmail;
      }
      if (btnGmailResetCred) {
        btnGmailResetCred.style.display = authState.hasFallbackAccount ? 'inline-block' : 'none';
      }
      if (gmailSubtitle) {
        gmailSubtitle.textContent = authState.error
          || 'Sign in with your Gmail account to unlock Copilot, Brain Memory, and your API Vault.';
      }

      updateStatus(false, 'Gmail Sign-In Required');
      refreshBrainCount();
      return;
    }

    gmailLockedView.style.display = 'none';
    protectedContent.style.display = 'block';
    if (inputGmailPin) inputGmailPin.value = '';

    const displayName = authState.user?.name || authState.user?.email || 'Gmail User';
    const displayEmail = authState.user?.email || authState.user?.id || '';
    if (gmailAvatar) gmailAvatar.textContent = displayName.trim().charAt(0).toUpperCase() || 'G';
    if (gmailUserName) gmailUserName.textContent = displayName;
    if (gmailUserEmail) {
      gmailUserEmail.textContent = authState.mode === 'chrome-gmail'
        ? `${displayEmail} ✓`
        : `${displayEmail} (PIN Lock)`;
    }

    applyVaultStatusUI(authState.vaultStatus);
    refreshBrainCount();
    refreshFolderStatus();
  }

  function refreshAuthState() {
    if (typeof chrome?.runtime?.sendMessage !== 'function') return;
    chrome.runtime.sendMessage({ type: 'GET_AUTH_STATE' }, (resp) => {
      if (chrome.runtime.lastError || !resp || !resp.ok) return;
      applyAuthStateUI(resp);
    });
  }

  // Load non-secret preferences & Gmail/Vault status (never loads keys or PINs)
  chrome.storage.sync.get(
    ['model', 'showFab', 'showSelectionTooltip', 'autoFallback', 'autoReadPage', 'brainEnabled', 'autoVerify', 'autoSaveConversations'],
    (res) => {
      if (!chrome.runtime.lastError && res) {
        applyModelToUI(sanitizeModel(res.model));
        checkShowFab.checked = res.showFab !== undefined ? res.showFab : true;
        checkShowSelection.checked = res.showSelectionTooltip !== undefined ? res.showSelectionTooltip : true;
        checkAutoFallback.checked = res.autoFallback !== undefined ? res.autoFallback : true;
        checkAutoRead.checked = res.autoReadPage !== undefined ? res.autoReadPage : true;
        checkBrainEnabled.checked = res.brainEnabled !== undefined ? res.brainEnabled : true;
        if (checkAutoVerify) {
          checkAutoVerify.checked = res.autoVerify !== undefined ? res.autoVerify : true;
        }
        if (checkAutoSave) {
          checkAutoSave.checked = res.autoSaveConversations !== undefined ? res.autoSaveConversations : true;
        }
      }
      refreshAuthState();
    }
  );

  if (chrome.storage?.onChanged?.addListener) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (
        changes.antigravityGmailSessionCipher ||
        changes.antigravityGmailFallbackCred ||
        changes.antigravityVaultMeta ||
        changes.antigravityVaultCipher
      ) {
        refreshAuthState();
      } else if (changes.antigravityCustomFolderMeta) {
        refreshFolderStatus();
      } else if (Object.keys(changes).some((k) => k.startsWith('antigravityBrainVault_'))) {
        refreshBrainCount();
      }
    });
  }

  function runGmailLogin({ withFallback = false } = {}) {
    showNotice('');
    const activeBtn = withFallback ? btnGmailPinSignin : btnGmailSignin;
    const origText = activeBtn.textContent;
    activeBtn.disabled = true;
    activeBtn.textContent = 'Signing in...';

    const payload = { type: 'GMAIL_LOGIN' };
    if (withFallback) {
      payload.email = inputGmailEmail?.value || '';
      payload.pin = inputGmailPin?.value || '';
      if (inputGmailPin) inputGmailPin.value = '';
    }

    chrome.runtime.sendMessage(payload, (resp) => {
      activeBtn.disabled = false;
      activeBtn.textContent = origText;

      if (chrome.runtime.lastError || !resp) {
        showNotice('Could not reach extension service worker for Gmail sign-in.', true);
        return;
      }
      if (!resp.ok) {
        if (resp.needsChromeSignIn && gmailPinRow) {
          gmailPinRow.style.display = 'flex';
        }
        if (resp.fallbackEmail && inputGmailEmail && !inputGmailEmail.value) {
          inputGmailEmail.value = resp.fallbackEmail;
        }
        if (resp.hasFallbackAccount && btnGmailResetCred) {
          btnGmailResetCred.style.display = 'inline-block';
        }
        showNotice(resp.error || 'Gmail sign-in failed.', true);
        return;
      }
      if (resp.state) applyAuthStateUI(resp.state);
      else refreshAuthState();
      showToastMessage('Signed in with Gmail!', 2500);
    });
  }

  btnGmailSignin?.addEventListener('click', () => runGmailLogin({ withFallback: false }));
  btnGmailPinSignin?.addEventListener('click', () => runGmailLogin({ withFallback: true }));
  inputGmailPin?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      runGmailLogin({ withFallback: true });
    }
  });

  btnGmailResetCred?.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'RESET_VAULT', includeFallbackCred: true }, (resp) => {
      if (chrome.runtime.lastError || !resp?.ok) return;
      if (inputGmailEmail) inputGmailEmail.value = '';
      if (inputGmailPin) inputGmailPin.value = '';
      if (resp.state) applyAuthStateUI(resp.state);
      showNotice('Profile credential and vault reset cleanly.', false);
    });
  });

  btnGmailSignout?.addEventListener('click', () => {
    showNotice('');
    btnGmailSignout.disabled = true;
    chrome.runtime.sendMessage({ type: 'GMAIL_LOGOUT' }, (resp) => {
      btnGmailSignout.disabled = false;
      inputApiKey.value = '';
      if (chrome.runtime.lastError || !resp?.ok) {
        showNotice(resp?.error || 'Could not sign out cleanly.', true);
        return;
      }
      if (resp.state) applyAuthStateUI(resp.state);
      else refreshAuthState();
      showToastMessage('Signed out of Gmail & locked vault.', 2200);
    });
  });

  btnResetVault?.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'RESET_VAULT' }, (resp) => {
      if (chrome.runtime.lastError || !resp?.ok) return;
      inputApiKey.value = '';
      if (resp.state) applyAuthStateUI(resp.state);
      else applyVaultStatusUI(resp.status);
      showNotice('API Key Vault reset for this Gmail account.', false);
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

  btnOpenFolderSetup?.addEventListener('click', () => {
    if (!authState.authenticated) {
      showNotice('Sign in with Gmail first to configure the conversation & AutoType folder.', true);
      return;
    }
    chrome.runtime.sendMessage({ type: 'OPEN_FOLDER_SETUP' }, (resp) => {
      if (chrome.runtime.lastError || !resp?.ok) {
        showNotice(resp?.error || 'Could not open folder setup page.', true);
      }
    });
  });

  // Verify & Seal API key inside Gmail-bound 5-Protocol Vault (key wiped immediately from DOM input)
  btnSave.addEventListener('click', () => {
    const newKey = normalizeApiKey(inputApiKey.value);
    inputApiKey.value = '';

    if (!authState.authenticated) {
      showNotice('Sign in with Gmail first to unlock settings and seal API keys.', true);
      return;
    }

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
      brainEnabled: checkBrainEnabled.checked,
      autoVerify: checkAutoVerify ? checkAutoVerify.checked : true,
      autoSaveConversations: checkAutoSave ? checkAutoSave.checked : true
    };

    showNotice('');

    if (!newKey && authState.vaultStatus?.hasKey) {
      persistNonSecretSettings(prefsPayload, () => {
        showToastMessage('Settings updated (sealed key kept)!', 2200);
      });
      return;
    }

    if (!newKey && !authState.vaultStatus?.hasKey) {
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
        if (resp.authRequired) {
          refreshAuthState();
        }
        persistNonSecretSettings(prefsPayload);
        updateStatus(false, `API Key Error (${resp.status || 'Locked'})`);
        showNotice(resp.error || 'Gemini API rejected this API key.', true);
        return;
      }

      persistNonSecretSettings(prefsPayload, () => {
        if (resp.vaultStatus) applyVaultStatusUI(resp.vaultStatus);
        else refreshAuthState();
        if (resp.networkWarning) {
          showNotice(resp.networkWarning, true);
        }
        showToastMessage('Key verified & sealed with Gmail 5-Protocol Locks!', 2500);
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
          `In-tab ${TOGGLE_SHORTCUT_LABEL} active • <a href="#" id="link-shortcuts" style="color:#818cf8;text-decoration:none;">Set Chrome global shortcut ↗</a>`;
        document.getElementById('link-shortcuts')?.addEventListener('click', (e) => {
          e.preventDefault();
          chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
        });
      }
    });
  }

  // Open on active tab
  btnToggleTab.addEventListener('click', async () => {
    if (!authState.authenticated) return;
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
    if (!authState.authenticated) return;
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
