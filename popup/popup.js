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

  // Auth0 Gate Elements
  const auth0LockedView = document.getElementById('popup-auth0-locked-view');
  const auth0Subtitle = document.getElementById('popup-auth0-subtitle');
  const auth0SigninBox = document.getElementById('popup-auth0-signin-box');
  const auth0TenantLabel = document.getElementById('popup-auth0-tenant-label');
  const btnAuth0Signin = document.getElementById('btn-auth0-signin-popup');
  const btnAuth0EditConfig = document.getElementById('btn-auth0-edit-config-popup');
  const auth0SetupForm = document.getElementById('popup-auth0-setup-form');
  const inputAuth0Domain = document.getElementById('popup-auth0-domain');
  const inputAuth0ClientId = document.getElementById('popup-auth0-client-id');
  const inputAuth0Audience = document.getElementById('popup-auth0-audience');
  const auth0CallbackCode = document.getElementById('popup-auth0-callback-url');
  const auth0LogoutCode = document.getElementById('popup-auth0-logout-url');
  const btnCopyCallback = document.getElementById('btn-copy-callback-popup');
  const btnCopyLogout = document.getElementById('btn-copy-logout-popup');
  const btnAuth0SaveSignin = document.getElementById('btn-auth0-save-signin-popup');
  const btnAuth0CancelEdit = document.getElementById('btn-auth0-cancel-edit-popup');

  // Protected Content Elements
  const protectedContent = document.getElementById('popup-protected-content');
  const auth0Avatar = document.getElementById('popup-auth0-avatar');
  const auth0UserName = document.getElementById('popup-auth0-user-name');
  const auth0UserEmail = document.getElementById('popup-auth0-user-email');
  const btnAuth0Reconfig = document.getElementById('btn-auth0-reconfig-popup');
  const btnAuth0Signout = document.getElementById('btn-auth0-signout-popup');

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
  const btnResetVault = document.getElementById('btn-reset-vault-popup');
  const keyHint = document.getElementById('popup-key-hint');
  const btnSave = document.getElementById('btn-save-popup');
  const saveToast = document.getElementById('save-toast');
  const popupNotice = document.getElementById('popup-notice');
  const btnToggleTab = document.getElementById('btn-toggle-tab');
  const btnSummarizeTab = document.getElementById('btn-summarize-tab');

  let authState = {
    configured: false,
    authenticated: false,
    user: null,
    config: null,
    redirectUri: '',
    logoutUri: '',
    vaultStatus: { bound: false, accountMatch: false, email: '', hasKey: false, backupCount: 0 }
  };
  let isEditingAuth0Config = false;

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
      statusText.textContent = 'Auth0 Verified & Sealed';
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
      vaultBadge.textContent = `Account mismatch: vault belongs to ${vStatus.email || vStatus.sub}, not ${vStatus.mismatchEmail || authState.user?.email}. Reset vault to re-seal for this Auth0 user.`;
      inputApiKey.disabled = true;
      inputApiKey.value = '';
      inputApiKey.placeholder = 'Vault locked for another Auth0 user';
      updateStatus(false, 'Account Mismatch');
      return;
    }

    vaultCard?.classList.add('locked');
    btnResetVault.style.display = vStatus.hasKey ? 'inline-block' : 'none';
    inputApiKey.disabled = false;
    inputApiKey.value = '';
    const displayId = vStatus.email || authState.user?.email || authState.user?.sub || 'Auth0 User';
    vaultBadge.textContent = `🔒 Auth0 Bound (${displayId}) • 5 Protocol Locks Active`;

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
        keyHint.textContent = 'Protected by Auth0 Identity & 5 Protocol Locks. Once saved, your key is never revealed.';
      }
      updateStatus(false);
    }
  }

  function applyAuthStateUI(nextState) {
    if (!nextState) return;
    authState = nextState;

    if (auth0CallbackCode) auth0CallbackCode.textContent = authState.redirectUri || '';
    if (auth0LogoutCode) auth0LogoutCode.textContent = authState.logoutUri || '';

    const showSetup = !authState.configured || isEditingAuth0Config;
    if (!authState.authenticated || isEditingAuth0Config) {
      auth0LockedView.style.display = 'flex';
      protectedContent.style.display = 'none';

      if (showSetup) {
        auth0SigninBox.style.display = 'none';
        auth0SetupForm.style.display = 'flex';
        if (authState.config) {
          if (inputAuth0Domain && !inputAuth0Domain.value) inputAuth0Domain.value = authState.config.domain || '';
          if (inputAuth0ClientId && !inputAuth0ClientId.value) inputAuth0ClientId.value = authState.config.clientId || '';
          if (inputAuth0Audience && !inputAuth0Audience.value) inputAuth0Audience.value = authState.config.audience || '';
        }
        if (btnAuth0CancelEdit) {
          btnAuth0CancelEdit.style.display = authState.configured ? 'inline-block' : 'none';
        }
        if (auth0Subtitle) {
          auth0Subtitle.textContent = authState.configured
            ? 'Update your Auth0 SPA/Native application credentials and re-authenticate.'
            : 'First-time setup: connect your Auth0 tenant to lock the entire Copilot.';
        }
      } else {
        auth0SetupForm.style.display = 'none';
        auth0SigninBox.style.display = 'flex';
        if (auth0TenantLabel) {
          auth0TenantLabel.textContent = `Tenant: ${authState.config?.domain || ''}`;
        }
        if (auth0Subtitle) {
          auth0Subtitle.textContent = authState.error || 'Sign in with Auth0 PKCE to unlock Copilot, Brain Memory, and your API Vault.';
        }
      }

      updateStatus(false, authState.configured ? 'Auth0 Sign-In Required' : 'Auth0 Setup Required');
      refreshBrainCount();
      return;
    }

    auth0LockedView.style.display = 'none';
    protectedContent.style.display = 'block';

    const displayName = authState.user?.name || authState.user?.email || 'Auth0 User';
    const displayEmail = authState.user?.email || authState.user?.sub || '';
    if (auth0Avatar) auth0Avatar.textContent = displayName.trim().charAt(0).toUpperCase() || 'A';
    if (auth0UserName) auth0UserName.textContent = displayName;
    if (auth0UserEmail) {
      auth0UserEmail.textContent = authState.user?.email_verified
        ? `${displayEmail} ✓`
        : displayEmail;
    }

    applyVaultStatusUI(authState.vaultStatus);
    refreshBrainCount();
  }

  function refreshAuthState() {
    if (typeof chrome?.runtime?.sendMessage !== 'function') return;
    chrome.runtime.sendMessage({ type: 'GET_AUTH_STATE' }, (resp) => {
      if (chrome.runtime.lastError || !resp || !resp.ok) return;
      applyAuthStateUI(resp);
    });
  }

  // Load non-secret preferences & Auth0/Vault status (never loads keys or tokens)
  chrome.storage.sync.get(
    ['model', 'showFab', 'showSelectionTooltip', 'autoFallback', 'autoReadPage', 'brainEnabled'],
    (res) => {
      if (!chrome.runtime.lastError && res) {
        applyModelToUI(sanitizeModel(res.model));
        checkShowFab.checked = res.showFab !== undefined ? res.showFab : true;
        checkShowSelection.checked = res.showSelectionTooltip !== undefined ? res.showSelectionTooltip : true;
        checkAutoFallback.checked = res.autoFallback !== undefined ? res.autoFallback : true;
        checkAutoRead.checked = res.autoReadPage !== undefined ? res.autoReadPage : true;
        checkBrainEnabled.checked = res.brainEnabled !== undefined ? res.brainEnabled : true;
      }
      refreshAuthState();
    }
  );

  if (chrome.storage?.onChanged?.addListener) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (
        changes.antigravityAuth0SessionCipher ||
        changes.antigravityAuth0Config ||
        changes.antigravityVaultMeta ||
        changes.antigravityVaultCipher
      ) {
        refreshAuthState();
      } else if (Object.keys(changes).some((k) => k.startsWith('antigravityBrainVault_'))) {
        refreshBrainCount();
      }
    });
  }

  function copyUrlWithFeedback(text, btn) {
    if (!text) return;
    navigator.clipboard?.writeText(text).then(() => {
      const orig = btn.textContent;
      btn.textContent = 'Copied!';
      setTimeout(() => { btn.textContent = orig; }, 1200);
    }).catch(() => {});
  }

  btnCopyCallback?.addEventListener('click', () => copyUrlWithFeedback(authState.redirectUri, btnCopyCallback));
  btnCopyLogout?.addEventListener('click', () => copyUrlWithFeedback(authState.logoutUri, btnCopyLogout));

  btnAuth0EditConfig?.addEventListener('click', () => {
    isEditingAuth0Config = true;
    showNotice('');
    applyAuthStateUI(authState);
  });

  btnAuth0Reconfig?.addEventListener('click', () => {
    isEditingAuth0Config = true;
    showNotice('');
    if (authState.config) {
      inputAuth0Domain.value = authState.config.domain || '';
      inputAuth0ClientId.value = authState.config.clientId || '';
      inputAuth0Audience.value = authState.config.audience || '';
    }
    applyAuthStateUI(authState);
  });

  btnAuth0CancelEdit?.addEventListener('click', () => {
    isEditingAuth0Config = false;
    showNotice('');
    applyAuthStateUI(authState);
  });

  function runAuth0Login({ withFormConfig = false } = {}) {
    showNotice('');
    const activeBtn = withFormConfig ? btnAuth0SaveSignin : btnAuth0Signin;
    const origText = activeBtn.textContent;
    activeBtn.disabled = true;
    activeBtn.textContent = 'Opening Auth0 Login...';

    const payload = { type: 'AUTH0_LOGIN' };
    if (withFormConfig) {
      payload.config = {
        domain: inputAuth0Domain?.value || '',
        clientId: inputAuth0ClientId?.value || '',
        audience: inputAuth0Audience?.value || ''
      };
    }

    chrome.runtime.sendMessage(payload, (resp) => {
      activeBtn.disabled = false;
      activeBtn.textContent = origText;

      if (chrome.runtime.lastError || !resp) {
        showNotice('Could not reach extension service worker for Auth0 login.', true);
        return;
      }
      if (!resp.ok) {
        showNotice(resp.error || 'Auth0 sign-in failed.', true);
        return;
      }
      isEditingAuth0Config = false;
      if (resp.state) applyAuthStateUI(resp.state);
      else refreshAuthState();
      showToastMessage('Signed in with Auth0!', 2500);
    });
  }

  btnAuth0Signin?.addEventListener('click', () => runAuth0Login({ withFormConfig: false }));
  btnAuth0SaveSignin?.addEventListener('click', () => runAuth0Login({ withFormConfig: true }));

  btnAuth0Signout?.addEventListener('click', () => {
    showNotice('');
    btnAuth0Signout.disabled = true;
    chrome.runtime.sendMessage({ type: 'AUTH0_LOGOUT' }, (resp) => {
      btnAuth0Signout.disabled = false;
      inputApiKey.value = '';
      if (chrome.runtime.lastError || !resp?.ok) {
        showNotice(resp?.error || 'Could not sign out cleanly.', true);
        return;
      }
      isEditingAuth0Config = false;
      if (resp.state) applyAuthStateUI(resp.state);
      else refreshAuthState();
      showToastMessage('Signed out of Auth0 & locked vault.', 2200);
    });
  });

  btnResetVault?.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'RESET_VAULT' }, (resp) => {
      if (chrome.runtime.lastError || !resp?.ok) return;
      inputApiKey.value = '';
      if (resp.state) applyAuthStateUI(resp.state);
      else applyVaultStatusUI(resp.status);
      showNotice('API Key Vault reset for this Auth0 user.', false);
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

  // Verify & Seal API key inside Auth0-bound 5-Protocol Vault (key wiped immediately from DOM input)
  btnSave.addEventListener('click', () => {
    const newKey = normalizeApiKey(inputApiKey.value);
    inputApiKey.value = '';

    if (!authState.authenticated) {
      showNotice('Sign in with Auth0 first to unlock settings and seal API keys.', true);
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
      brainEnabled: checkBrainEnabled.checked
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
        showToastMessage('Key verified & sealed with Auth0 5-Protocol Locks!', 2500);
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
