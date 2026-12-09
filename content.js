// Antigravity On-Screen Copilot - Content Script
// Injected into web pages, encapsulated entirely inside Shadow DOM

(() => {
  // Clean up stale/orphaned instance from before extension reload, or exit if alive
  if (window.__antigravity_copilot_instance__) {
    try {
      if (window.__antigravity_copilot_instance__.isAlive()) {
        return;
      }
    } catch {
      // Previous instance lost extension runtime context
    }
    try {
      window.__antigravity_copilot_instance__.destroy();
    } catch {
      // Ignore cleanup errors
    }
  }

  // State
  let isOpen = false;
  let isStreaming = false;
  let currentPort = null;
  let conversationHistory = []; // { role: 'user' | 'model', parts: [{ text }] }
  let attachedContext = null; // { type: 'page' | 'selection', title: string, text: string }
  let pendingImages = []; // [{ id, mimeType, data, dataUrl, name }]
  let brainMemories = []; // [{ id, text, createdAt }]

  const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(
    navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || ''
  );
  const TOGGLE_SHORTCUT_LABEL = IS_MAC ? 'Command+A' : 'Alt+A';
  const PASTE_SHORTCUT_LABEL = IS_MAC ? 'Cmd+V' : 'Ctrl+V';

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

  const LEGACY_SYSTEM_INSTRUCTION =
    'You are Antigravity, an intelligent on-screen copilot. Keep responses insightful, well-structured, and concise. Format output using clean Markdown.';

  const PREV_DEFAULT_SYSTEM_INSTRUCTION =
    'You are Antigravity, an intelligent on-screen copilot. Keep responses insightful, well-structured, and concise. Format output using clean Markdown. ' +
    'When answering mathematics, engineering math, or physics numerical questions, always present solutions in Indian University exam/textbook style: ' +
    '(1) Structure cleanly with Given, To Find / To Prove, Formula, Step-by-Step Solution (using symbols like ∵, ∴, ⇒), and a final Answer or Hence Proved. ' +
    '(2) Never use computer programming notation (no * for multiplication, no sqrt(), raw ^, !=, or <=). Write genuine mathematical notation using clean math expressions ($...$ / $$...$$) and standard textbook symbols so equations, fractions, and matrices render visually.';

  const PREV2_DEFAULT_SYSTEM_INSTRUCTION =
    PREV_DEFAULT_SYSTEM_INSTRUCTION +
    ' ' +
    '(3) When providing code, terminal commands, or answers for websites that block copy/paste, keep code in clean fenced blocks and include concise Linux Konsole/Terminal AutoType commands using `xdotool type --clearmodifiers --delay 12 --file -` when helpful so the user can type directly into paste-restricted sites.';

  const PREV3_DEFAULT_SYSTEM_INSTRUCTION =
    PREV2_DEFAULT_SYSTEM_INSTRUCTION +
    ' ' +
    '(4) Before finalizing any answer, silently re-verify every equation step, sign, unit, code syntax, import, variable name, edge case, and Konsole command against the prompt, screenshots, `[MISTAKE GUARD RULES]`, and `[FAILED ATTEMPTS IN THIS CONVERSATION]`. If the user reports an error or wrong answer, NEVER repeat the previous failing approach — diagnose the root cause cleanly and emit `[[GUARD: mistake to avoid -> verified working fix]]` so that error is never repeated again.';

  const DEFAULT_SYSTEM_INSTRUCTION =
    PREV_DEFAULT_SYSTEM_INSTRUCTION +
    ' ' +
    '(3) STRICTLY NEVER include, print, or display any Linux Konsole/Terminal AutoType command (`xdotool`, `base64 -d`, countdown sleep loops, or `autotype.sh`) inside your response UNLESS the user explicitly asks for an AutoType / Konsole command or help typing on a paste-blocked website. ' +
    '(4) Before finalizing any answer, silently re-verify every equation step, sign, unit, code syntax, import, variable name, edge case, and requirement against the prompt, screenshots, `[MISTAKE GUARD RULES]`, and `[FAILED ATTEMPTS IN THIS CONVERSATION]`. If the user reports an error or wrong answer, NEVER repeat the previous failing approach — diagnose the root cause cleanly and emit `[[GUARD: mistake to avoid -> verified working fix]]` so that error is never repeated again.';

  function sanitizeModel(m) {
    if (!m || OUTDATED_MODELS.includes(m)) {
      return 'gemini-4-hydrogen';
    }
    if (m === 'gemini-3.8-pro') {
      return 'gemini-4-argon';
    }
    return m;
  }

  function sanitizeInstruction(instr) {
    if (
      !instr ||
      instr.trim() === LEGACY_SYSTEM_INSTRUCTION ||
      instr.trim() === PREV_DEFAULT_SYSTEM_INSTRUCTION ||
      instr.trim() === PREV2_DEFAULT_SYSTEM_INSTRUCTION ||
      instr.trim() === PREV3_DEFAULT_SYSTEM_INSTRUCTION
    ) {
      return DEFAULT_SYSTEM_INSTRUCTION;
    }
    return instr;
  }

  function isUserRequestingAutoType(text) {
    const s = String(text || '').trim();
    if (!s) return false;
    return /\b(auto[\s-]?type|xdotool|osascript|konsole(?:\s+command)?|terminal\s+command|paste[\s-]?(?:block|restrict|disable|lock)|block(?:s|ed|ing)?\s+(?:copy[\s/]+)?paste|can'?t\s+paste|cannot\s+paste|without\s+pasting)\b/i.test(s);
  }

  function sanitizeSubfolderName(name) {
    const cleaned = String(name || '')
      .trim()
      .replace(/\\/g, '/')
      .replace(/\.+/g, '.')
      .split('/')
      .map((seg) => seg.trim().replace(/^\.+|\.+$/g, '').replace(/[<>:"\\|?*\x00-\x1F]/g, '-'))
      .filter((seg) => seg && seg !== '.' && seg !== '..')
      .join('/');
    return cleaned || 'Antigravity-Copilot';
  }

  function createConversationId() {
    const d = new Date();
    const stamp = [
      d.getFullYear(),
      String(d.getMonth() + 1).padStart(2, '0'),
      String(d.getDate()).padStart(2, '0'),
      '_',
      String(d.getHours()).padStart(2, '0'),
      String(d.getMinutes()).padStart(2, '0'),
      String(d.getSeconds()).padStart(2, '0')
    ].join('');
    return `conv_${stamp}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function normalizeAutoTypePayload(text) {
    return String(text || '')
      .replace(/\r\n?/g, '\n')
      .replace(/\u00A0/g, ' ')
      .replace(/\s+$/, '');
  }

  function encodeUtf8Base64(text) {
    const bytes = new TextEncoder().encode(String(text || ''));
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  function buildKonsoleAutoTypeCommand(text, delayMs = 12) {
    const normalized = normalizeAutoTypePayload(text);
    const safeDelay = Math.max(2, Math.min(200, Math.round(Number(delayMs) || 12)));
    const b64 = encodeUtf8Base64(normalized);
    if (IS_MAC) {
      const delaySec = (safeDelay / 1000).toFixed(3);
      return `for i in 5 4 3 2 1; do printf "\\rTyping in %ss... " "$i"; sleep 1; done; echo "Go!"; osascript -e 'on run argv' -e 'set txt to do shell script "printf %s " & quoted form of (item 1 of argv) & " | base64 -D"' -e 'tell application "System Events"' -e 'repeat with c in characters of txt' -e 'if (c as text) is linefeed then' -e 'key code 36' -e 'else' -e 'keystroke (c as text)' -e 'end if' -e 'delay ${delaySec}' -e 'end repeat' -e 'end tell' -e 'end run' '${b64}'`;
    }
    return `for i in 5 4 3 2 1; do printf "\\rTyping in %ss... " "$i"; sleep 1; done; echo "Go!"; printf '%s' '${b64}' | base64 -d | xdotool type --clearmodifiers --delay ${safeDelay} --file -`;
  }

  let activeConversationId = createConversationId();
  function resetConversationId() {
    activeConversationId = createConversationId();
  }

  function normalizeApiKey(raw) {
    let k = String(raw || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
    k = k.replace(/^(?:export\s+)?(?:GEMINI_API_KEY|GOOGLE_API_KEY)\s*=\s*/i, '');
    k = k.replace(/^x-goog-api-key\s*:\s*/i, '');
    k = k.replace(/^Bearer\s+/i, '');
    k = k.trim().replace(/^(['"`])(.*)\1$/, '$2').replace(/\s+/g, '');
    return k;
  }

  let lastInjectedPageKey = null;
  let sessionFailedAttempts = [];
  let activeVerificationEpoch = 0;
  let activeVerifyPort = null;

  function abortActiveVerification() {
    activeVerificationEpoch += 1;
    if (activeVerifyPort) {
      try { activeVerifyPort.disconnect(); } catch {}
      activeVerifyPort = null;
    }
  }

  function isUserReportingError(text) {
    const s = String(text || '').trim();
    if (!s || s.startsWith('/')) return false;
    return /\b(traceback|syntaxerror|typeerror|referenceerror|nameerror|valueerror|attributeerror|indexerror|keyerror|importerror|modulenotfounderror|uncaught|exception|stack trace|segfault|command not found|permission denied|still failing|didn'?t work|does not work|not working|same error|wrong answer|incorrect|made a mistake|fix this error)\b/i.test(s);
  }

  function extractUserPromptText(userTurn) {
    return (userTurn?.parts || [])
      .map((p) => (typeof p?.text === 'string' ? p.text : ''))
      .filter(Boolean)
      .join('\n')
      .trim();
  }

  let config = {
    model: 'gemini-4-hydrogen',
    systemInstruction: DEFAULT_SYSTEM_INSTRUCTION,
    showFab: true,
    showSelectionTooltip: true,
    autoFallback: true,
    autoReadPage: true,
    brainEnabled: true,
    autoVerify: true,
    autoSaveConversations: true,
    saveSubfolder: 'Antigravity-Copilot'
  };

  function shouldAutoVerify(userTurn, displayText) {
    const txt = String(displayText || '').trim();
    if (txt.length < 40 || txt === 'Brain memory updated.') return false;
    if (config.autoVerify === false) return false;
    return Boolean(userTurn);
  }

  let authState = {
    authenticated: false,
    mode: '',
    user: null,
    chromeSignedIn: false,
    chromeEmail: '',
    hasFallbackAccount: false,
    fallbackEmail: '',
    error: ''
  };

  let vaultStatus = {
    authenticated: false,
    bound: false,
    accountMatch: false,
    email: '',
    sub: '',
    mismatchEmail: '',
    hasKey: false,
    backupCount: 0,
    locksActive: 5
  };

  // Create Host Element & Shadow Root
  const host = document.createElement('div');
  host.id = 'antigravity-copilot-host';
  host.style.cssText = 'all: initial; position: absolute; z-index: 2147483647;';
  document.documentElement.appendChild(host);

  const shadow = host.attachShadow({ mode: 'open' });

  // Inject Styles inside Shadow Root for absolute isolation
  const styleSheet = document.createElement('style');
  styleSheet.textContent = `
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    }

    /* Edge Floating Handle (FAB) */
    .copilot-fab {
      position: fixed;
      right: 0;
      top: 50%;
      transform: translateY(-50%);
      background: linear-gradient(135deg, #4f46e5, #7c3aed);
      color: white;
      padding: 10px 14px 10px 10px;
      border-radius: 24px 0 0 24px;
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 8px;
      box-shadow: -3px 4px 18px rgba(79, 70, 229, 0.45);
      transition: all 0.25s cubic-bezier(0.16, 1, 0.3, 1);
      z-index: 2147483645;
      user-select: none;
    }
    .copilot-fab:hover {
      padding-left: 14px;
      background: linear-gradient(135deg, #4338ca, #6d28d9);
      box-shadow: -4px 6px 22px rgba(79, 70, 229, 0.6);
    }
    .copilot-fab.hidden {
      display: none;
    }
    .copilot-fab svg {
      width: 18px;
      height: 18px;
      fill: currentColor;
    }
    .copilot-fab span {
      font-size: 13px;
      font-weight: 600;
      letter-spacing: 0.3px;
    }

    /* Selection Trigger Tooltip */
    .selection-tooltip {
      position: fixed;
      background: #1e1b4b;
      color: #e0e7ff;
      border: 1px solid #4338ca;
      padding: 6px 12px;
      border-radius: 20px;
      font-size: 12px;
      font-weight: 500;
      display: none;
      align-items: center;
      gap: 6px;
      cursor: pointer;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
      z-index: 2147483646;
      transition: transform 0.15s ease, opacity 0.15s ease;
      user-select: none;
    }
    .selection-tooltip:hover {
      background: #312e81;
      transform: scale(1.05);
      color: #ffffff;
    }
    .selection-tooltip svg {
      width: 14px;
      height: 14px;
      fill: #a5b4fc;
    }

    /* Main Drawer Overlay */
    .copilot-drawer {
      position: fixed;
      top: 0;
      right: 0;
      bottom: 0;
      width: 440px;
      max-width: 95vw;
      background: #0f172a;
      color: #f1f5f9;
      box-shadow: -8px 0 32px rgba(0, 0, 0, 0.55);
      border-left: 1px solid #1e293b;
      display: flex;
      flex-direction: column;
      z-index: 2147483647;
      transform: translateX(100%);
      transition: transform 0.3s cubic-bezier(0.16, 1, 0.3, 1);
      overflow: hidden;
    }
    .copilot-drawer.open {
      transform: translateX(0);
    }

    /* Resize Handle */
    .resize-handle {
      position: absolute;
      left: 0;
      top: 0;
      bottom: 0;
      width: 6px;
      cursor: ew-resize;
      background: transparent;
      transition: background 0.2s ease;
      z-index: 10;
    }
    .resize-handle:hover, .resize-handle.active {
      background: #6366f1;
    }

    /* Header */
    .copilot-header {
      padding: 14px 16px;
      background: #1e293b;
      border-bottom: 1px solid #334155;
      display: flex;
      align-items: center;
      justify-content: space-between;
      user-select: none;
    }
    .header-left {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .logo-icon {
      width: 26px;
      height: 26px;
      background: linear-gradient(135deg, #6366f1, #a855f7);
      border-radius: 8px;
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 2px 8px rgba(99, 102, 241, 0.4);
    }
    .logo-icon svg {
      width: 16px;
      height: 16px;
      fill: white;
    }
    .title-group {
      display: flex;
      flex-direction: column;
    }
    .title-text {
      font-size: 14px;
      font-weight: 700;
      color: #f8fafc;
      letter-spacing: 0.2px;
    }
    .model-badge {
      font-size: 10px;
      font-weight: 600;
      color: #818cf8;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }
    .header-actions {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .icon-btn {
      background: transparent;
      border: none;
      color: #94a3b8;
      width: 28px;
      height: 28px;
      border-radius: 6px;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: all 0.15s ease;
    }
    .icon-btn:hover {
      background: #334155;
      color: #f8fafc;
    }
    .icon-btn svg {
      width: 16px;
      height: 16px;
      fill: currentColor;
    }

    /* Context Banner */
    .context-bar {
      padding: 6px 14px;
      background: #1e1b4b;
      border-bottom: 1px solid #312e81;
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11px;
      color: #c7d2fe;
    }
    .context-bar-left {
      display: flex;
      align-items: center;
      gap: 6px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .context-bar svg {
      width: 12px;
      height: 12px;
      fill: currentColor;
      flex-shrink: 0;
    }
    .context-bar-close {
      cursor: pointer;
      opacity: 0.7;
    }
    .context-bar-close:hover {
      opacity: 1;
    }

    /* Warning / Config alert */
    .config-banner {
      background: #78350f;
      color: #fef3c7;
      padding: 8px 14px;
      font-size: 12px;
      display: none;
      align-items: center;
      justify-content: space-between;
    }
    .config-banner.active {
      display: flex;
    }
    .config-banner a {
      color: #fde68a;
      font-weight: 600;
      text-decoration: underline;
      cursor: pointer;
    }

    /* Settings View Overlay */
    .settings-panel {
      position: absolute;
      top: 56px;
      left: 0;
      right: 0;
      bottom: 0;
      background: #0f172a;
      z-index: 20;
      padding: 20px;
      overflow-y: auto;
      display: none;
    }
    .settings-panel.active {
      display: block;
    }
    .settings-title {
      font-size: 16px;
      font-weight: 700;
      margin-bottom: 16px;
      color: #f8fafc;
    }
    .form-group {
      margin-bottom: 16px;
    }
    .form-label {
      display: block;
      font-size: 12px;
      font-weight: 600;
      color: #94a3b8;
      margin-bottom: 6px;
    }
    .form-input, .form-select, .form-textarea {
      width: 100%;
      background: #1e293b;
      border: 1px solid #334155;
      color: #f8fafc;
      padding: 8px 12px;
      border-radius: 8px;
      font-size: 13px;
      outline: none;
      transition: border-color 0.2s;
    }
    .form-input:focus, .form-select:focus, .form-textarea:focus {
      border-color: #6366f1;
    }
    .form-checkbox-label {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      color: #cbd5e1;
      cursor: pointer;
    }
    .btn-save-settings {
      background: #6366f1;
      color: white;
      border: none;
      padding: 10px 16px;
      border-radius: 8px;
      font-weight: 600;
      font-size: 13px;
      cursor: pointer;
      width: 100%;
      transition: background 0.15s;
    }
    .btn-save-settings:hover {
      background: #4f46e5;
    }
    .btn-save-settings:disabled {
      opacity: 0.65;
      cursor: not-allowed;
    }
    .settings-key-status {
      display: none;
      font-size: 11px;
      line-height: 1.45;
      padding: 8px 10px;
      border-radius: 6px;
      margin-bottom: 12px;
      word-break: break-word;
    }
    .settings-key-status.error {
      display: block;
      background: rgba(239, 68, 68, 0.14);
      border: 1px solid rgba(239, 68, 68, 0.4);
      color: #fca5a5;
    }
    .settings-key-status.ok {
      display: block;
      background: rgba(16, 185, 129, 0.14);
      border: 1px solid rgba(16, 185, 129, 0.4);
      color: #6ee7b7;
    }
    .settings-key-status.info {
      display: block;
      background: rgba(99, 102, 241, 0.15);
      border: 1px solid rgba(99, 102, 241, 0.4);
      color: #c7d2fe;
    }
    .drawer-vault-card {
      background: rgba(30, 41, 59, 0.9);
      border: 1px solid #334155;
      border-radius: 8px;
      padding: 10px 12px;
      margin-bottom: 14px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .drawer-vault-card.locked {
      border-color: rgba(16, 185, 129, 0.45);
      background: rgba(6, 78, 59, 0.22);
    }
    .drawer-vault-card.mismatch {
      border-color: rgba(239, 68, 68, 0.45);
      background: rgba(127, 29, 29, 0.22);
    }
    .drawer-vault-badge {
      font-size: 12px;
      line-height: 1.4;
      color: #cbd5e1;
    }
    .btn-bind-google {
      background: linear-gradient(135deg, #2563eb, #4f46e5);
      color: #ffffff;
      border: none;
      padding: 8px 12px;
      border-radius: 7px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .btn-bind-google:hover {
      filter: brightness(1.08);
    }
    .btn-reset-vault {
      background: transparent;
      border: 1px solid rgba(239, 68, 68, 0.45);
      color: #fca5a5;
      padding: 4px 8px;
      border-radius: 5px;
      font-size: 11px;
      cursor: pointer;
      align-self: flex-start;
    }
    .btn-reset-vault:hover {
      background: rgba(239, 68, 68, 0.15);
    }

    /* Full-Drawer Gmail Lock Overlay */
    .copilot-drawer.auth-locked #btn-attach-page,
    .copilot-drawer.auth-locked #btn-capture-screen,
    .copilot-drawer.auth-locked .brain-btn-wrap,
    .copilot-drawer.auth-locked #btn-clear-chat,
    .copilot-drawer.auth-locked #btn-toggle-settings,
    .copilot-drawer.auth-locked .config-banner,
    .copilot-drawer.auth-locked .brain-panel,
    .copilot-drawer.auth-locked .settings-panel,
    .copilot-drawer.auth-locked .chat-messages,
    .copilot-drawer.auth-locked .input-container,
    .copilot-drawer.auth-locked .attachment-preview,
    .copilot-drawer.auth-locked .image-preview-strip,
    .copilot-drawer.auth-locked .copilot-footer {
      display: none !important;
    }
    .gmail-lock-screen {
      display: none;
      flex: 1;
      overflow-y: auto;
      padding: 20px 18px;
      flex-direction: column;
      gap: 14px;
      justify-content: center;
      background: #0f172a;
    }
    .copilot-drawer.auth-locked .gmail-lock-screen {
      display: flex;
    }
    .gmail-lock-card {
      background: #1e293b;
      border: 1px solid #334155;
      border-radius: 12px;
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
      box-shadow: 0 12px 28px rgba(0, 0, 0, 0.35);
    }
    .gmail-lock-hero {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .gmail-shield-badge {
      width: 40px;
      height: 40px;
      border-radius: 10px;
      background: rgba(59, 130, 246, 0.18);
      border: 1px solid rgba(99, 102, 241, 0.45);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 20px;
      flex-shrink: 0;
    }
    .gmail-lock-heading {
      font-size: 15px;
      font-weight: 700;
      color: #f8fafc;
    }
    .gmail-lock-sub {
      font-size: 12px;
      color: #94a3b8;
      line-height: 1.4;
      margin-top: 2px;
    }
    .gmail-detected-pill {
      font-size: 12px;
      color: #a7f3d0;
      background: rgba(16, 185, 129, 0.14);
      border: 1px solid rgba(16, 185, 129, 0.35);
      padding: 6px 10px;
      border-radius: 7px;
      word-break: break-all;
    }
    .gmail-pin-form {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding-top: 8px;
      border-top: 1px solid #334155;
    }
    .gmail-pin-caption {
      font-size: 11px;
      color: #94a3b8;
    }
    .gmail-status-banner {
      display: none;
      font-size: 12px;
      line-height: 1.4;
      padding: 8px 10px;
      border-radius: 7px;
      word-break: break-word;
    }
    .gmail-status-banner.error {
      display: block;
      background: rgba(239, 68, 68, 0.14);
      border: 1px solid rgba(239, 68, 68, 0.4);
      color: #fca5a5;
    }
    .gmail-status-banner.info {
      display: block;
      background: rgba(99, 102, 241, 0.16);
      border: 1px solid rgba(99, 102, 241, 0.4);
      color: #c7d2fe;
    }
    .drawer-gmail-session-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding-bottom: 8px;
      border-bottom: 1px solid #334155;
    }

    /* Chat Messages Container */
    .chat-messages {
      flex: 1;
      overflow-y: auto;
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 16px;
      scroll-behavior: smooth;
    }

    /* Welcome / Empty State */
    .empty-state {
      display: flex;
      flex-direction: column;
      align-items: center;
      text-align: center;
      margin-top: 24px;
      gap: 12px;
    }
    .empty-icon {
      width: 48px;
      height: 48px;
      background: #1e293b;
      border-radius: 12px;
      display: flex;
      align-items: center;
      justify-content: center;
      color: #818cf8;
    }
    .empty-icon svg {
      width: 28px;
      height: 28px;
      fill: currentColor;
    }
    .empty-title {
      font-size: 15px;
      font-weight: 600;
      color: #f8fafc;
    }
    .empty-subtitle {
      font-size: 12px;
      color: #94a3b8;
      max-width: 280px;
      line-height: 1.4;
    }
    .quick-actions {
      display: flex;
      flex-direction: column;
      gap: 8px;
      width: 100%;
      margin-top: 12px;
    }
    .quick-chip {
      background: #1e293b;
      border: 1px solid #334155;
      padding: 9px 14px;
      border-radius: 8px;
      color: #cbd5e1;
      font-size: 12px;
      font-weight: 500;
      text-align: left;
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 8px;
      transition: all 0.15s ease;
    }
    .quick-chip:hover {
      background: #334155;
      border-color: #6366f1;
      color: #ffffff;
      transform: translateX(3px);
    }
    .quick-chip svg {
      width: 14px;
      height: 14px;
      fill: #818cf8;
      flex-shrink: 0;
    }

    /* Message Bubbles */
    .message-row {
      display: flex;
      flex-direction: column;
      gap: 4px;
      max-width: 90%;
    }
    .message-row.user {
      align-self: flex-end;
      align-items: flex-end;
    }
    .message-row.model {
      align-self: flex-start;
      align-items: flex-start;
      max-width: 96%;
    }
    .message-bubble {
      padding: 10px 14px;
      border-radius: 12px;
      font-size: 13px;
      line-height: 1.55;
      word-break: break-word;
    }
    .message-row.user .message-bubble {
      background: linear-gradient(135deg, #4f46e5, #6366f1);
      color: white;
      border-bottom-right-radius: 4px;
      box-shadow: 0 2px 8px rgba(79, 70, 229, 0.25);
    }
    .message-row.model .message-bubble {
      background: #1e293b;
      color: #f1f5f9;
      border: 1px solid #334155;
      border-bottom-left-radius: 4px;
    }

    /* Markdown Styling in Model Bubble */
    .message-bubble h1, .message-bubble h2, .message-bubble h3 {
      font-size: 14px;
      font-weight: 700;
      margin: 10px 0 6px 0;
      color: #f8fafc;
    }
    .message-bubble p {
      margin-bottom: 8px;
    }
    .message-bubble p:last-child {
      margin-bottom: 0;
    }
    .message-bubble ul, .message-bubble ol {
      margin-left: 20px;
      margin-bottom: 8px;
    }
    .message-bubble li {
      margin-bottom: 4px;
    }
    .message-bubble blockquote {
      border-left: 3px solid #6366f1;
      padding: 4px 10px;
      margin: 8px 0;
      background: rgba(15, 23, 42, 0.45);
      border-radius: 0 6px 6px 0;
      color: #cbd5e1;
    }
    .message-bubble hr {
      border: none;
      border-top: 1px solid #334155;
      margin: 10px 0;
    }
    .msg-actions {
      display: flex;
      justify-content: flex-end;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      margin-top: 6px;
      padding-top: 4px;
      border-top: 1px solid rgba(51, 65, 85, 0.5);
    }
    .msg-copy-btn, .msg-autotype-btn {
      background: transparent;
      border: none;
      color: #94a3b8;
      font-size: 10px;
      cursor: pointer;
      padding: 2px 6px;
      border-radius: 4px;
      transition: all 0.15s;
    }
    .msg-autotype-btn {
      color: #a5b4fc;
      background: rgba(99, 102, 241, 0.12);
      border: 1px solid rgba(99, 102, 241, 0.35);
    }
    .msg-copy-btn:hover, .msg-autotype-btn:hover {
      background: #334155;
      color: #f8fafc;
    }
    .msg-autotype-btn.copied, .autotype-code-btn.copied {
      background: rgba(16, 185, 129, 0.22);
      border-color: rgba(16, 185, 129, 0.5);
      color: #6ee7b7;
    }
    .message-bubble code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      background: #0f172a;
      padding: 2px 5px;
      border-radius: 4px;
      font-size: 11px;
      color: #a5b4fc;
    }
    .code-block-wrap {
      background: #0f172a;
      border: 1px solid #334155;
      border-radius: 8px;
      margin: 8px 0;
      overflow: hidden;
    }
    .code-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 5px 10px;
      background: #1e293b;
      border-bottom: 1px solid #334155;
      font-size: 10px;
      color: #94a3b8;
    }
    .code-lang {
      text-transform: lowercase;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      color: #cbd5e1;
      font-weight: 600;
    }
    .code-actions {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .message-bubble pre {
      background: #0f172a;
      border: 1px solid #334155;
      border-radius: 8px;
      padding: 10px;
      overflow-x: auto;
      margin: 8px 0;
      position: relative;
    }
    .code-block-wrap pre {
      border: none;
      border-radius: 0;
      margin: 0;
    }
    .message-bubble pre code {
      background: transparent;
      padding: 0;
      color: #cbd5e1;
      font-size: 12px;
    }
    .copy-btn, .autotype-code-btn {
      background: #0f172a;
      border: 1px solid #475569;
      color: #94a3b8;
      padding: 2px 7px;
      border-radius: 4px;
      font-size: 10px;
      cursor: pointer;
    }
    .autotype-code-btn {
      color: #a5b4fc;
      border-color: rgba(99, 102, 241, 0.45);
      background: rgba(99, 102, 241, 0.12);
    }
    .copy-btn:hover, .autotype-code-btn:hover {
      color: #ffffff;
      background: #334155;
    }
    .btn-secondary-inline {
      flex: 1;
      background: #1e293b;
      color: #c7d2fe;
      border: 1px solid #475569;
      border-radius: 6px;
      padding: 6px 8px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      transition: background 0.15s, color 0.15s;
    }
    .btn-secondary-inline:hover {
      background: #334155;
      color: #ffffff;
    }
    .autotype-toast {
      display: none;
      margin: 0 14px 8px 14px;
      padding: 7px 10px;
      border-radius: 7px;
      background: rgba(15, 23, 42, 0.96);
      border: 1px solid rgba(99, 102, 241, 0.5);
      color: #c7d2fe;
      font-size: 11px;
      line-height: 1.4;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
    }
    .autotype-toast.active {
      display: block;
    }

    /* Streaming Cursor */
    .streaming-cursor {
      display: inline-block;
      width: 7px;
      height: 14px;
      background: #818cf8;
      vertical-align: middle;
      margin-left: 3px;
      animation: blink 0.8s infinite;
    }
    @keyframes blink {
      0%, 100% { opacity: 1; }
      50% { opacity: 0; }
    }

    /* Status & Fallback & Error Recovery */
    .status-text-line {
      font-size: 12px;
      color: #94a3b8;
      font-style: italic;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .fallback-note {
      font-size: 11px;
      color: #fbbf24;
      background: rgba(120, 53, 15, 0.35);
      border: 1px solid rgba(245, 158, 11, 0.35);
      padding: 5px 9px;
      border-radius: 6px;
      margin-bottom: 8px;
      display: block;
      line-height: 1.4;
    }
    .error-box {
      color: #fca5a5;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .error-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 2px;
    }
    .error-action-btn {
      background: #0f172a;
      border: 1px solid #475569;
      color: #e2e8f0;
      padding: 4px 10px;
      border-radius: 6px;
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      transition: all 0.15s ease;
    }
    .error-action-btn:hover {
      background: #334155;
      border-color: #818cf8;
      color: #ffffff;
    }

    /* Message Context Badge */
    .message-context-tag {
      font-size: 10px;
      color: #94a3b8;
      display: flex;
      align-items: center;
      gap: 4px;
      margin-bottom: 2px;
    }

    /* Input Footer */
    .copilot-footer {
      padding: 12px 14px;
      background: #1e293b;
      border-top: 1px solid #334155;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .active-attachment-chip {
      background: #312e81;
      color: #c7d2fe;
      padding: 4px 10px;
      border-radius: 6px;
      font-size: 11px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      width: fit-content;
      max-width: 100%;
    }
    .active-attachment-chip span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .active-attachment-chip button {
      background: none;
      border: none;
      color: #a5b4fc;
      cursor: pointer;
      padding: 0;
      font-size: 12px;
      line-height: 1;
    }
    .input-container {
      display: flex;
      align-items: flex-end;
      gap: 8px;
      background: #0f172a;
      border: 1px solid #334155;
      border-radius: 12px;
      padding: 8px 10px;
      transition: border-color 0.2s ease;
    }
    .input-container:focus-within {
      border-color: #6366f1;
      box-shadow: 0 0 0 1px #6366f1;
    }
    .chat-textarea {
      flex: 1;
      background: transparent;
      border: none;
      color: #f8fafc;
      font-size: 13px;
      line-height: 1.45;
      resize: none;
      max-height: 120px;
      outline: none;
      min-height: 22px;
    }
    .chat-textarea::placeholder {
      color: #64748b;
    }
    .input-tools {
      display: flex;
      align-items: center;
      gap: 4px;
    }
    .tool-btn {
      background: transparent;
      border: none;
      color: #64748b;
      width: 28px;
      height: 28px;
      border-radius: 6px;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: all 0.15s ease;
    }
    .tool-btn:hover {
      background: #1e293b;
      color: #cbd5e1;
    }
    .tool-btn svg {
      width: 16px;
      height: 16px;
      fill: currentColor;
    }
    .send-btn {
      background: #6366f1;
      color: white;
      border: none;
      width: 30px;
      height: 30px;
      border-radius: 8px;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: background 0.15s ease, transform 0.1s ease;
      flex-shrink: 0;
    }
    .send-btn:hover {
      background: #4f46e5;
    }
    .send-btn:active {
      transform: scale(0.96);
    }
    .send-btn.stop {
      background: #ef4444;
    }
    .send-btn.stop:hover {
      background: #dc2626;
    }
    .send-btn svg {
      width: 14px;
      height: 14px;
      fill: currentColor;
    }
    .footer-hints {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 11px;
      color: #64748b;
      padding: 0 4px;
    }
    .auto-read-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      background: #0f172a;
      border: 1px solid #334155;
      color: #94a3b8;
      padding: 3px 9px;
      border-radius: 999px;
      font-size: 11px;
      cursor: pointer;
      max-width: 240px;
      transition: all 0.15s ease;
    }
    .auto-read-pill:hover {
      border-color: #6366f1;
      color: #e2e8f0;
    }
    .auto-read-pill.active {
      background: rgba(49, 46, 129, 0.55);
      border-color: #4f46e5;
      color: #c7d2fe;
    }
    .auto-read-pill span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .auto-read-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: #64748b;
      flex-shrink: 0;
    }
    .auto-read-pill.active .auto-read-dot {
      background: #34d399;
      box-shadow: 0 0 6px rgba(52, 211, 153, 0.65);
    }

    /* Textbook Mathematical Typesetting */
    .math-display {
      display: block;
      margin: 10px 0;
      padding: 10px 12px;
      background: rgba(15, 23, 42, 0.65);
      border: 1px solid #334155;
      border-radius: 8px;
      overflow-x: auto;
      text-align: center;
      font-family: "Cambria Math", "STIX Two Math", "Latin Modern Math", "Times New Roman", Georgia, serif;
      font-size: 14px;
      line-height: 1.5;
      color: #f8fafc;
    }
    .math-inline {
      font-family: "Cambria Math", "STIX Two Math", "Latin Modern Math", "Times New Roman", Georgia, serif;
      font-size: 1.05em;
      color: #f8fafc;
      white-space: nowrap;
    }
    .math-display sub, .math-inline sub,
    .math-display sup, .math-inline sup {
      font-size: 0.74em;
      line-height: 0;
      position: relative;
      vertical-align: baseline;
    }
    .math-display sup, .math-inline sup {
      top: -0.42em;
    }
    .math-display sub, .math-inline sub {
      bottom: -0.22em;
    }
    .math-frac {
      display: inline-flex;
      flex-direction: column;
      align-items: center;
      vertical-align: middle;
      margin: 0 3px;
      font-size: 0.9em;
      line-height: 1.15;
    }
    .math-frac-num {
      padding: 0 4px 2px;
      border-bottom: 1.2px solid currentColor;
      text-align: center;
    }
    .math-frac-den {
      padding: 2px 4px 0;
      text-align: center;
    }
    .math-matrix {
      display: inline-flex;
      align-items: stretch;
      vertical-align: middle;
      margin: 2px 4px;
    }
    .math-matrix-body {
      display: inline-table;
      border-collapse: collapse;
    }
    .math-matrix-row {
      display: table-row;
    }
    .math-matrix-cell {
      display: table-cell;
      padding: 2px 8px;
      text-align: center;
      vertical-align: middle;
    }
    .math-matrix-cases .math-matrix-cell,
    .math-matrix-aligned .math-matrix-cell {
      text-align: left;
      padding: 2px 8px;
    }
    .math-bracket-left, .math-bracket-right {
      display: block;
      width: 6px;
      flex-shrink: 0;
    }
    .math-matrix-bmatrix .math-bracket-left,
    .math-matrix-smallmatrix .math-bracket-left {
      border-left: 1.6px solid currentColor;
      border-top: 1.6px solid currentColor;
      border-bottom: 1.6px solid currentColor;
    }
    .math-matrix-bmatrix .math-bracket-right,
    .math-matrix-smallmatrix .math-bracket-right {
      border-right: 1.6px solid currentColor;
      border-top: 1.6px solid currentColor;
      border-bottom: 1.6px solid currentColor;
    }
    .math-matrix-pmatrix .math-bracket-left {
      border-left: 1.8px solid currentColor;
      border-radius: 65% / 14%;
      width: 7px;
    }
    .math-matrix-pmatrix .math-bracket-right {
      border-right: 1.8px solid currentColor;
      border-radius: 65% / 14%;
      width: 7px;
    }
    .math-matrix-vmatrix .math-bracket-left {
      border-left: 1.6px solid currentColor;
      width: 3px;
    }
    .math-matrix-vmatrix .math-bracket-right {
      border-right: 1.6px solid currentColor;
      width: 3px;
    }
    .math-matrix-Vmatrix .math-bracket-left {
      border-left: 3.5px double currentColor;
      width: 5px;
    }
    .math-matrix-Vmatrix .math-bracket-right {
      border-right: 3.5px double currentColor;
      width: 5px;
    }
    .math-matrix-Bmatrix .math-bracket-left,
    .math-matrix-cases .math-bracket-left {
      border-left: 1.8px solid currentColor;
      border-top: 1.2px solid currentColor;
      border-bottom: 1.2px solid currentColor;
      border-top-left-radius: 7px;
      border-bottom-left-radius: 7px;
      width: 7px;
    }
    .math-matrix-Bmatrix .math-bracket-right {
      border-right: 1.8px solid currentColor;
      border-top: 1.2px solid currentColor;
      border-bottom: 1.2px solid currentColor;
      border-top-right-radius: 7px;
      border-bottom-right-radius: 7px;
      width: 7px;
    }
    .math-sqrt-wrap {
      display: inline-flex;
      align-items: baseline;
      vertical-align: baseline;
    }
    .math-root-deg {
      font-size: 0.7em;
      margin-right: -2px;
      vertical-align: super;
    }
    .math-sqrt-sign {
      font-size: 1.12em;
      margin-right: 1px;
    }
    .math-sqrt-body {
      border-top: 1.2px solid currentColor;
      padding: 1px 3px 0 2px;
      display: inline-block;
    }
    .math-overline {
      border-top: 1.2px solid currentColor;
      padding-top: 1px;
      display: inline-block;
    }
    .math-fn {
      font-style: normal;
      margin: 0 2px;
    }
    .math-align-block {
      display: inline-flex;
      flex-direction: column;
      gap: 4px;
      text-align: left;
    }
    .math-align-row {
      white-space: nowrap;
    }

    /* Pasted / Attached Images */
    .input-container.drag-over {
      border-color: #818cf8;
      background: rgba(49, 46, 129, 0.35);
      box-shadow: 0 0 0 2px rgba(99, 102, 241, 0.4);
    }
    .image-preview-strip {
      display: none;
      flex-wrap: wrap;
      gap: 8px;
      padding: 2px 0;
    }
    .image-preview-strip.active {
      display: flex;
    }
    .image-thumb-card {
      position: relative;
      width: 56px;
      height: 56px;
      border-radius: 8px;
      overflow: hidden;
      border: 1px solid #4338ca;
      background: #0f172a;
      flex-shrink: 0;
    }
    .image-thumb-img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }
    .image-thumb-remove {
      position: absolute;
      top: 2px;
      right: 2px;
      width: 16px;
      height: 16px;
      border-radius: 50%;
      background: rgba(15, 23, 42, 0.88);
      color: #f8fafc;
      border: 1px solid #475569;
      font-size: 11px;
      line-height: 1;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .image-thumb-remove:hover {
      background: #ef4444;
      border-color: #ef4444;
    }
    .user-bubble-images {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-bottom: 6px;
    }
    .user-bubble-img {
      max-width: 160px;
      max-height: 140px;
      border-radius: 8px;
      border: 1px solid rgba(255, 255, 255, 0.25);
      object-fit: cover;
      display: block;
    }

    /* Brain / Persistent Memory Panel */
    .brain-btn-wrap {
      position: relative;
      display: inline-flex;
    }
    .brain-count-badge {
      position: absolute;
      top: -2px;
      right: -2px;
      min-width: 14px;
      height: 14px;
      padding: 0 3px;
      border-radius: 999px;
      background: #8b5cf6;
      color: #ffffff;
      font-size: 9px;
      font-weight: 700;
      display: none;
      align-items: center;
      justify-content: center;
      pointer-events: none;
    }
    .brain-count-badge.visible {
      display: flex;
    }
    .brain-panel {
      position: absolute;
      top: 56px;
      left: 0;
      right: 0;
      bottom: 0;
      background: #0f172a;
      z-index: 21;
      padding: 18px;
      display: none;
      flex-direction: column;
      gap: 12px;
      overflow-y: auto;
    }
    .brain-panel.active {
      display: flex;
    }
    .brain-header-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .brain-add-row {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .brain-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
      overflow-y: auto;
      flex: 1;
    }
    .brain-card {
      background: #1e293b;
      border: 1px solid #334155;
      border-radius: 8px;
      padding: 9px 11px;
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 8px;
    }
    .brain-card-text {
      font-size: 12px;
      line-height: 1.45;
      color: #e2e8f0;
      word-break: break-word;
      flex: 1;
    }
    .brain-card-meta {
      font-size: 10px;
      color: #64748b;
      margin-top: 3px;
    }
    .brain-delete-btn {
      background: transparent;
      border: none;
      color: #94a3b8;
      cursor: pointer;
      padding: 2px 5px;
      border-radius: 4px;
      font-size: 12px;
      flex-shrink: 0;
    }
    .brain-delete-btn:hover {
      background: rgba(239, 68, 68, 0.2);
      color: #f87171;
    }
    .brain-empty {
      font-size: 12px;
      color: #64748b;
      text-align: center;
      padding: 20px 10px;
      border: 1px dashed #334155;
      border-radius: 8px;
      line-height: 1.5;
    }
    .brain-clear-btn {
      background: transparent;
      border: 1px solid #475569;
      color: #fca5a5;
      padding: 5px 10px;
      border-radius: 6px;
      font-size: 11px;
      cursor: pointer;
    }
    .brain-clear-btn:hover {
      background: rgba(239, 68, 68, 0.15);
      border-color: #ef4444;
    }
    .brain-saved-pill {
      margin-top: 8px;
      padding: 5px 9px;
      border-radius: 6px;
      background: rgba(91, 33, 182, 0.28);
      border: 1px solid rgba(139, 92, 246, 0.45);
      color: #ddd6fe;
      font-size: 11px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .brain-undo-btn {
      background: transparent;
      border: 1px solid rgba(167, 139, 250, 0.5);
      color: #c4b5fd;
      padding: 1px 6px;
      border-radius: 4px;
      font-size: 10px;
      cursor: pointer;
      flex-shrink: 0;
    }
    .brain-undo-btn:hover {
      background: rgba(139, 92, 246, 0.35);
      color: #ffffff;
    }
    .brain-guard-badge {
      display: inline-block;
      margin-right: 6px;
      padding: 1px 6px;
      border-radius: 4px;
      background: rgba(245, 158, 11, 0.16);
      border: 1px solid rgba(245, 158, 11, 0.45);
      color: #fcd34d;
      font-size: 9px;
      font-weight: 700;
      letter-spacing: 0.2px;
      text-transform: uppercase;
    }
    .msg-verify-btn {
      background: rgba(16, 185, 129, 0.1);
      border: 1px solid rgba(16, 185, 129, 0.35);
      color: #6ee7b7;
      font-size: 10px;
      cursor: pointer;
      padding: 2px 7px;
      border-radius: 4px;
      transition: all 0.15s;
    }
    .msg-verify-btn:hover:not(:disabled) {
      background: rgba(16, 185, 129, 0.25);
      color: #ecfdf5;
    }
    .msg-verify-btn:disabled {
      opacity: 0.65;
      cursor: wait;
    }
    .verify-status-bar {
      margin-top: 8px;
      padding: 5px 9px;
      border-radius: 6px;
      font-size: 10.5px;
      line-height: 1.4;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .verify-status-bar.pending {
      background: rgba(99, 102, 241, 0.14);
      border: 1px solid rgba(99, 102, 241, 0.35);
      color: #c7d2fe;
    }
    .verify-status-bar.passed {
      background: rgba(16, 185, 129, 0.12);
      border: 1px solid rgba(16, 185, 129, 0.35);
      color: #6ee7b7;
    }
    .verify-status-bar.warning {
      background: rgba(245, 158, 11, 0.12);
      border: 1px solid rgba(245, 158, 11, 0.35);
      color: #fcd34d;
    }
    .verify-corrected-banner {
      margin-bottom: 10px;
      padding: 8px 10px;
      border-radius: 7px;
      background: rgba(16, 185, 129, 0.13);
      border: 1px solid rgba(16, 185, 129, 0.45);
      color: #a7f3d0;
      font-size: 11px;
      line-height: 1.45;
    }
    .verify-corrected-banner ul {
      margin: 4px 0 0 16px;
      padding: 0;
    }
    .verify-corrected-banner li {
      margin: 2px 0;
    }
  `;
  shadow.appendChild(styleSheet);

  // Helper icons SVGs
  const icons = {
    sparkle: `<svg viewBox="0 0 24 24"><path d="M12 2L14.2 8.3L20.5 10.5L14.2 12.7L12 19L9.8 12.7L3.5 10.5L9.8 8.3L12 2Z"/></svg>`,
    close: `<svg viewBox="0 0 24 24"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>`,
    gear: `<svg viewBox="0 0 24 24"><path d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z"/></svg>`,
    trash: `<svg viewBox="0 0 24 24"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>`,
    send: `<svg viewBox="0 0 24 24"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>`,
    stop: `<svg viewBox="0 0 24 24"><path d="M6 6h12v12H6z"/></svg>`,
    attach: `<svg viewBox="0 0 24 24"><path d="M16.5 6v11.5c0 2.21-1.79 4-4 4s-4-1.79-4-4V5a2.5 2.5 0 0 1 5 0v10.5c0 .83-.67 1.5-1.5 1.5s-1.5-.67-1.5-1.5V6H9v9.5a3 3 0 0 0 6 0V5c0-2.21-1.79-4-4-4S7 2.79 7 5v12.5c0 3.04 2.46 5.5 5.5 5.5s5.5-2.46 5.5-5.5V6h-1.5z"/></svg>`,
    page: `<svg viewBox="0 0 24 24"><path d="M14 2H6c-1.1 0-1.99.9-1.99 2L4 20c0 1.1.89 2 1.99 2H18c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z"/></svg>`,
    camera: `<svg viewBox="0 0 24 24"><path d="M9 2L7.17 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2h-3.17L15 2H9zm3 15c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5z"/></svg>`,
    image: `<svg viewBox="0 0 24 24"><path d="M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z"/></svg>`,
    brain: `<svg viewBox="0 0 24 24"><path d="M9.5 2C7.6 2 6 3.5 6 5.4c0 .3.04.59.11.87C4.37 6.8 3.1 8.42 3.1 10.35c0 1.37.65 2.6 1.66 3.38-.17.46-.26.96-.26 1.47 0 2.38 1.92 4.3 4.3 4.3.71 0 1.38-.17 1.97-.48.37.29.83.48 1.33.48h.4V2.5c-.58-.32-1.26-.5-2-.5H9.5zm5 0c-.74 0-1.42.18-2 .5V19.5h.4c.5 0 .96-.19 1.33-.48.59.31 1.26.48 1.97.48 2.38 0 4.3-1.92 4.3-4.3 0-.51-.09-1.01-.26-1.47 1.01-.78 1.66-2.01 1.66-3.38 0-1.93-1.27-3.55-3.01-4.08.07-.28.11-.57.11-.87C18 3.5 16.4 2 14.5 2z"/></svg>`,
    summary: `<svg viewBox="0 0 24 24"><path d="M4 6h16v2H4zm0 5h16v2H4zm0 5h11v2H4z"/></svg>`
  };

  // Render FAB Tab (Edge Trigger)
  const fab = document.createElement('div');
  fab.className = 'copilot-fab';
  fab.title = `Open Antigravity Copilot (${TOGGLE_SHORTCUT_LABEL})`;
  fab.innerHTML = `${icons.sparkle}<span>Antigravity</span>`;
  shadow.appendChild(fab);

  // Render Selection Tooltip
  const selectionTooltip = document.createElement('div');
  selectionTooltip.className = 'selection-tooltip';
  selectionTooltip.innerHTML = `${icons.sparkle}<span>Ask Antigravity</span>`;
  shadow.appendChild(selectionTooltip);

  // Render Drawer Structure (starts Gmail-locked until background verifies session)
  const drawer = document.createElement('div');
  drawer.className = 'copilot-drawer auth-locked';
  drawer.innerHTML = `
    <div class="resize-handle" title="Drag to resize"></div>
    
    <header class="copilot-header">
      <div class="header-left">
        <div class="logo-icon">${icons.sparkle}</div>
        <div class="title-group">
          <span class="title-text">Antigravity Copilot</span>
          <span class="model-badge" id="badge-model">GEMINI 4 HYDROGEN</span>
        </div>
      </div>
      <div class="header-actions">
        <button class="icon-btn" id="btn-attach-page" title="Attach Current Page Content">${icons.page}</button>
        <button class="icon-btn" id="btn-capture-screen" title="Capture Screen (Vision)">${icons.camera}</button>
        <div class="brain-btn-wrap">
          <button class="icon-btn" id="btn-toggle-brain" title="Brain Memory (Saved Knowledge)">${icons.brain}</button>
          <span class="brain-count-badge" id="brain-count-badge">0</span>
        </div>
        <button class="icon-btn" id="btn-clear-chat" title="Clear Chat History">${icons.trash}</button>
        <button class="icon-btn" id="btn-toggle-settings" title="Settings">${icons.gear}</button>
        <button class="icon-btn" id="btn-close-drawer" title="Close (${TOGGLE_SHORTCUT_LABEL})">${icons.close}</button>
      </div>
    </header>

    <div class="gmail-lock-screen" id="gmail-lock-screen">
      <div class="gmail-lock-card">
        <div class="gmail-lock-hero">
          <div class="gmail-shield-badge">✉️</div>
          <div>
            <div class="gmail-lock-heading">Protected by Gmail</div>
            <div class="gmail-lock-sub" id="drawer-gmail-subtitle">Sign in with your Gmail account to unlock Copilot, Brain Memory, and your API Vault.</div>
          </div>
        </div>

        <div id="drawer-gmail-detected-pill" class="gmail-detected-pill" style="display: none;"></div>
        <button type="button" class="btn-bind-google" id="btn-gmail-signin-drawer">✉️ Sign In with Gmail</button>

        <div id="drawer-gmail-pin-row" class="gmail-pin-form" style="display: none;">
          <div class="gmail-pin-caption">Chrome profile not signed in? Sign in with Gmail + Lock PIN:</div>
          <input type="email" id="input-gmail-email-drawer" class="form-input" placeholder="Your Gmail (e.g. name@gmail.com)" autocomplete="email">
          <input type="password" id="input-gmail-pin-drawer" class="form-input" placeholder="Lock PIN / passphrase (min 4 chars)" autocomplete="off">
          <div style="display: flex; gap: 8px; align-items: center;">
            <button type="button" class="btn-bind-google" id="btn-gmail-pin-signin-drawer" style="flex: 1;">Unlock with Gmail & PIN</button>
            <button type="button" class="btn-reset-vault" id="btn-gmail-reset-cred-drawer" style="display: none;">Reset</button>
          </div>
        </div>

        <div id="drawer-gmail-status" class="gmail-status-banner"></div>
      </div>
    </div>

    <div class="config-banner" id="config-banner">
      <span id="config-banner-text">Lock your Gemini API key with the 5-Protocol Vault to use Copilot.</span>
      <a id="link-open-settings">Lock Key 🔒</a>
    </div>

    <div class="brain-panel" id="brain-panel">
      <div class="brain-header-row">
        <div class="settings-title" style="margin-bottom: 0;">🧠 Brain Memory</div>
        <button type="button" class="brain-clear-btn" id="btn-clear-brain">Clear All</button>
      </div>
      <div style="font-size: 11px; color: #94a3b8; line-height: 1.4;">
        Facts, preferences, syllabus, or instructions saved here are encrypted per Gmail account and persist across all tabs and restarts. You can also say <em>"Remember that..."</em> or type <code>/remember ...</code> in chat.
      </div>
      <div class="form-group" style="margin-bottom: 0;">
        <label class="form-checkbox-label">
          <input type="checkbox" id="check-brain-enabled-panel"> Use Brain Memory in conversations
        </label>
      </div>
      <div class="brain-add-row">
        <textarea id="input-brain-memory" class="form-textarea" rows="2" placeholder="Add memory (e.g. I study ECE at VTU, always give Indian University exam steps)..."></textarea>
        <button type="button" class="btn-save-settings" id="btn-add-brain">+ Save to Brain</button>
      </div>
      <input type="text" id="input-brain-search" class="form-input" placeholder="Search saved memories...">
      <div class="brain-list" id="brain-list"></div>
    </div>

    <div class="settings-panel" id="settings-panel">
      <div class="settings-title">Gmail Identity & 5-Protocol Vault</div>
      <div class="drawer-vault-card" id="drawer-vault-card">
        <div class="drawer-gmail-session-row">
          <div id="drawer-gmail-user-label" class="drawer-vault-badge" style="color: #f8fafc; font-weight: 600;">Gmail Verified Session</div>
          <div style="display: flex; gap: 6px; flex-shrink: 0;">
            <button type="button" class="btn-reset-vault" id="btn-gmail-signout-drawer">Sign Out</button>
          </div>
        </div>
        <div class="drawer-vault-badge" id="drawer-vault-badge">Checking Gmail vault lock...</div>
        <button type="button" class="btn-reset-vault" id="btn-reset-vault-drawer" style="display: none;">Reset API Key Vault</button>
      </div>
      <div class="form-group">
        <label class="form-label">Google Gemini API Key (Write-Only 🔒)</label>
        <input type="password" id="input-api-key" class="form-input" placeholder="Paste Gemini key (never displayed once locked)" autocomplete="off">
        <div id="drawer-key-hint" style="font-size: 11px; color: #64748b; margin-top: 4px;">Sealed using Gmail Identity & 5 Protocol Locks. Once locked, the key is never revealed again.</div>
      </div>
      <div class="form-group">
        <label class="form-label" style="display: flex; justify-content: space-between; align-items: center;">
          <span>Backup API Keys (Write-Only, Separate Projects)</span>
          <button type="button" id="btn-clear-backup-keys" class="btn-reset-vault" style="display: none;">Clear Backups</button>
        </label>
        <textarea id="input-backup-keys" class="form-textarea" rows="2" placeholder="Optional: paste backup keys (1 per line) — never displayed once locked"></textarea>
      </div>
      <div class="form-group">
        <label class="form-label">Model Selection</label>
        <select id="select-model" class="form-select">
          <option value="gemini-4-hydrogen">Gemini 4 Hydrogen (Recommended Daily Driver)</option>
          <option value="gemini-4-neon">Gemini 4 Neon (Frontier Reasoning - Paid Tier)</option>
          <option value="gemini-4-carbon">Gemini 4 Carbon (Deep Reasoning)</option>
          <option value="gemini-4-argon">Gemini 4 Argon (Fast Interactive)</option>
          <option value="gemini-3.8-flash">Gemini 3.8 Flash (High Speed & Efficiency)</option>
          <option value="gemini-3.6-flash">Gemini 3.6 Flash (Fast Workhorse)</option>
          <option value="gemini-3.5-flash-lite">Gemini 3.5 Flash-Lite (High Throughput)</option>
          <option value="gemini-3.1-flash-lite">Gemini 3.1 Flash-Lite (Ultra-Fast)</option>
          <option value="gemini-3.1-pro-preview">Gemini 3.1 Pro Preview (Complex Tasks)</option>
          <option value="custom">Custom Model ID...</option>
        </select>
        <input type="text" id="input-custom-model" class="form-input" placeholder="e.g. gemini-4-hydrogen" style="display: none; margin-top: 6px;">
      </div>
      <div class="form-group">
        <label class="form-label">System Instructions</label>
        <textarea id="input-instructions" class="form-textarea" rows="3" placeholder="Persona and behavior guidelines..."></textarea>
      </div>
      <div class="form-group">
        <label class="form-checkbox-label">
          <input type="checkbox" id="check-show-fab"> Show Floating Tab on Screen
        </label>
      </div>
      <div class="form-group">
        <label class="form-checkbox-label">
          <input type="checkbox" id="check-show-selection"> Show Tooltip on Text Selection
        </label>
      </div>
      <div class="form-group">
        <label class="form-checkbox-label">
          <input type="checkbox" id="check-auto-fallback"> Auto-switch models & recover from 429/503 limits
        </label>
      </div>
      <div class="form-group">
        <label class="form-checkbox-label">
          <input type="checkbox" id="check-auto-read"> Auto-read active tab in chat
        </label>
      </div>
      <div class="form-group">
        <label class="form-checkbox-label">
          <input type="checkbox" id="check-brain-enabled"> Use Brain Memory across tabs
        </label>
      </div>
      <div class="form-group">
        <label class="form-checkbox-label">
          <input type="checkbox" id="check-auto-verify"> Auto-reverify &amp; self-correct mistakes before finalizing
        </label>
      </div>
      <div class="form-group">
        <label class="form-checkbox-label">
          <input type="checkbox" id="check-auto-save"> Auto-save Chats &amp; AutoType silently (No download popups)
        </label>
      </div>
      <div class="form-group">
        <label class="form-label" for="input-save-subfolder">Export Subfolder Name (for Custom Folder / Manual Export)</label>
        <input type="text" id="input-save-subfolder" class="form-input" placeholder="Antigravity-Copilot">
        <div id="drawer-folder-status" style="font-size: 10px; color: #94a3b8; margin-top: 4px;">Silent archive active (pick Custom Folder for direct Linux disk sync)</div>
        <div style="display: flex; gap: 6px; margin-top: 6px;">
          <button type="button" class="btn-secondary-inline" id="btn-open-folder-setup-drawer">📁 Pick Custom System Folder</button>
          <button type="button" class="btn-secondary-inline" id="btn-export-conv-drawer">💾 Export Chat Now</button>
        </div>
      </div>
      <div id="settings-key-status" class="settings-key-status"></div>
      <button class="btn-save-settings" id="btn-save-settings">Verify & Save Settings</button>
    </div>

    <div class="chat-messages" id="chat-messages">
      <div class="empty-state" id="empty-state">
        <div class="empty-icon">${icons.sparkle}</div>
        <div class="empty-title">Ready when you are</div>
        <div class="empty-subtitle">Paste screenshots (${PASTE_SHORTCUT_LABEL}), save long-term facts to Brain, summarize pages, or chat without switching tabs.</div>
        <div class="quick-actions">
          <div class="quick-chip" id="chip-summarize">
            ${icons.summary}
            <span>Summarize this webpage</span>
          </div>
          <div class="quick-chip" id="chip-keypoints">
            ${icons.sparkle}
            <span>Extract key takeaways & action items</span>
          </div>
          <div class="quick-chip" id="chip-explain">
            ${icons.page}
            <span>Explain the main idea simply</span>
          </div>
        </div>
      </div>
    </div>

    <div id="autotype-toast" class="autotype-toast"></div>

    <footer class="copilot-footer">
      <div id="attachment-preview" style="display: none;"></div>
      <div id="image-preview-strip" class="image-preview-strip"></div>
      <div class="input-container" id="input-container">
        <textarea class="chat-textarea" id="chat-textarea" placeholder="Ask Antigravity (Enter to send, Shift+Enter newline, ${PASTE_SHORTCUT_LABEL} image)..." rows="1"></textarea>
        <input type="file" id="input-image-file" accept="image/*" multiple style="display: none;">
        <div class="input-tools">
          <button type="button" class="tool-btn" id="btn-attach-image" title="Attach or paste image (${PASTE_SHORTCUT_LABEL})">
            ${icons.image}
          </button>
          <button class="send-btn" id="btn-send-message" title="Send message (Enter)">
            ${icons.send}
          </button>
        </div>
      </div>
      <div class="footer-hints">
        <button type="button" class="auto-read-pill active" id="auto-read-pill" title="Click to toggle automatic reading of the current tab">
          <span class="auto-read-dot"></span>
          <span id="auto-read-label">Auto-reading tab</span>
        </button>
        <span id="token-hint">${PASTE_SHORTCUT_LABEL} image • ${TOGGLE_SHORTCUT_LABEL} toggle</span>
      </div>
    </footer>
  `;
  shadow.appendChild(drawer);

  // DOM references inside Shadow Root
  const badgeModel = shadow.getElementById('badge-model');
  const btnCloseDrawer = shadow.getElementById('btn-close-drawer');
  const btnToggleSettings = shadow.getElementById('btn-toggle-settings');
  const btnToggleBrain = shadow.getElementById('btn-toggle-brain');
  const brainCountBadge = shadow.getElementById('brain-count-badge');
  const btnClearChat = shadow.getElementById('btn-clear-chat');
  const btnAttachPage = shadow.getElementById('btn-attach-page');
  const btnCaptureScreen = shadow.getElementById('btn-capture-screen');
  const configBanner = shadow.getElementById('config-banner');
  const configBannerText = shadow.getElementById('config-banner-text');
  const linkOpenSettings = shadow.getElementById('link-open-settings');
  const brainPanel = shadow.getElementById('brain-panel');
  const btnClearBrain = shadow.getElementById('btn-clear-brain');
  const checkBrainEnabledPanel = shadow.getElementById('check-brain-enabled-panel');
  const inputBrainMemory = shadow.getElementById('input-brain-memory');
  const btnAddBrain = shadow.getElementById('btn-add-brain');
  const inputBrainSearch = shadow.getElementById('input-brain-search');
  const brainListEl = shadow.getElementById('brain-list');
  const settingsPanel = shadow.getElementById('settings-panel');
  const gmailLockScreen = shadow.getElementById('gmail-lock-screen');
  const drawerGmailSubtitle = shadow.getElementById('drawer-gmail-subtitle');
  const drawerGmailDetectedPill = shadow.getElementById('drawer-gmail-detected-pill');
  const btnGmailSigninDrawer = shadow.getElementById('btn-gmail-signin-drawer');
  const drawerGmailPinRow = shadow.getElementById('drawer-gmail-pin-row');
  const inputGmailEmailDrawer = shadow.getElementById('input-gmail-email-drawer');
  const inputGmailPinDrawer = shadow.getElementById('input-gmail-pin-drawer');
  const btnGmailPinSigninDrawer = shadow.getElementById('btn-gmail-pin-signin-drawer');
  const btnGmailResetCredDrawer = shadow.getElementById('btn-gmail-reset-cred-drawer');
  const drawerGmailStatus = shadow.getElementById('drawer-gmail-status');
  const drawerGmailUserLabel = shadow.getElementById('drawer-gmail-user-label');
  const btnGmailSignoutDrawer = shadow.getElementById('btn-gmail-signout-drawer');
  const drawerVaultCard = shadow.getElementById('drawer-vault-card');
  const drawerVaultBadge = shadow.getElementById('drawer-vault-badge');
  const btnResetVaultDrawer = shadow.getElementById('btn-reset-vault-drawer');
  const drawerKeyHint = shadow.getElementById('drawer-key-hint');
  const btnClearBackupKeys = shadow.getElementById('btn-clear-backup-keys');
  const inputApiKey = shadow.getElementById('input-api-key');
  const inputBackupKeys = shadow.getElementById('input-backup-keys');
  const settingsKeyStatus = shadow.getElementById('settings-key-status');
  const selectModel = shadow.getElementById('select-model');
  const inputCustomModel = shadow.getElementById('input-custom-model');
  const inputInstructions = shadow.getElementById('input-instructions');
  const checkShowFab = shadow.getElementById('check-show-fab');
  const checkShowSelection = shadow.getElementById('check-show-selection');
  const checkAutoFallback = shadow.getElementById('check-auto-fallback');
  const checkAutoRead = shadow.getElementById('check-auto-read');
  const checkBrainEnabled = shadow.getElementById('check-brain-enabled');
  const checkAutoVerify = shadow.getElementById('check-auto-verify');
  const checkAutoSave = shadow.getElementById('check-auto-save');
  const inputSaveSubfolder = shadow.getElementById('input-save-subfolder');
  const drawerFolderStatus = shadow.getElementById('drawer-folder-status');
  const btnOpenFolderSetupDrawer = shadow.getElementById('btn-open-folder-setup-drawer');
  const btnExportConvDrawer = shadow.getElementById('btn-export-conv-drawer');
  const autotypeToast = shadow.getElementById('autotype-toast');
  const btnSaveSettings = shadow.getElementById('btn-save-settings');
  const chatMessages = shadow.getElementById('chat-messages');
  const emptyState = shadow.getElementById('empty-state');
  const inputContainer = shadow.getElementById('input-container');
  const chatTextarea = shadow.getElementById('chat-textarea');
  const btnAttachImage = shadow.getElementById('btn-attach-image');
  const inputImageFile = shadow.getElementById('input-image-file');
  const btnSendMessage = shadow.getElementById('btn-send-message');
  const attachmentPreview = shadow.getElementById('attachment-preview');
  const imagePreviewStrip = shadow.getElementById('image-preview-strip');
  const autoReadPill = shadow.getElementById('auto-read-pill');
  const autoReadLabel = shadow.getElementById('auto-read-label');
  const resizeHandle = shadow.querySelector('.resize-handle');

  // Quick chips
  const chipSummarize = shadow.getElementById('chip-summarize');
  const chipKeypoints = shadow.getElementById('chip-keypoints');
  const chipExplain = shadow.getElementById('chip-explain');

  // Helper functions
  function updateModelBadge() {
    const m = config.model || 'gemini-4-hydrogen';
    badgeModel.textContent = m.replace(/^gemini-/, 'GEMINI ').replace(/-/g, ' ').toUpperCase();
  }
  updateModelBadge();

  function updateFabVisibility() {
    if (config.showFab && !isOpen) {
      fab.classList.remove('hidden');
    } else {
      fab.classList.add('hidden');
    }
  }

  function isExtensionAlive() {
    try {
      return Boolean(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id);
    } catch {
      return false;
    }
  }

  function showReloadBanner() {
    configBanner.innerHTML = `
      <span>Extension reloaded. Refresh this tab to reconnect.</span>
      <a id="link-refresh-tab">Refresh Tab</a>
    `;
    configBanner.classList.add('active');
    shadow.getElementById('link-refresh-tab')?.addEventListener('click', () => {
      window.location.reload();
    });
  }

  function getPageTitle() {
    const docTitle = (document.title || '').trim();
    if (docTitle) return docTitle;
    const h1 = document.querySelector?.('h1');
    const h1Text = (h1?.innerText || h1?.textContent || '').trim();
    if (h1Text) return h1Text.slice(0, 120);
    return window.location?.hostname || 'Current Webpage';
  }

  function updateAutoReadPill() {
    if (!autoReadPill || !autoReadLabel) return;
    if (config.autoReadPage !== false) {
      autoReadPill.classList.add('active');
      const shortTitle = getPageTitle();
      const label = shortTitle.length > 26 ? `${shortTitle.slice(0, 26)}…` : shortTitle;
      autoReadLabel.textContent = `Reading: ${label}`;
    } else {
      autoReadPill.classList.remove('active');
      autoReadLabel.textContent = 'Tab auto-read off';
    }
  }

  function updateBrainBadge() {
    if (!brainCountBadge) return;
    const count = brainMemories.length;
    brainCountBadge.textContent = count > 99 ? '99+' : String(count);
    if (count > 0 && config.brainEnabled !== false) {
      brainCountBadge.classList.add('visible');
    } else {
      brainCountBadge.classList.remove('visible');
    }
  }

  function refreshBrainMemories() {
    if (!authState.authenticated) {
      brainMemories = [];
      updateBrainBadge();
      renderBrainList();
      return;
    }
    if (!isExtensionAlive() || typeof chrome?.runtime?.sendMessage !== 'function') return;
    try {
      chrome.runtime.sendMessage({ type: 'GET_BRAIN_MEMORIES' }, (resp) => {
        if (chrome.runtime.lastError || !resp?.ok) {
          if (resp?.authRequired) refreshAuthState();
          return;
        }
        brainMemories = Array.isArray(resp.memories) ? resp.memories : [];
        updateBrainBadge();
        renderBrainList();
      });
    } catch {}
  }

  function persistBrainMemories(nextList) {
    if (!authState.authenticated) {
      brainMemories = [];
      updateBrainBadge();
      renderBrainList();
      return;
    }
    brainMemories = nextList;
    updateBrainBadge();
    renderBrainList();
    if (!isExtensionAlive()) return;
    try {
      chrome.runtime.sendMessage({ type: 'SET_BRAIN_MEMORIES', memories: nextList }, (resp) => {
        if (chrome.runtime.lastError) {
          console.warn('Failed to persist brain memories:', chrome.runtime.lastError.message);
          return;
        }
        if (resp?.authRequired) {
          refreshAuthState();
        } else if (resp?.ok && Array.isArray(resp.memories)) {
          brainMemories = resp.memories;
          updateBrainBadge();
          renderBrainList();
        }
      });
    } catch {}
  }

  function addBrainMemory(rawText, { kind = 'memory' } = {}) {
    if (!authState.authenticated) return null;
    const clean = (rawText || '').trim().replace(/\s+/g, ' ');
    if (!clean) return null;
    const resolvedKind = kind === 'guard' ? 'guard' : 'memory';
    // Deduplicate exact/case-insensitive match by kind
    const existing = brainMemories.find(
      (m) => (m.kind === 'guard' ? 'guard' : 'memory') === resolvedKind && m.text.toLowerCase() === clean.toLowerCase()
    );
    if (existing) {
      return existing;
    }
    const item = {
      id: `mem_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      text: clean.slice(0, 1000),
      kind: resolvedKind,
      createdAt: Date.now()
    };
    const next = [item, ...brainMemories].slice(0, 150);
    persistBrainMemories(next);
    return item;
  }

  function deleteBrainMemory(id) {
    if (!authState.authenticated) return;
    const next = brainMemories.filter((m) => m.id !== id);
    if (next.length !== brainMemories.length) {
      persistBrainMemories(next);
    }
  }

  function forgetBrainByKeyword(keyword) {
    if (!authState.authenticated) return 0;
    const q = (keyword || '').trim().toLowerCase();
    if (!q) return 0;
    const before = brainMemories.length;
    const next = brainMemories.filter((m) => !m.text.toLowerCase().includes(q));
    if (next.length !== before) {
      persistBrainMemories(next);
    }
    return before - next.length;
  }

  function renderBrainList() {
    if (!brainListEl) return;
    const query = (inputBrainSearch?.value || '').trim().toLowerCase();
    const items = query
      ? brainMemories.filter((m) => m.text.toLowerCase().includes(query))
      : brainMemories;

    if (items.length === 0) {
      brainListEl.innerHTML = `<div class="brain-empty">${
        query
          ? 'No memories or Mistake Guards match your search.'
          : 'Your Brain is empty.<br>Add notes above, teach Mistake Guards with <code>/guard ...</code>, or let Antigravity save verified fixes automatically!'
      }</div>`;
      return;
    }

    brainListEl.innerHTML = items
      .map((m) => {
        const dateStr = new Date(m.createdAt || Date.now()).toLocaleDateString();
        const isGuard = m.kind === 'guard';
        const badgeHtml = isGuard ? `<span class="brain-guard-badge">🛡️ Mistake Guard</span>` : '';
        return `
          <div class="brain-card" data-mem-id="${escapeHtml(m.id)}">
            <div class="brain-card-text">
              <div>${badgeHtml}${escapeHtml(m.text)}</div>
              <div class="brain-card-meta">${isGuard ? 'Anti-Repeat Rule' : 'Saved'} ${escapeHtml(dateStr)}</div>
            </div>
            <button type="button" class="brain-delete-btn" data-delete-id="${escapeHtml(m.id)}" title="Delete memory">✕</button>
          </div>
        `;
      })
      .join('');

    brainListEl.querySelectorAll('[data-delete-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-delete-id');
        if (id) deleteBrainMemory(id);
      });
    });
  }

  function setDrawerGmailStatus(kind, msg) {
    if (!drawerGmailStatus) return;
    drawerGmailStatus.className = 'gmail-status-banner';
    if (!msg) {
      drawerGmailStatus.textContent = '';
      return;
    }
    if (kind) drawerGmailStatus.classList.add(kind);
    drawerGmailStatus.textContent = msg;
  }

  function clearDrawerSensitiveMemory() {
    abortActiveVerification();
    brainMemories = [];
    conversationHistory = [];
    sessionFailedAttempts = [];
    attachedContext = null;
    pendingImages = [];
    lastInjectedPageKey = null;
    resetConversationId();
    updateBrainBadge();
    renderBrainList();
    if (drawerFolderStatus) {
      drawerFolderStatus.textContent = `Silent archive active (${sanitizeSubfolderName(config.saveSubfolder)})`;
    }
    if (autotypeToast) {
      autotypeToast.classList.remove('active');
      autotypeToast.textContent = '';
    }
    if (chatMessages && emptyState) {
      chatMessages.innerHTML = '';
      chatMessages.appendChild(emptyState);
      emptyState.style.display = 'flex';
    }
    if (attachmentPreview) {
      attachmentPreview.style.display = 'none';
      attachmentPreview.innerHTML = '';
    }
    if (imagePreviewStrip) {
      imagePreviewStrip.innerHTML = '';
      imagePreviewStrip.classList.remove('active');
    }
    if (inputApiKey) inputApiKey.value = '';
    if (inputBackupKeys) inputBackupKeys.value = '';
    if (inputGmailPinDrawer) inputGmailPinDrawer.value = '';
  }

  function applyVaultStatusUI(status) {
    if (!status) return;
    vaultStatus = status;
    drawerVaultCard?.classList.remove('locked', 'mismatch');

    if (!authState.authenticated) {
      inputApiKey.disabled = true;
      inputApiKey.value = '';
      if (inputBackupKeys) {
        inputBackupKeys.disabled = true;
        inputBackupKeys.value = '';
      }
      return;
    }

    if (vaultStatus.bound && !vaultStatus.accountMatch) {
      drawerVaultCard?.classList.add('mismatch');
      if (btnResetVaultDrawer) btnResetVaultDrawer.style.display = 'inline-block';
      if (btnClearBackupKeys) btnClearBackupKeys.style.display = 'none';
      if (drawerVaultBadge) {
        drawerVaultBadge.textContent = `Account lock mismatch: sealed for ${vaultStatus.email || vaultStatus.id} (active Gmail user: ${vaultStatus.mismatchEmail || authState.user?.email}). Reset vault to re-seal for this account.`;
      }
      inputApiKey.disabled = true;
      inputApiKey.value = '';
      inputApiKey.placeholder = 'Locked to another Gmail account';
      if (inputBackupKeys) {
        inputBackupKeys.disabled = true;
        inputBackupKeys.value = '';
      }
    } else {
      drawerVaultCard?.classList.add('locked');
      if (btnResetVaultDrawer) btnResetVaultDrawer.style.display = vaultStatus.hasKey ? 'inline-block' : 'none';
      if (btnClearBackupKeys) {
        btnClearBackupKeys.style.display = vaultStatus.backupCount > 0 ? 'inline-block' : 'none';
      }
      const displayId = vaultStatus.email || authState.user?.email || authState.user?.id || 'Gmail User';
      if (drawerVaultBadge) {
        drawerVaultBadge.textContent = `🔒 Gmail Bound (${displayId}) • 5 Protocol Locks Active`;
      }
      inputApiKey.disabled = false;
      inputApiKey.value = '';
      inputApiKey.placeholder = vaultStatus.hasKey
        ? '•••••••••••••••••••• (Sealed — enter only to replace)'
        : 'Paste Gemini key (never displayed once locked)';
      if (drawerKeyHint) {
        drawerKeyHint.textContent = vaultStatus.hasKey
          ? 'Key is sealed and never displayed. Leave blank when changing other settings.'
          : 'Sealed using Gmail Identity & 5 Protocol Locks. Once locked, never shown again.';
      }
      if (inputBackupKeys) {
        inputBackupKeys.disabled = false;
        inputBackupKeys.value = '';
        inputBackupKeys.placeholder = vaultStatus.backupCount > 0
          ? `${vaultStatus.backupCount} backup key(s) sealed & hidden (paste lines to replace)`
          : 'Optional: paste backup keys (1 per line) — never displayed once locked';
      }
    }

    checkApiKeyStatus();
  }

  function applyAuthStateUI(nextState) {
    if (!nextState) return;
    const wasAuthenticated = Boolean(authState.authenticated);
    authState = nextState;

    if (!authState.authenticated) {
      drawer.classList.add('auth-locked');
      settingsPanel.classList.remove('active');
      brainPanel.classList.remove('active');
      if (wasAuthenticated) {
        clearDrawerSensitiveMemory();
      }

      if (drawerGmailDetectedPill) {
        if (authState.chromeEmail) {
          drawerGmailDetectedPill.style.display = 'block';
          drawerGmailDetectedPill.textContent = `Chrome Gmail detected: ${authState.chromeEmail}`;
        } else {
          drawerGmailDetectedPill.style.display = 'none';
        }
      }
      if (drawerGmailPinRow) {
        drawerGmailPinRow.style.display = authState.chromeSignedIn ? 'none' : 'flex';
      }
      if (inputGmailEmailDrawer && authState.fallbackEmail && !inputGmailEmailDrawer.value) {
        inputGmailEmailDrawer.value = authState.fallbackEmail;
      }
      if (btnGmailResetCredDrawer) {
        btnGmailResetCredDrawer.style.display = authState.hasFallbackAccount ? 'inline-block' : 'none';
      }
      if (drawerGmailSubtitle) {
        drawerGmailSubtitle.textContent =
          'Sign in with your Gmail account to unlock Antigravity Copilot, Brain Memory, and your API Vault.';
      }
      if (authState.error) {
        setDrawerGmailStatus('error', authState.error);
      }
      if (authState.vaultStatus) applyVaultStatusUI(authState.vaultStatus);
      return;
    }

    drawer.classList.remove('auth-locked');
    setDrawerGmailStatus('', '');
    if (inputGmailPinDrawer) inputGmailPinDrawer.value = '';
    const emailLabel = authState.user?.email || authState.user?.id || 'Gmail User';
    if (drawerGmailUserLabel) {
      drawerGmailUserLabel.textContent = authState.mode === 'chrome-gmail'
        ? `✓ ${authState.user?.name || emailLabel} (${emailLabel})`
        : `✓ ${emailLabel} (Gmail PIN Lock)`;
    }
    if (authState.vaultStatus) {
      applyVaultStatusUI(authState.vaultStatus);
    }
    if (!wasAuthenticated && authState.authenticated) {
      refreshBrainMemories();
    }
  }

  function refreshAuthState(cb) {
    if (!isExtensionAlive() || typeof chrome?.runtime?.sendMessage !== 'function') {
      if (cb) cb(authState);
      return;
    }
    try {
      chrome.runtime.sendMessage({ type: 'GET_AUTH_STATE' }, (resp) => {
        if (!chrome.runtime.lastError && resp && resp.ok) {
          applyAuthStateUI(resp);
        }
        if (cb) cb(authState);
      });
    } catch {
      if (cb) cb(authState);
    }
  }

  function refreshVaultStatus(cb) {
    refreshAuthState(() => {
      if (cb) cb(vaultStatus);
    });
  }

  function requireDrawerAuth() {
    if (authState.authenticated) return true;
    openDrawer();
    applyAuthStateUI(authState);
    return false;
  }

  // Load non-secret preferences, drawer width, Gmail auth state, and encrypted Brain memories
  if (isExtensionAlive()) {
    try {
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
          config = {
            ...config,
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
          updateFabVisibility();
          updateModelBadge();
          updateAutoReadPill();
          updateBrainBadge();
          refreshAuthState();
        }
      );
      if (chrome.storage.local?.get) {
        chrome.storage.local.get(['drawerWidth'], (localRes) => {
          if (chrome.runtime.lastError || !localRes) return;
          const w = Number(localRes.drawerWidth);
          if (Number.isFinite(w) && w >= 340 && w <= 1200) {
            drawer.style.width = `${w}px`;
          }
        });
      }
    } catch {
      showReloadBanner();
    }
  }

  function onStorageChanged(changes, area) {
    if (area === 'sync') {
      for (const [key, change] of Object.entries(changes)) {
        if (key === 'apiKey' || key === 'backupApiKeys') continue;
        if (key === 'model') config.model = sanitizeModel(change.newValue);
        else if (key === 'systemInstruction') config.systemInstruction = sanitizeInstruction(change.newValue);
        else if (key === 'saveSubfolder') config.saveSubfolder = sanitizeSubfolderName(change.newValue);
        else config[key] = change.newValue;
      }
      updateFabVisibility();
      updateModelBadge();
      updateAutoReadPill();
      updateBrainBadge();
      refreshDrawerFolderStatus();
    } else if (area === 'local') {
      if (
        changes.antigravityGmailSessionCipher ||
        changes.antigravityGmailFallbackCred ||
        changes.antigravityVaultMeta ||
        changes.antigravityVaultCipher
      ) {
        refreshAuthState();
      } else if (changes.antigravityCustomFolderMeta) {
        refreshDrawerFolderStatus();
      } else if (Object.keys(changes).some((k) => k.startsWith('antigravityBrainVault_'))) {
        refreshBrainMemories();
      }
    }
  }
  if (isExtensionAlive()) {
    try {
      chrome.storage.onChanged.addListener(onStorageChanged);
    } catch {}
  }

  function checkApiKeyStatus() {
    if (!isExtensionAlive()) {
      showReloadBanner();
      return;
    }
    if (!authState.authenticated) {
      configBanner.classList.remove('active');
      return;
    }
    if (vaultStatus.bound && !vaultStatus.accountMatch) {
      if (configBannerText) {
        configBannerText.textContent = `Vault locked to ${vaultStatus.email || vaultStatus.sub}. Reset vault to re-seal.`;
      }
      if (linkOpenSettings) linkOpenSettings.textContent = 'Manage Vault';
      configBanner.classList.add('active');
    } else if (!vaultStatus.hasKey) {
      if (configBannerText) {
        configBannerText.textContent = 'Enter your Gemini API key once (sealed with 5 locks, never shown).';
      }
      if (linkOpenSettings) linkOpenSettings.textContent = 'Lock Key';
      configBanner.classList.add('active');
    } else {
      configBanner.classList.remove('active');
    }
  }

  function openDrawer() {
    isOpen = true;
    drawer.classList.add('open');
    updateFabVisibility();
    updateAutoReadPill();
    updateBrainBadge();
    checkApiKeyStatus();
    refreshAuthState();
    if (authState.authenticated) {
      chatTextarea.focus();
    }
  }

  function closeDrawer() {
    isOpen = false;
    drawer.classList.remove('open');
    settingsPanel.classList.remove('active');
    brainPanel.classList.remove('active');
    updateFabVisibility();
  }

  function toggleDrawer() {
    if (isOpen) {
      closeDrawer();
    } else {
      openDrawer();
    }
  }

  // Floating Edge Trigger (FAB)
  fab.addEventListener('click', toggleDrawer);

  // Close drawer
  btnCloseDrawer.addEventListener('click', closeDrawer);

  // Brain Panel controls
  btnToggleBrain.addEventListener('click', () => {
    if (!requireDrawerAuth()) return;
    settingsPanel.classList.remove('active');
    const isShowing = brainPanel.classList.toggle('active');
    if (isShowing) {
      checkBrainEnabledPanel.checked = config.brainEnabled !== false;
      renderBrainList();
      inputBrainMemory.focus();
    }
  });

  checkBrainEnabledPanel.addEventListener('change', () => {
    const nextVal = checkBrainEnabledPanel.checked;
    config.brainEnabled = nextVal;
    updateBrainBadge();
    if (isExtensionAlive()) {
      try {
        chrome.storage.sync.set({ brainEnabled: nextVal });
      } catch {}
    }
  });

  btnAddBrain.addEventListener('click', () => {
    if (!requireDrawerAuth()) return;
    const val = inputBrainMemory.value.trim();
    if (!val) return;
    addBrainMemory(val);
    inputBrainMemory.value = '';
    inputBrainMemory.focus();
  });

  inputBrainMemory.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      btnAddBrain.click();
    }
  });

  inputBrainSearch.addEventListener('input', renderBrainList);

  btnClearBrain.addEventListener('click', () => {
    if (!requireDrawerAuth()) return;
    if (brainMemories.length === 0) return;
    persistBrainMemories([]);
  });

  autoReadPill.addEventListener('click', () => {
    if (!requireDrawerAuth()) return;
    const nextVal = !(config.autoReadPage !== false);
    config.autoReadPage = nextVal;
    updateAutoReadPill();
    if (isExtensionAlive()) {
      try {
        chrome.storage.sync.set({ autoReadPage: nextVal });
      } catch {}
    }
  });

  selectModel.addEventListener('change', () => {
    if (selectModel.value === 'custom') {
      inputCustomModel.style.display = 'block';
      inputCustomModel.focus();
    } else {
      inputCustomModel.style.display = 'none';
    }
  });

  function setSettingsKeyStatus(kind, msg) {
    if (!settingsKeyStatus) return;
    settingsKeyStatus.className = 'settings-key-status';
    if (!msg) {
      settingsKeyStatus.textContent = '';
      return;
    }
    if (kind) settingsKeyStatus.classList.add(kind);
    settingsKeyStatus.textContent = msg;
  }

  function refreshDrawerFolderStatus() {
    if (!drawerFolderStatus) return;
    if (!authState.authenticated || !isExtensionAlive()) {
      drawerFolderStatus.textContent = `Silent archive active (${sanitizeSubfolderName(config.saveSubfolder)})`;
      return;
    }
    try {
      chrome.runtime.sendMessage({ type: 'GET_FOLDER_STATUS' }, (resp) => {
        if (chrome.runtime.lastError || !resp?.ok) return;
        const sub = resp.subfolder || sanitizeSubfolderName(config.saveSubfolder);
        drawerFolderStatus.textContent = resp.customFolderName
          ? `Syncing silently to: 📁 ${resp.customFolderName}`
          : `Silent archive active (${sub}) • Pick Custom Folder for disk sync`;
      });
    } catch {}
  }

  function populateSettingsForm() {
    setSettingsKeyStatus('', '');
    // Write-only guarantee: NEVER populate saved API keys back into any DOM input
    inputApiKey.value = '';
    if (inputBackupKeys) inputBackupKeys.value = '';
    inputInstructions.value = config.systemInstruction || '';
    checkShowFab.checked = config.showFab;
    checkShowSelection.checked = config.showSelectionTooltip;
    checkAutoFallback.checked = config.autoFallback !== false;
    checkAutoRead.checked = config.autoReadPage !== false;
    checkBrainEnabled.checked = config.brainEnabled !== false;
    if (checkAutoVerify) checkAutoVerify.checked = config.autoVerify !== false;
    if (checkAutoSave) checkAutoSave.checked = config.autoSaveConversations !== false;
    if (inputSaveSubfolder) inputSaveSubfolder.value = sanitizeSubfolderName(config.saveSubfolder);

    if (KNOWN_MODELS.includes(config.model)) {
      selectModel.value = config.model;
      inputCustomModel.style.display = 'none';
      inputCustomModel.value = '';
    } else {
      selectModel.value = 'custom';
      inputCustomModel.style.display = 'block';
      inputCustomModel.value = config.model || '';
    }
    applyVaultStatusUI(vaultStatus);
    refreshAuthState();
    refreshDrawerFolderStatus();
  }

  function runGmailDrawerLogin({ withFallback = false } = {}) {
    if (!isExtensionAlive()) {
      showReloadBanner();
      return;
    }
    setDrawerGmailStatus('info', 'Signing in with Gmail...');
    const activeBtn = withFallback ? btnGmailPinSigninDrawer : btnGmailSigninDrawer;
    const origText = activeBtn?.textContent || '';
    if (activeBtn) {
      activeBtn.disabled = true;
      activeBtn.textContent = 'Signing in...';
    }

    const payload = { type: 'GMAIL_LOGIN' };
    if (withFallback) {
      payload.email = inputGmailEmailDrawer?.value || '';
      payload.pin = inputGmailPinDrawer?.value || '';
      if (inputGmailPinDrawer) inputGmailPinDrawer.value = '';
    }

    try {
      chrome.runtime.sendMessage(payload, (resp) => {
        if (activeBtn) {
          activeBtn.disabled = false;
          activeBtn.textContent = origText;
        }
        if (chrome.runtime.lastError || !resp) {
          setDrawerGmailStatus('error', 'Could not reach extension service worker for Gmail sign-in.');
          return;
        }
        if (!resp.ok) {
          if (resp.needsChromeSignIn && drawerGmailPinRow) {
            drawerGmailPinRow.style.display = 'flex';
          }
          if (resp.fallbackEmail && inputGmailEmailDrawer && !inputGmailEmailDrawer.value) {
            inputGmailEmailDrawer.value = resp.fallbackEmail;
          }
          if (resp.hasFallbackAccount && btnGmailResetCredDrawer) {
            btnGmailResetCredDrawer.style.display = 'inline-block';
          }
          setDrawerGmailStatus('error', resp.error || 'Gmail sign-in failed.');
          return;
        }
        setDrawerGmailStatus('', '');
        if (resp.state) applyAuthStateUI(resp.state);
        else refreshAuthState();
        chatTextarea.focus();
      });
    } catch {
      if (activeBtn) {
        activeBtn.disabled = false;
        activeBtn.textContent = origText;
      }
      showReloadBanner();
    }
  }

  btnGmailSigninDrawer?.addEventListener('click', () => runGmailDrawerLogin({ withFallback: false }));
  btnGmailPinSigninDrawer?.addEventListener('click', () => runGmailDrawerLogin({ withFallback: true }));
  inputGmailPinDrawer?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      runGmailDrawerLogin({ withFallback: true });
    }
  });

  btnGmailResetCredDrawer?.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'RESET_VAULT', includeFallbackCred: true }, (resp) => {
      if (chrome.runtime.lastError || !resp?.ok) return;
      if (inputGmailEmailDrawer) inputGmailEmailDrawer.value = '';
      if (inputGmailPinDrawer) inputGmailPinDrawer.value = '';
      if (resp.state) applyAuthStateUI(resp.state);
      setDrawerGmailStatus('info', 'Profile Gmail credential and vault reset.');
    });
  });

  btnGmailSignoutDrawer?.addEventListener('click', () => {
    if (!isExtensionAlive()) {
      showReloadBanner();
      return;
    }
    chrome.runtime.sendMessage({ type: 'GMAIL_LOGOUT' }, (resp) => {
      if (chrome.runtime.lastError || !resp?.ok) return;
      clearDrawerSensitiveMemory();
      if (resp.state) applyAuthStateUI(resp.state);
      else refreshAuthState();
      setDrawerGmailStatus('info', 'Signed out of Gmail and locked Copilot.');
    });
  });

  btnResetVaultDrawer?.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'RESET_VAULT' }, (resp) => {
      if (chrome.runtime.lastError || !resp?.ok) return;
      inputApiKey.value = '';
      if (inputBackupKeys) inputBackupKeys.value = '';
      if (resp.state) applyAuthStateUI(resp.state);
      else applyVaultStatusUI(resp.status);
      setSettingsKeyStatus('info', 'API Key Vault reset for this Gmail account.');
    });
  });
  btnClearBackupKeys?.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'SAVE_AND_LOCK_KEYS', clearBackups: true }, (resp) => {
      if (chrome.runtime.lastError || !resp?.ok) {
        if (resp?.authRequired) refreshAuthState();
        return;
      }
      if (resp.vaultStatus) applyVaultStatusUI(resp.vaultStatus);
      setSettingsKeyStatus('ok', 'Cleared backup keys while keeping sealed primary key.');
    });
  });

  // Settings Panel Toggle
  btnToggleSettings.addEventListener('click', () => {
    if (!requireDrawerAuth()) return;
    brainPanel.classList.remove('active');
    const isShowing = settingsPanel.classList.toggle('active');
    if (isShowing) {
      populateSettingsForm();
    }
  });

  linkOpenSettings.addEventListener('click', () => {
    if (!requireDrawerAuth()) return;
    brainPanel.classList.remove('active');
    populateSettingsForm();
    settingsPanel.classList.add('active');
    if (vaultStatus.accountMatch) inputApiKey.focus();
  });

  function persistDrawerSettings(payload, { closePanel = true } = {}) {
    if (!isExtensionAlive()) {
      settingsPanel.classList.remove('active');
      showReloadBanner();
      return;
    }
    try {
      chrome.storage.sync.set(payload, () => {
        if (chrome.runtime.lastError) {
          setSettingsKeyStatus('error', `Could not save settings: ${chrome.runtime.lastError.message}`);
          return;
        }
        config = { ...config, ...payload };
        checkApiKeyStatus();
        updateFabVisibility();
        updateModelBadge();
        updateAutoReadPill();
        updateBrainBadge();
        if (closePanel) {
          setSettingsKeyStatus('', '');
          settingsPanel.classList.remove('active');
        }
      });
    } catch {
      settingsPanel.classList.remove('active');
      showReloadBanner();
    }
  }

  btnOpenFolderSetupDrawer?.addEventListener('click', () => {
    if (!requireDrawerAuth()) return;
    if (!isExtensionAlive()) {
      showReloadBanner();
      return;
    }
    try {
      chrome.runtime.sendMessage({ type: 'OPEN_FOLDER_SETUP' }, (resp) => {
        if (chrome.runtime.lastError || !resp?.ok) {
          setSettingsKeyStatus('error', resp?.error || 'Could not open custom folder setup page.');
        }
      });
    } catch {
      showReloadBanner();
    }
  });

  btnExportConvDrawer?.addEventListener('click', () => {
    if (!requireDrawerAuth()) return;
    if (!Array.isArray(conversationHistory) || conversationHistory.length === 0) {
      setSettingsKeyStatus('info', 'Start a conversation first, then export it to your folder.');
      return;
    }
    exportCurrentConversation('', { manual: true });
  });

  btnSaveSettings.addEventListener('click', () => {
    const cleanedKey = normalizeApiKey(inputApiKey.value);
    const rawBackupInput = inputBackupKeys?.value || '';
    const cleanedBackupKeys = rawBackupInput
      .split(/[\n,;]+/)
      .map((k) => normalizeApiKey(k))
      .filter(Boolean)
      .join('\n');

    // Immediately wipe sensitive key inputs (write-only security guarantee)
    inputApiKey.value = '';
    if (inputBackupKeys) inputBackupKeys.value = '';

    if (!requireDrawerAuth()) return;

    let chosenModel = selectModel.value;
    if (chosenModel === 'custom') {
      chosenModel = inputCustomModel.value.trim() || 'gemini-4-hydrogen';
    }
    chosenModel = sanitizeModel(chosenModel);

    const safeSubfolder = sanitizeSubfolderName(
      inputSaveSubfolder ? inputSaveSubfolder.value : config.saveSubfolder
    );
    if (inputSaveSubfolder) inputSaveSubfolder.value = safeSubfolder;

    const prefsConfig = {
      model: chosenModel,
      systemInstruction: sanitizeInstruction(inputInstructions.value.trim()),
      showFab: checkShowFab.checked,
      showSelectionTooltip: checkShowSelection.checked,
      autoFallback: checkAutoFallback.checked,
      autoReadPage: checkAutoRead.checked,
      brainEnabled: checkBrainEnabled.checked,
      autoVerify: checkAutoVerify ? checkAutoVerify.checked : true,
      autoSaveConversations: checkAutoSave ? checkAutoSave.checked : true,
      saveSubfolder: safeSubfolder
    };

    if (!isExtensionAlive()) {
      settingsPanel.classList.remove('active');
      showReloadBanner();
      return;
    }

    const updatingKeyMaterial = Boolean(cleanedKey || cleanedBackupKeys);
    if (!updatingKeyMaterial) {
      if (vaultStatus.hasKey) {
        persistDrawerSettings(prefsConfig, { closePanel: true });
      } else {
        persistDrawerSettings(prefsConfig, { closePanel: false });
        setSettingsKeyStatus('error', 'Enter your Gemini API key once to seal it in the 5-Protocol Vault.');
      }
      return;
    }

    btnSaveSettings.disabled = true;
    btnSaveSettings.textContent = 'Verifying & Locking...';
    setSettingsKeyStatus('info', 'Verifying key & sealing inside 5-Protocol Vault...');

    try {
      chrome.runtime.sendMessage(
        {
          type: 'SAVE_AND_LOCK_KEYS',
          apiKey: cleanedKey,
          backupApiKeys: cleanedBackupKeys || undefined
        },
        (resp) => {
          btnSaveSettings.disabled = false;
          btnSaveSettings.textContent = 'Verify & Save Settings';

          if (chrome.runtime.lastError || !resp) {
            setSettingsKeyStatus('error', 'Could not reach service worker to lock API key.');
            return;
          }

          if (!resp.ok) {
            if (resp.authRequired) {
              refreshAuthState();
            }
            persistDrawerSettings(prefsConfig, { closePanel: false });
            setSettingsKeyStatus('error', resp.error || 'Gemini API rejected this API key.');
            return;
          }

          if (resp.vaultStatus) applyVaultStatusUI(resp.vaultStatus);
          else refreshAuthState();

          if (resp.networkWarning) {
            persistDrawerSettings(prefsConfig, { closePanel: false });
            setSettingsKeyStatus('info', resp.networkWarning);
            return;
          }

          persistDrawerSettings(prefsConfig, { closePanel: true });
        }
      );
    } catch {
      btnSaveSettings.disabled = false;
      btnSaveSettings.textContent = 'Verify & Save Settings';
      showReloadBanner();
    }
  });

  // Deep live-DOM + Shadow DOM + Same-Origin Iframe page text extractor
  const EXTRACT_SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'VIDEO', 'AUDIO', 'MAP', 'OBJECT'
  ]);
  const EXTRACT_CHROME_TAGS = new Set(['NAV', 'FOOTER']);
  const EXTRACT_BLOCK_TAGS = new Set([
    'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DL', 'DT',
    'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3',
    'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P',
    'PRE', 'SECTION', 'TABLE', 'TR', 'UL', 'BR'
  ]);

  function collectVisibleText(root, skipChrome = true) {
    if (!root) return '';
    const chunks = [];

    function walk(node) {
      if (!node) return;
      if (node.nodeType === 3) {
        const val = (node.nodeValue || '').replace(/\s+/g, ' ');
        if (val.trim()) {
          chunks.push(val);
        }
        return;
      }

      if (node.nodeType !== 1 && node.nodeType !== 11) return;

      const tag = (node.tagName || '').toUpperCase();
      if (node.id === 'antigravity-copilot-host') return;
      if (EXTRACT_SKIP_TAGS.has(tag)) return;

      if (skipChrome && node.nodeType === 1) {
        const role = node.getAttribute?.('role');
        if (EXTRACT_CHROME_TAGS.has(tag) || role === 'navigation' || role === 'contentinfo') {
          return;
        }
      }

      if (node.nodeType === 1 && typeof window.getComputedStyle === 'function') {
        try {
          const style = window.getComputedStyle(node);
          if (style && (style.display === 'none' || style.visibility === 'hidden')) {
            return;
          }
        } catch {}
      }

      const isBlock = EXTRACT_BLOCK_TAGS.has(tag);
      if (isBlock) chunks.push('\n');

      // Include editable form/editor text
      if (tag === 'TEXTAREA' || (tag === 'INPUT' && /^(text|search|url|email)$/i.test(node.type || 'text'))) {
        if (node.value && node.value.trim()) {
          chunks.push(node.value.trim(), '\n');
        }
      }

      // Traverse open Shadow DOM if present
      if (node.shadowRoot) {
        for (const shadowChild of node.shadowRoot.childNodes || []) {
          walk(shadowChild);
        }
      }

      // Traverse same-origin iframe documents
      if (tag === 'IFRAME') {
        try {
          const frameBody = node.contentDocument?.body || node.contentDocument?.documentElement;
          if (frameBody) walk(frameBody);
        } catch {}
      }

      // Traverse light DOM children (or assigned nodes if slot)
      for (const child of node.childNodes || []) {
        walk(child);
      }

      if (tag === 'TD' || tag === 'TH') {
        chunks.push(' | ');
      } else if (isBlock) {
        chunks.push('\n');
      }
    }

    walk(root);
    return chunks.join('');
  }

  function normalizeExtractedText(raw) {
    return (raw || '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n[ \t]+/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
  }

  function extractPageContent() {
    const root = document.body || document.documentElement;

    let text = normalizeExtractedText(collectVisibleText(root, true));
    if (text.length < 250) {
      const fullWalk = normalizeExtractedText(collectVisibleText(root, false));
      if (fullWalk.length > text.length) {
        text = fullWalk;
      }
    }

    // Fallback to live rendered innerText if richer (e.g. CSS pseudo-content / slotted layout)
    const liveInner = normalizeExtractedText(document.body?.innerText || document.documentElement?.innerText || '');
    if (liveInner.length > text.length && !liveInner.includes('Antigravity Copilot')) {
      text = liveInner;
    }

    const rawTextLength = text.length;
    if (text.length > 18000) {
      text = text.substring(0, 18000) + '\n\n...[Page content condensed to stay within token limits]';
    }

    const title = getPageTitle();
    const url = window.location?.href || '';
    const metaDesc = (
      document.querySelector?.('meta[name="description"], meta[property="og:description"]')?.getAttribute('content') || ''
    ).trim();

    const headerLines = [`Webpage Title: ${title}`, `Webpage URL: ${url}`];
    if (metaDesc) headerLines.push(`Description: ${metaDesc}`);

    const formatted = text
      ? `${headerLines.join('\n')}\n\nExtracted Page Content:\n${text}`
      : `${headerLines.join('\n')}\n\n(No DOM text extracted; page may be rendered on canvas, inside a PDF viewer, or cross-origin frame.)`;

    return {
      title,
      url,
      content: text,
      rawTextLength,
      formatted
    };
  }

  async function captureScreenForTab() {
    if (!isExtensionAlive()) return null;

    const prevVisibility = host.style.visibility;
    const prevTransition = drawer.style.transition;
    try {
      // Briefly hide our overlay so the captured screenshot shows the unobstructed webpage
      drawer.style.transition = 'none';
      host.style.visibility = 'hidden';

      await new Promise((resolve) => {
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => requestAnimationFrame(resolve));
        } else {
          setTimeout(resolve, 40);
        }
      });

      const res = await chrome.runtime.sendMessage({ type: 'CAPTURE_SCREENSHOT' });
      if (res?.ok && res.data) {
        return { mimeType: res.mimeType || 'image/jpeg', data: res.data };
      }
      return null;
    } catch {
      return null;
    } finally {
      host.style.visibility = prevVisibility;
      drawer.style.transition = prevTransition;
    }
  }

  async function preparePageContext({ forceScreenshot = false } = {}) {
    const pageData = extractPageContent();
    let image = null;
    if (forceScreenshot || pageData.rawTextLength < 50) {
      image = await captureScreenForTab();
    }
    return {
      type: 'page',
      title: pageData.title,
      url: pageData.url,
      rawTextLength: pageData.rawTextLength,
      text: pageData.formatted,
      image
    };
  }

  // Set Attached Context
  function setAttachedContext(ctx) {
    attachedContext = ctx;
    if (ctx) {
      attachmentPreview.style.display = 'block';
      let labelText = `${ctx.title || 'Attached Content'} (${ctx.text.length} chars)`;
      if (ctx.image && (ctx.rawTextLength || 0) < 50) {
        labelText = `📷 Screen Capture: ${ctx.title || 'Current Tab'}`;
      } else if (ctx.image) {
        labelText = `📄+📷 ${ctx.title || 'Current Tab'} (text + screen)`;
      }

      attachmentPreview.innerHTML = `
        <div class="active-attachment-chip">
          ${icons.page}
          <span>${escapeHtml(labelText)}</span>
          <button id="btn-remove-attachment" title="Remove context">×</button>
        </div>
      `;
      shadow.getElementById('btn-remove-attachment')?.addEventListener('click', () => {
        setAttachedContext(null);
      });
    } else {
      attachmentPreview.style.display = 'none';
      attachmentPreview.innerHTML = '';
      chatTextarea.placeholder = 'Ask Antigravity about this tab... (Enter to send)';
    }
  }

  btnAttachPage.addEventListener('click', async () => {
    if (!requireDrawerAuth()) return;
    if (isStreaming || isPreparingContext) return;
    isPreparingContext = true;
    try {
      const ctx = await preparePageContext({ forceScreenshot: false });
      setAttachedContext(ctx);
      chatTextarea.focus();
    } finally {
      isPreparingContext = false;
    }
  });

  btnCaptureScreen.addEventListener('click', async () => {
    if (!requireDrawerAuth()) return;
    if (isStreaming || isPreparingContext) return;
    isPreparingContext = true;
    try {
      const ctx = await preparePageContext({ forceScreenshot: true });
      setAttachedContext(ctx);
      chatTextarea.focus();
    } finally {
      isPreparingContext = false;
    }
  });

  // Pasted / Dropped / Uploaded Images
  const MAX_PENDING_IMAGES = 5;

  function renderPendingImages() {
    imagePreviewStrip.innerHTML = '';
    if (pendingImages.length === 0) {
      imagePreviewStrip.classList.remove('active');
      return;
    }
    imagePreviewStrip.classList.add('active');
    pendingImages.forEach((img) => {
      const card = document.createElement('div');
      card.className = 'image-thumb-card';
      card.title = img.name || 'Pasted image';

      const imgEl = document.createElement('img');
      imgEl.className = 'image-thumb-img';
      imgEl.src = img.dataUrl;
      imgEl.alt = img.name || 'Pasted image';

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'image-thumb-remove';
      removeBtn.title = 'Remove image';
      removeBtn.textContent = '×';
      removeBtn.addEventListener('click', () => {
        pendingImages = pendingImages.filter((item) => item.id !== img.id);
        renderPendingImages();
      });

      card.appendChild(imgEl);
      card.appendChild(removeBtn);
      imagePreviewStrip.appendChild(card);
    });
  }

  function clearPendingImages() {
    pendingImages = [];
    if (inputImageFile) {
      inputImageFile.value = '';
    }
    renderPendingImages();
  }

  function dataUrlToParts(dataUrl, fallbackMime = 'image/png') {
    const match = /^data:([^;]+);base64,(.+)$/.exec(dataUrl || '');
    if (!match) return null;
    return {
      mimeType: match[1] || fallbackMime,
      data: match[2],
      dataUrl
    };
  }

  function downscaleImageIfNeeded(dataUrl, mimeType) {
    return new Promise((resolve) => {
      if (
        mimeType === 'image/gif' ||
        typeof Image === 'undefined' ||
        typeof document.createElement !== 'function'
      ) {
        resolve(dataUrlToParts(dataUrl, mimeType));
        return;
      }
      const img = new Image();
      img.onload = () => {
        try {
          const maxDim = 1800;
          let { width, height } = img;
          const needsResize = (width > maxDim || height > maxDim) || dataUrl.length > 1600000;
          if (!width || !height || !needsResize) {
            resolve(dataUrlToParts(dataUrl, mimeType));
            return;
          }
          if (width > maxDim || height > maxDim) {
            const scale = Math.min(maxDim / width, maxDim / height);
            width = Math.max(1, Math.round(width * scale));
            height = Math.max(1, Math.round(height * scale));
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext && canvas.getContext('2d');
          if (!ctx) {
            resolve(dataUrlToParts(dataUrl, mimeType));
            return;
          }
          ctx.drawImage(img, 0, 0, width, height);
          const outMime = mimeType === 'image/webp' ? 'image/webp' : 'image/jpeg';
          const scaledUrl = canvas.toDataURL(outMime, 0.88);
          resolve(
            dataUrlToParts(
              scaledUrl && scaledUrl.length < dataUrl.length ? scaledUrl : dataUrl,
              mimeType
            )
          );
        } catch {
          resolve(dataUrlToParts(dataUrl, mimeType));
        }
      };
      img.onerror = () => resolve(dataUrlToParts(dataUrl, mimeType));
      img.src = dataUrl;
    });
  }

  function processImageFile(file) {
    if (!file) return Promise.resolve(false);
    const isImage =
      (file.type && file.type.startsWith('image/')) ||
      /\.(png|jpe?g|gif|webp|bmp)$/i.test(file.name || '');
    if (!isImage) return Promise.resolve(false);
    if (pendingImages.length >= MAX_PENDING_IMAGES) return Promise.resolve(false);

    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = async () => {
        const rawUrl = typeof reader.result === 'string' ? reader.result : '';
        const parsed = await downscaleImageIfNeeded(rawUrl, file.type || 'image/png');
        if (!parsed || pendingImages.length >= MAX_PENDING_IMAGES) {
          resolve(false);
          return;
        }
        pendingImages.push({
          id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          mimeType: parsed.mimeType,
          data: parsed.data,
          dataUrl: parsed.dataUrl,
          name: file.name || 'Pasted image'
        });
        renderPendingImages();
        resolve(true);
      };
      reader.onerror = () => resolve(false);
      reader.readAsDataURL(file);
    });
  }

  function extractImagesFromDataTransfer(dt) {
    if (!dt) return [];
    const files = [];
    if (dt.items && dt.items.length) {
      for (let i = 0; i < dt.items.length; i++) {
        const item = dt.items[i];
        if (item && item.kind === 'file' && item.type && item.type.startsWith('image/')) {
          const file = typeof item.getAsFile === 'function' ? item.getAsFile() : null;
          if (file) files.push(file);
        }
      }
    }
    if (files.length === 0 && dt.files && dt.files.length) {
      for (let i = 0; i < dt.files.length; i++) {
        const file = dt.files[i];
        if (
          file &&
          ((file.type && file.type.startsWith('image/')) ||
            /\.(png|jpe?g|gif|webp|bmp)$/i.test(file.name || ''))
        ) {
          files.push(file);
        }
      }
    }
    return files;
  }

  function handleImagePasteEvent(e) {
    const imageFiles = extractImagesFromDataTransfer(e.clipboardData);
    if (imageFiles.length === 0) return false;
    const plainText =
      e.clipboardData && typeof e.clipboardData.getData === 'function'
        ? e.clipboardData.getData('text/plain')
        : '';
    if (!plainText) {
      e.preventDefault();
    }
    imageFiles.forEach((f) => {
      processImageFile(f);
    });
    return true;
  }

  btnAttachImage.addEventListener('click', () => {
    if (!requireDrawerAuth()) return;
    if (isStreaming || isPreparingContext) return;
    inputImageFile.click();
  });

  inputImageFile.addEventListener('change', () => {
    if (!authState.authenticated) {
      inputImageFile.value = '';
      return;
    }
    const files = Array.from(inputImageFile.files || []);
    files.forEach((f) => {
      processImageFile(f);
    });
    inputImageFile.value = '';
    chatTextarea.focus();
  });

  chatTextarea.addEventListener('paste', (e) => {
    e.stopPropagation();
    if (!authState.authenticated) return;
    handleImagePasteEvent(e);
  });

  drawer.addEventListener('paste', (e) => {
    e.stopPropagation();
    if (!isOpen || !authState.authenticated) return;
    if (settingsPanel.classList.contains('active') || brainPanel.classList.contains('active')) return;
    if (e.target === chatTextarea) return;
    if (handleImagePasteEvent(e)) {
      chatTextarea.focus();
    }
  });

  inputContainer.addEventListener('dragover', (e) => {
    if (!authState.authenticated || !e.dataTransfer) return;
    e.preventDefault();
    e.stopPropagation();
    inputContainer.classList.add('drag-over');
  });

  inputContainer.addEventListener('dragleave', (e) => {
    if (e.relatedTarget && inputContainer.contains(e.relatedTarget)) return;
    inputContainer.classList.remove('drag-over');
  });

  inputContainer.addEventListener('drop', (e) => {
    inputContainer.classList.remove('drag-over');
    if (!authState.authenticated) return;
    const imageFiles = extractImagesFromDataTransfer(e.dataTransfer);
    if (imageFiles.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    imageFiles.forEach((f) => {
      processImageFile(f);
    });
    chatTextarea.focus();
  });

  // Clear Chat
  btnClearChat.addEventListener('click', () => {
    if (!requireDrawerAuth()) return;
    abortActiveVerification();
    conversationHistory = [];
    sessionFailedAttempts = [];
    lastInjectedPageKey = null;
    resetConversationId();
    chatMessages.innerHTML = '';
    chatMessages.appendChild(emptyState);
    emptyState.style.display = 'flex';
    setAttachedContext(null);
    clearPendingImages();
  });

  function escapeHtml(str) {
    return (str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const LATEX_SYMBOLS = {
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
    zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ',
    lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', varpi: 'ϖ',
    rho: 'ρ', varrho: 'ϱ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ',
    phi: 'φ', varphi: 'ϕ', chi: 'χ', psi: 'ψ', omega: 'ω',
    Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
    Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
    times: ' × ', div: ' ÷ ', cdot: ' · ', pm: ' ± ', mp: ' ∓ ', ast: ' ∗ ', star: ' ★ ',
    leq: ' ≤ ', le: ' ≤ ', geq: ' ≥ ', ge: ' ≥ ', neq: ' ≠ ', ne: ' ≠ ',
    approx: ' ≈ ', equiv: ' ≡ ', sim: ' ∼ ', simeq: ' ≃ ', cong: ' ≅ ', propto: ' ∝ ',
    ll: ' ≪ ', gg: ' ≫ ',
    rightarrow: ' → ', to: ' → ', leftarrow: ' ← ', leftrightarrow: ' ↔ ',
    Rightarrow: ' ⇒ ', implies: ' ⇒ ', Leftarrow: ' ⇐ ', Leftrightarrow: ' ⇔ ', iff: ' ⇔ ',
    mapsto: ' ↦ ',
    therefore: '∴ ', because: '∵ ',
    in: ' ∈ ', notin: ' ∉ ', ni: ' ∋ ', subset: ' ⊂ ', subseteq: ' ⊆ ',
    supset: ' ⊃ ', supseteq: ' ⊇ ', cup: ' ∪ ', cap: ' ∩ ', setminus: ' ∖ ',
    emptyset: '∅', varnothing: '∅', forall: '∀', exists: '∃', nexists: '∄', neg: '¬',
    land: ' ∧ ', lor: ' ∨ ',
    infty: '∞', partial: '∂', nabla: '∇',
    sum: '∑', prod: '∏', int: '∫', iint: '∬', iiint: '∭', oint: '∮',
    cdots: '⋯', vdots: '⋮', ddots: '⋱', ldots: '…', dots: '…',
    angle: '∠', measuredangle: '∡', perp: ' ⊥ ', parallel: ' ∥ ', triangle: '△',
    circ: '°', degree: '°', prime: '′',
    langle: '⟨', rangle: '⟩', lceil: '⌈', rceil: '⌉', lfloor: '⌊', rfloor: '⌋',
    quad: '  ', qquad: '    '
  };

  const LATEX_FUNCTIONS = new Set([
    'sin', 'cos', 'tan', 'cot', 'sec', 'csc',
    'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh',
    'log', 'ln', 'exp', 'lim', 'det', 'adj', 'rank', 'tr',
    'max', 'min', 'sup', 'inf', 'arg', 'deg', 'dim', 'gcd', 'lcm', 'mod', 'bmod', 'pmod'
  ]);

  const MATRIX_ENVS = new Set([
    'bmatrix', 'pmatrix', 'vmatrix', 'Vmatrix', 'Bmatrix', 'matrix', 'smallmatrix', 'cases', 'array'
  ]);

  const ALIGN_ENVS = new Set(['aligned', 'align', 'align*', 'gather', 'gather*', 'eqnarray', 'eqnarray*']);

  const BLACKBOARD_MAP = {
    R: 'ℝ', N: 'ℕ', Z: 'ℤ', Q: 'ℚ', C: 'ℂ', P: 'ℙ', E: '𝔼'
  };

  function readBalancedGroup(str, pos, openChar = '{', closeChar = '}') {
    let i = pos;
    while (i < str.length && /\s/.test(str[i])) i++;
    if (i >= str.length) return { content: '', nextPos: i };

    if (str[i] === openChar) {
      let depth = 1;
      let start = i + 1;
      i++;
      while (i < str.length && depth > 0) {
        if (str[i] === '\\' && i + 1 < str.length) {
          i += 2;
          continue;
        }
        if (str[i] === openChar) depth++;
        else if (str[i] === closeChar) depth--;
        i++;
      }
      const end = depth === 0 ? i - 1 : i;
      return { content: str.slice(start, end), nextPos: i };
    }

    // Single command token (e.g. \frac1\alpha or x^\beta)
    if (str[i] === '\\') {
      const m = str.slice(i).match(/^\\([a-zA-Z]+|.)/);
      if (m) {
        return { content: m[0], nextPos: i + m[0].length };
      }
    }

    return { content: str[i], nextPos: i + 1 };
  }

  function splitTopLevelLatex(str, delimiter) {
    const parts = [];
    let braceDepth = 0;
    let envDepth = 0;
    let start = 0;
    let i = 0;

    while (i < str.length) {
      if (str[i] === '\\') {
        if (str.startsWith('\\begin{', i)) {
          envDepth++;
        } else if (str.startsWith('\\end{', i)) {
          envDepth = Math.max(0, envDepth - 1);
        }
        if (braceDepth === 0 && envDepth === 0 && str.startsWith(delimiter, i)) {
          parts.push(str.slice(start, i));
          i += delimiter.length;
          start = i;
          continue;
        }
        i += 2;
        continue;
      }
      if (str[i] === '{') braceDepth++;
      else if (str[i] === '}') braceDepth = Math.max(0, braceDepth - 1);
      else if (braceDepth === 0 && envDepth === 0 && str.startsWith(delimiter, i)) {
        parts.push(str.slice(start, i));
        i += delimiter.length;
        start = i;
        continue;
      }
      i++;
    }
    parts.push(str.slice(start));
    return parts;
  }

  function findMatchingEndEnv(str, startPos, envName) {
    const beginTag = `\\begin{${envName}}`;
    const endTag = `\\end{${envName}}`;
    let depth = 1;
    let i = startPos;
    while (i < str.length) {
      if (str.startsWith(beginTag, i)) {
        depth++;
        i += beginTag.length;
      } else if (str.startsWith(endTag, i)) {
        depth--;
        if (depth === 0) {
          return { body: str.slice(startPos, i), nextPos: i + endTag.length };
        }
        i += endTag.length;
      } else {
        i++;
      }
    }
    return { body: str.slice(startPos), nextPos: str.length };
  }

  function renderLatexFragment(expr) {
    if (!expr) return '';
    let out = '';
    let i = 0;

    while (i < expr.length) {
      const ch = expr[i];

      if (ch === '\\') {
        // Check \begin{env}
        if (expr.startsWith('\\begin{', i)) {
          const closeBrace = expr.indexOf('}', i + 7);
          if (closeBrace !== -1) {
            const envName = expr.slice(i + 7, closeBrace).trim();
            let bodyStart = closeBrace + 1;
            const found = findMatchingEndEnv(expr, bodyStart, envName);
            let envBody = found.body;
            i = found.nextPos;

            if (envName === 'array') {
              const trimmedBody = envBody.trimStart();
              if (trimmedBody.startsWith('{')) {
                const colSpec = readBalancedGroup(trimmedBody, 0);
                envBody = trimmedBody.slice(colSpec.nextPos);
              }
            }

            const rows = splitTopLevelLatex(envBody, '\\\\')
              .map((r) => r.trim())
              .filter((r, idx, arr) => r.length > 0 || idx < arr.length - 1);

            if (MATRIX_ENVS.has(envName)) {
              const rowsHtml = rows
                .map((row) => {
                  const cells = splitTopLevelLatex(row, '&')
                    .map((cell) => `<span class="math-matrix-cell">${renderLatexFragment(cell.trim())}</span>`)
                    .join('');
                  return `<span class="math-matrix-row">${cells}</span>`;
                })
                .join('');

              const leftBracket = envName === 'matrix' || envName === 'array' ? '' : '<span class="math-bracket-left"></span>';
              const rightBracket =
                envName === 'matrix' || envName === 'array' || envName === 'cases'
                  ? ''
                  : '<span class="math-bracket-right"></span>';
              out += `<span class="math-matrix math-matrix-${escapeHtml(envName)}">${leftBracket}<span class="math-matrix-body">${rowsHtml}</span>${rightBracket}</span>`;
              continue;
            }

            if (ALIGN_ENVS.has(envName)) {
              const rowsHtml = rows
                .map((row) => {
                  const rowText = splitTopLevelLatex(row, '&')
                    .map((seg) => renderLatexFragment(seg.trim()))
                    .join(' ');
                  return `<span class="math-align-row">${rowText}</span>`;
                })
                .join('');
              out += `<span class="math-align-block">${rowsHtml}</span>`;
              continue;
            }

            out += renderLatexFragment(envBody);
            continue;
          }
        }

        // Control symbol commands (\{, \}, \%, \$, \&, \_, \#, \,, \;, \:, \!, \|, \\)
        const symMatch = expr.slice(i).match(/^\\([\\{}%$&_#,;:!| ])/);
        if (symMatch) {
          const sym = symMatch[1];
          i += 2;
          if (sym === '\\') out += '<br>';
          else if (sym === ',' || sym === ':' || sym === ';' || sym === ' ') out += ' ';
          else if (sym === '!') out += '';
          else if (sym === '|') out += '‖';
          else out += escapeHtml(sym);
          continue;
        }

        // Word command (\frac, \sqrt, \times, \alpha, ...)
        const cmdMatch = expr.slice(i).match(/^\\([a-zA-Z]+)/);
        if (cmdMatch) {
          const cmd = cmdMatch[1];
          i += 1 + cmd.length;

          if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac') {
            const num = readBalancedGroup(expr, i);
            const den = readBalancedGroup(expr, num.nextPos);
            i = den.nextPos;
            out += `<span class="math-frac"><span class="math-frac-num">${renderLatexFragment(num.content)}</span><span class="math-frac-den">${renderLatexFragment(den.content)}</span></span>`;
            continue;
          }

          if (cmd === 'sqrt') {
            let degHtml = '';
            let scan = i;
            while (scan < expr.length && /\s/.test(expr[scan])) scan++;
            if (expr[scan] === '[') {
              const deg = readBalancedGroup(expr, scan, '[', ']');
              degHtml = `<sup class="math-root-deg">${renderLatexFragment(deg.content)}</sup>`;
              i = deg.nextPos;
            }
            const rad = readBalancedGroup(expr, i);
            i = rad.nextPos;
            out += `<span class="math-sqrt-wrap">${degHtml}<span class="math-sqrt-sign">√</span><span class="math-sqrt-body">${renderLatexFragment(rad.content)}</span></span>`;
            continue;
          }

          if (cmd === 'overline' || cmd === 'bar') {
            const inner = readBalancedGroup(expr, i);
            i = inner.nextPos;
            out += `<span class="math-overline">${renderLatexFragment(inner.content)}</span>`;
            continue;
          }

          if (cmd === 'vec' || cmd === 'hat' || cmd === 'tilde') {
            const inner = readBalancedGroup(expr, i);
            i = inner.nextPos;
            const mark = cmd === 'vec' ? '\u20D7' : cmd === 'hat' ? '\u0302' : '\u0303';
            out += `${renderLatexFragment(inner.content)}${mark}`;
            continue;
          }

          if (cmd === 'text' || cmd === 'textrm' || cmd === 'mathrm' || cmd === 'operatorname') {
            const inner = readBalancedGroup(expr, i);
            i = inner.nextPos;
            out += `<span class="math-fn">${escapeHtml(inner.content)}</span>`;
            continue;
          }

          if (cmd === 'textbf' || cmd === 'mathbf' || cmd === 'boldsymbol') {
            const inner = readBalancedGroup(expr, i);
            i = inner.nextPos;
            out += `<strong>${renderLatexFragment(inner.content)}</strong>`;
            continue;
          }

          if (cmd === 'textit' || cmd === 'mathit') {
            const inner = readBalancedGroup(expr, i);
            i = inner.nextPos;
            out += `<em>${renderLatexFragment(inner.content)}</em>`;
            continue;
          }

          if (cmd === 'mathbb') {
            const inner = readBalancedGroup(expr, i);
            i = inner.nextPos;
            const mapped = BLACKBOARD_MAP[inner.content.trim()];
            out += mapped || escapeHtml(inner.content);
            continue;
          }

          if (cmd === 'left' || cmd === 'right' || cmd === 'big' || cmd === 'Big' || cmd === 'bigg' || cmd === 'Bigg') {
            while (i < expr.length && /\s/.test(expr[i])) i++;
            if (i < expr.length) {
              if (expr[i] === '.') {
                i++;
              } else if (expr.startsWith('\\{', i)) {
                out += '{';
                i += 2;
              } else if (expr.startsWith('\\}', i)) {
                out += '}';
                i += 2;
              } else if (expr.startsWith('\\|', i)) {
                out += '‖';
                i += 2;
              } else if (expr.startsWith('\\langle', i)) {
                out += '⟨';
                i += 7;
              } else if (expr.startsWith('\\rangle', i)) {
                out += '⟩';
                i += 7;
              } else if ('()[]|'.includes(expr[i])) {
                out += escapeHtml(expr[i]);
                i++;
              }
            }
            continue;
          }

          if (Object.prototype.hasOwnProperty.call(LATEX_SYMBOLS, cmd)) {
            out += LATEX_SYMBOLS[cmd];
            continue;
          }

          if (LATEX_FUNCTIONS.has(cmd)) {
            out += `<span class="math-fn">${escapeHtml(cmd)}</span>`;
            continue;
          }

          // Unknown command fallback: print readable name without raw backslash
          out += escapeHtml(cmd);
          continue;
        }

        i++;
        continue;
      }

      if (ch === '^' || ch === '_') {
        const tag = ch === '^' ? 'sup' : 'sub';
        const grp = readBalancedGroup(expr, i + 1);
        i = grp.nextPos;
        const rendered = renderLatexFragment(grp.content);
        if (rendered) {
          out += `<${tag}>${rendered}</${tag}>`;
        }
        continue;
      }

      if (ch === '{' || ch === '}') {
        i++;
        continue;
      }

      if (ch === '~') {
        out += '&nbsp;';
        i++;
        continue;
      }

      if (ch === '-') {
        out += '−';
        i++;
        continue;
      }

      out += escapeHtml(ch);
      i++;
    }

    return out.replace(/[ \t]{2,}/g, ' ').trim();
  }

  function isLikelyInlineMath(inner) {
    if (!inner || /^\s|\s$/.test(inner)) return false;
    // Reject obvious currency prose or price ranges like "$50 today and $100" or "$50-$100"
    if (/^\d[\d,.]*[+\-*/]$/.test(inner)) return false;
    if (/^\d[\d,.\s]*(?:for|and|to|or|per|in|on|at|with|is|was|are)\b/i.test(inner)) return false;
    if (/^\d[\d,.\s]*[a-zA-Z]{2,}/.test(inner) && !/[\\^_=+\-*/×÷<>]/.test(inner)) {
      return false;
    }
    return true;
  }

  // Markdown + Textbook Math Parser (Lightweight, robust, zero external deps)
  function renderMarkdown(md) {
    if (!md) return '';

    const blockTokens = [];
    const inlineTokens = [];
    const nonce = Math.random().toString(36).slice(2, 10);
    const makeBlockToken = (idx) => `\uE000BLOCK_${nonce}_${idx}\uE001`;
    const makeInlineToken = (idx) => `\uE000INLINE_${nonce}_${idx}\uE001`;
    const blockTokenLineRe = new RegExp(`^\\uE000BLOCK_${nonce}_\\d+\\uE001$`);
    const restoreTokenRe = new RegExp(`\\uE000(BLOCK|INLINE)_${nonce}_(\\d+)\\uE001`, 'g');

    // 1. Normalize line endings and protect fenced code blocks (plus trailing unclosed streaming code fence)
    let working = md.replace(/\r\n?/g, '\n').replace(/```([^\n]*)\n([\s\S]*?)```/g, (match, rawLang, code) => {
      const idx = blockTokens.length;
      const lang = (rawLang || '').trim().split(/\s+/)[0] || 'code';
      blockTokens.push(
        `<div class="code-block-wrap">` +
          `<div class="code-header">` +
            `<span class="code-lang">${escapeHtml(lang)}</span>` +
            `<div class="code-actions">` +
              `<button type="button" class="copy-btn">Copy</button>` +
              `<button type="button" class="autotype-code-btn" title="Copy Kali Konsole xdotool AutoType command &amp; save to AutoType folder">⌨️ AutoType</button>` +
            `</div>` +
          `</div>` +
          `<pre><code>${escapeHtml(code.trim())}</code></pre>` +
        `</div>`
      );
      return `\n\n${makeBlockToken(idx)}\n\n`;
    });

    working = working.replace(/```([^\n]*)\n([\s\S]*)$/, (match, rawLang, code) => {
      const idx = blockTokens.length;
      const lang = (rawLang || '').trim().split(/\s+/)[0] || 'code';
      blockTokens.push(
        `<div class="code-block-wrap">` +
          `<div class="code-header">` +
            `<span class="code-lang">${escapeHtml(lang)}</span>` +
            `<div class="code-actions">` +
              `<button type="button" class="copy-btn">Copy</button>` +
              `<button type="button" class="autotype-code-btn" title="Copy Kali Konsole xdotool AutoType command &amp; save to AutoType folder">⌨️ AutoType</button>` +
            `</div>` +
          `</div>` +
          `<pre><code>${escapeHtml(code)}</code></pre>` +
        `</div>`
      );
      return `\n\n${makeBlockToken(idx)}\n\n`;
    });

    // 2. Protect inline code before math parsing so '$' inside code stays literal
    working = working.replace(/`([^`\n]+)`/g, (match, code) => {
      const idx = inlineTokens.length;
      inlineTokens.push(`<code>${escapeHtml(code)}</code>`);
      return makeInlineToken(idx);
    });

    // 3. Extract display math blocks ($$...$$, \[...\], standalone environments, and in-progress streaming $$... / \[...)
    working = working.replace(/\$\$([\s\S]*?)\$\$/g, (_, mathExpr) => {
      const idx = blockTokens.length;
      blockTokens.push(`<div class="math-display">${renderLatexFragment(mathExpr.trim())}</div>`);
      return `\n\n${makeBlockToken(idx)}\n\n`;
    });

    working = working.replace(/\\\[([\s\S]*?)\\\]/g, (_, mathExpr) => {
      const idx = blockTokens.length;
      blockTokens.push(`<div class="math-display">${renderLatexFragment(mathExpr.trim())}</div>`);
      return `\n\n${makeBlockToken(idx)}\n\n`;
    });

    working = working.replace(
      /\\begin\{(bmatrix|pmatrix|vmatrix|Vmatrix|Bmatrix|matrix|smallmatrix|cases|aligned|align\*?|gather\*?)\}([\s\S]*?)\\end\{\1\}/g,
      (fullEnv) => {
        const idx = blockTokens.length;
        blockTokens.push(`<div class="math-display">${renderLatexFragment(fullEnv.trim())}</div>`);
        return `\n\n${makeBlockToken(idx)}\n\n`;
      }
    );

    // Handle trailing unclosed $$ or \[ while streaming
    working = working.replace(/(?:\$\$|\\\[)([\s\S]+)$/, (_, partialExpr) => {
      const idx = blockTokens.length;
      blockTokens.push(`<div class="math-display">${renderLatexFragment(partialExpr.trim())}</div>`);
      return `\n\n${makeBlockToken(idx)}\n\n`;
    });

    // 4. Extract inline math (\(...\) and $...$)
    working = working.replace(/\\\(([\s\S]*?)\\\)/g, (_, mathExpr) => {
      const idx = inlineTokens.length;
      inlineTokens.push(`<span class="math-inline">${renderLatexFragment(mathExpr.trim())}</span>`);
      return makeInlineToken(idx);
    });

    working = working.replace(/\$([^$\n]+?)\$/g, (full, mathExpr) => {
      if (!isLikelyInlineMath(mathExpr)) return full;
      const idx = inlineTokens.length;
      inlineTokens.push(`<span class="math-inline">${renderLatexFragment(mathExpr.trim())}</span>`);
      return makeInlineToken(idx);
    });

    // 5. Escape remaining plain prose HTML
    working = escapeHtml(working);

    // Horizontal rules
    working = working.replace(/^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/gim, '\n\n<hr>\n\n');

    // Headers
    working = working.replace(/^### (.*$)/gim, '\n\n<h3>$1</h3>\n\n');
    working = working.replace(/^## (.*$)/gim, '\n\n<h2>$1</h2>\n\n');
    working = working.replace(/^# (.*$)/gim, '\n\n<h1>$1</h1>\n\n');

    // Blockquotes (escaped '>')
    working = working.replace(/(?:^[ \t]*&gt;[ \t]?.*\n?)+/gim, (block) => {
      const inner = block
        .trim()
        .split('\n')
        .map((line) => line.replace(/^[ \t]*&gt;[ \t]?/, ''))
        .join('<br>');
      return `\n\n<blockquote>${inner}</blockquote>\n\n`;
    });

    // Lists before inline emphasis so '*' bullets don't collide with '*italic*'
    working = working.replace(/(?:^[ \t]*[-*][ \t]+.+\n?)+/gim, (block) => {
      const items = block
        .trim()
        .split('\n')
        .map((line) => `<li>${line.replace(/^[ \t]*[-*][ \t]+/, '')}</li>`)
        .join('');
      return `\n\n<ul>${items}</ul>\n\n`;
    });

    working = working.replace(/(?:^[ \t]*\d+\.[ \t]+.+\n?)+/gim, (block) => {
      const items = block
        .trim()
        .split('\n')
        .map((line) => `<li>${line.replace(/^[ \t]*\d+\.[ \t]+/, '')}</li>`)
        .join('');
      return `\n\n<ol>${items}</ol>\n\n`;
    });

    // Bold & Italic
    working = working.replace(/\*\*([^\n]+?)\*\*/g, '<strong>$1</strong>');
    working = working.replace(/(^|[^\w*])\*([^\s*](?:[^*\n]*?[^\s*])?)\*/g, '$1<em>$2</em>');

    // Paragraph breaks
    const chunks = working.split(/\n{2,}/);
    let out = chunks
      .map((p) => {
        const trimmed = p.trim();
        if (!trimmed) return '';
        if (/^<(?:h[1-3]|ul|ol|blockquote|hr)\b/i.test(trimmed) || blockTokenLineRe.test(trimmed)) {
          return trimmed;
        }
        return `<p>${trimmed.replace(/\n/g, '<br>')}</p>`;
      })
      .join('');

    // Restore inline code, inline math, code blocks, and display math in a single pass
    out = out.replace(restoreTokenRe, (_, kind, idxStr) => {
      const idx = Number(idxStr);
      return kind === 'BLOCK' ? (blockTokens[idx] ?? '') : (inlineTokens[idx] ?? '');
    });

    return out;
  }

  // Append Message to UI
  function appendMessage(role, text, contextTag = null, images = []) {
    emptyState.style.display = 'none';

    const row = document.createElement('div');
    row.className = `message-row ${role}`;

    if (contextTag) {
      const tag = document.createElement('div');
      tag.className = 'message-context-tag';
      tag.innerHTML = `${icons.page} <span>${escapeHtml(contextTag)}</span>`;
      row.appendChild(tag);
    }

    const bubble = document.createElement('div');
    bubble.className = 'message-bubble';

    if (role === 'user') {
      if (Array.isArray(images) && images.length > 0) {
        const imgGrid = document.createElement('div');
        imgGrid.className = 'user-bubble-images';
        images.forEach((img) => {
          const imgEl = document.createElement('img');
          imgEl.className = 'user-bubble-img';
          imgEl.src = img.dataUrl;
          imgEl.alt = img.name || 'Attached image';
          imgGrid.appendChild(imgEl);
        });
        bubble.appendChild(imgGrid);
        if (text) {
          const textDiv = document.createElement('div');
          textDiv.style.whiteSpace = 'pre-wrap';
          textDiv.textContent = text;
          bubble.appendChild(textDiv);
        }
      } else {
        bubble.textContent = text;
      }
    } else {
      bubble.innerHTML = renderMarkdown(text);
      attachCodeCopyHandlers(bubble);
    }

    row.appendChild(bubble);
    chatMessages.appendChild(row);
    chatMessages.scrollTop = chatMessages.scrollHeight;

    return bubble;
  }

  function buildEffectiveSystemInstruction(userTurn = null) {
    const base = (config.systemInstruction || DEFAULT_SYSTEM_INSTRUCTION).trim();
    const sections = [base];

    const promptTextForCheck = extractUserPromptText(userTurn);
    if (isUserRequestingAutoType(promptTextForCheck)) {
      sections.push(
        IS_MAC
          ? '[AUTOTYPE REQUESTED BY USER]\nThe user is on macOS and explicitly asked for an AutoType command. Provide a clean single-line macOS Terminal `osascript` (System Events keystroke) + `base64 -D` AutoType command so it can type directly into paste-blocked websites.'
          : '[AUTOTYPE REQUESTED BY USER]\nThe user explicitly asked for an AutoType command. Provide a clean, single-line Linux Konsole command using `for i in 5 4 3 2 1; do printf "\\rTyping in %ss... " "$i"; sleep 1; done; echo "Go!"; printf \'%s\' \'<BASE64>\' | base64 -d | xdotool type --clearmodifiers --delay 12 --file -` cleanly.'
      );
    } else {
      sections.push(
        '[AUTOTYPE OUTPUT POLICY]\nThe user did NOT ask for an AutoType command. Strictly do NOT include, print, or display any `xdotool`, `osascript`, `base64`, sleep countdown loop, or `autotype.sh` command inside your response.'
      );
    }

    if (sessionFailedAttempts.length > 0) {
      const attemptLines = sessionFailedAttempts
        .slice(-5)
        .map(
          (f, i) =>
            `${i + 1}. User reported error/failure: "${f.errorReport}"\n   Previously failed suggestion (DO NOT REPEAT): ${f.badSnippet}`
        )
        .join('\n');
      sections.push(
        `[FAILED ATTEMPTS IN THIS CONVERSATION — STRICTLY DO NOT REPEAT]\nYou must NOT repeat the failed code, commands, or math steps below. Identify the root cause first and verify every line of your replacement:\n${attemptLines}`
      );
    }

    if (config.brainEnabled === false) {
      return sections.join('\n\n');
    }

    const guardItems = brainMemories.filter((m) => m.kind === 'guard');
    const memoryItems = brainMemories.filter((m) => m.kind !== 'guard');

    if (guardItems.length > 0) {
      const guardLines = guardItems
        .slice(0, 40)
        .map((m, idx) => `${idx + 1}. ${m.text}`)
        .join('\n');
      sections.push(
        `[MISTAKE GUARD RULES — PERMANENTLY ENFORCED]\nVerify every response against these learned rules so past errors are NEVER repeated:\n${guardLines}`
      );
    }

    if (memoryItems.length > 0) {
      const lines = memoryItems
        .slice(0, 60)
        .map((m, idx) => `${idx + 1}. ${m.text}`)
        .join('\n');
      sections.push(
        `[USER BRAIN MEMORY]\nUse these persistent user facts and preferences silently whenever relevant:\n${lines}`
      );
    }

    const memoryGuidance = [
      '[BRAIN MEMORY & MISTAKE GUARD CAPABILITY]',
      'You have a persistent cross-tab Brain Memory and Mistake Guard Vault for this user.',
      '- Only save a general memory when the user asks you to remember/save a fact or shares a durable preference: [[REMEMBER: concise fact here]]',
      '- Whenever you discover and fix a bug, API quirk, calculation error, or site-specific failure caused by a prior mistake so it never repeats again, emit on its own line: [[GUARD: mistake to avoid -> verified working fix]]',
      '- Only when the user asks you to forget/remove a previously saved memory or guard, emit on its own line: [[FORGET: short keyword or phrase]]',
      '- Do not mention or explain these bracketed tags in your prose.'
    ].join('\n');

    sections.push(memoryGuidance);
    return sections.join('\n\n');
  }

  function stripBrainDirectives(text, { hidePartial = false } = {}) {
    if (!text) return '';
    let out = text.replace(/\[\[\s*(?:REMEMBER|FORGET|GUARD)\s*:[\s\S]*?\]\]/gi, '');
    if (hidePartial) {
      out = out.replace(
        /\[\[(?:\s*$|\s*(?:REMEMBER|FORGET|GUARD)\b(?![\s\S]*\]\])[\s\S]*$|\s*(?:R(?:E(?:M(?:E(?:M(?:B(?:E(?:R)?)?)?)?)?)?)?|F(?:O(?:R(?:G(?:E(?:T)?)?)?)?)?|G(?:U(?:A(?:R(?:D)?)?)?)?)\s*$)/i,
        ''
      );
    }
    return out.replace(/\n{3,}/g, '\n\n').trimEnd();
  }

  function applyBrainDirectives(rawText) {
    if (!rawText) {
      return { cleanText: '', addedItems: [], forgottenCount: 0 };
    }
    const addedItems = [];
    let forgottenCount = 0;

    if (config.brainEnabled !== false) {
      const directiveRe = /\[\[\s*(REMEMBER|FORGET|GUARD)\s*:([\s\S]*?)\]\]/gi;
      let match;
      while ((match = directiveRe.exec(rawText)) !== null) {
        const action = match[1].toUpperCase();
        const payload = match[2].trim();
        if (!payload) continue;
        if (action === 'REMEMBER') {
          const added = addBrainMemory(payload, { kind: 'memory' });
          if (added) addedItems.push(added);
        } else if (action === 'GUARD') {
          const added = addBrainMemory(payload, { kind: 'guard' });
          if (added) addedItems.push(added);
        } else if (action === 'FORGET') {
          forgottenCount += forgetBrainByKeyword(payload);
        }
      }
    }

    const cleanText = stripBrainDirectives(rawText, { hidePartial: false }).trim();
    return { cleanText, addedItems, forgottenCount };
  }

  function renderBrainSavedPills(bubble, addedItems, forgottenCount) {
    if (!bubble) return;
    bubble.querySelectorAll('.brain-saved-pill').forEach((el) => el.remove());

    if (Array.isArray(addedItems)) {
      addedItems.forEach((item) => {
        const isGuard = item.kind === 'guard';
        const pill = document.createElement('div');
        pill.className = 'brain-saved-pill';

        const label = document.createElement('span');
        label.style.cssText = 'display:flex;align-items:center;gap:6px;min-width:0;';
        const iconSpan = document.createElement('span');
        iconSpan.style.flexShrink = '0';
        iconSpan.textContent = isGuard ? '🛡️' : '🧠';
        const textSpan = document.createElement('span');
        textSpan.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
        textSpan.textContent = isGuard
          ? `Mistake Guard saved: ${item.text}`
          : `Saved to Brain: ${item.text}`;
        label.appendChild(iconSpan);
        label.appendChild(textSpan);

        const undoBtn = document.createElement('button');
        undoBtn.type = 'button';
        undoBtn.className = 'brain-undo-btn';
        undoBtn.textContent = 'Undo';
        undoBtn.addEventListener('click', () => {
          deleteBrainMemory(item.id);
          pill.remove();
        });

        pill.appendChild(label);
        pill.appendChild(undoBtn);
        bubble.appendChild(pill);
      });
    }

    if (forgottenCount > 0) {
      const pill = document.createElement('div');
      pill.className = 'brain-saved-pill';
      const label = document.createElement('span');
      label.textContent = `🧠 Forgot ${forgottenCount} matching ${forgottenCount === 1 ? 'memory' : 'memories'}`;
      pill.appendChild(label);
      bubble.appendChild(pill);
    }
  }

  let autotypeToastTimer = null;
  function showAutoTypeToast(message, durationMs = 4500) {
    if (!autotypeToast) return;
    autotypeToast.textContent = message;
    autotypeToast.classList.add('active');
    if (autotypeToastTimer) clearTimeout(autotypeToastTimer);
    autotypeToastTimer = setTimeout(() => {
      autotypeToast.classList.remove('active');
    }, durationMs);
  }

  function extractBubbleAnswerText(bubble, fallbackText) {
    if (!bubble) return fallbackText || '';
    if (typeof bubble.cloneNode === 'function') {
      const clone = bubble.cloneNode(true);
      clone
        .querySelectorAll?.(
          '.msg-actions, .code-header, .brain-saved-pill, .fallback-banner, .verify-status-bar, .verify-corrected-banner'
        )
        ?.forEach((el) => el.remove());
      const txt = (clone.innerText || clone.textContent || '').trim();
      if (txt) return txt;
    }
    return (bubble.innerText || '')
      .replace(/(?:📋 Copy Answer|⌨️ Konsole AutoType|🔍 Re-verify)\s*/g, '')
      .trim() || fallbackText || '';
  }

  function triggerKonsoleAutoType({ text, isCode = false, buttonEl = null, defaultLabel = '⌨️ AutoType' }) {
    if (!requireDrawerAuth()) return;
    const normalized = normalizeAutoTypePayload(text);
    if (!normalized) {
      showAutoTypeToast('Nothing to AutoType yet.');
      return;
    }

    const fallbackCmd = buildKonsoleAutoTypeCommand(normalized, 12);
    const termApp = IS_MAC ? 'macOS Terminal' : 'Konsole';
    const markCopied = (toastMsg) => {
      if (buttonEl) {
        buttonEl.classList?.add('copied');
        buttonEl.textContent = IS_MAC ? '✓ Mac Cmd Copied' : '✓ Konsole Cmd Copied';
        setTimeout(() => {
          buttonEl.classList?.remove('copied');
          buttonEl.textContent = defaultLabel;
        }, 2500);
      }
      showAutoTypeToast(toastMsg);
    };

    try {
      navigator.clipboard?.writeText(fallbackCmd).catch(() => {});
    } catch {}

    if (!isExtensionAlive()) {
      markCopied(`⌨️ ${termApp} AutoType command copied! Paste into ${termApp} & click target within 5s.`);
      return;
    }

    try {
      chrome.runtime.sendMessage(
        {
          type: 'SAVE_AUTOTYPE_SNIPPET',
          text: normalized,
          isCode: Boolean(isCode),
          delayMs: 12,
          platform: IS_MAC ? 'mac' : 'linux'
        },
        (resp) => {
          if (chrome.runtime.lastError || !resp || !resp.ok) {
            if (resp?.authRequired) {
              refreshAuthState();
              return;
            }
            markCopied(`⌨️ ${termApp} AutoType command copied! Paste into ${termApp} & click target within 5s.`);
            return;
          }
          const finalCmd = resp.konsoleCommand || fallbackCmd;
          if (finalCmd && finalCmd !== fallbackCmd) {
            try {
              navigator.clipboard?.writeText(finalCmd).catch(() => {});
            } catch {}
          }
          const savedTarget = resp.fileSaved || `~/Downloads/${sanitizeSubfolderName(resp.subfolder)}/autotype/`;
          markCopied(
            IS_MAC
              ? `✓ macOS osascript AutoType cmd copied & saved to ${savedTarget} — paste in Terminal, click blocked site within 5s!`
              : `✓ Konsole xdotool cmd copied & saved to ${savedTarget} — paste in Konsole, click blocked site within 5s!`
          );
        }
      );
    } catch {
      markCopied(`⌨️ ${termApp} AutoType command copied! Paste into ${termApp} & click target within 5s.`);
    }
  }

  function attachCodeCopyHandlers(container) {
    container.querySelectorAll('.copy-btn').forEach((btn) => {
      if (btn.dataset?.boundCopy) return;
      if (btn.dataset) btn.dataset.boundCopy = '1';
      btn.addEventListener('click', () => {
        const wrap = typeof btn.closest === 'function' ? btn.closest('.code-block-wrap') : null;
        const codeEl = wrap?.querySelector('pre code') || btn.nextElementSibling;
        const code = codeEl?.textContent || codeEl?.innerText || '';
        navigator.clipboard?.writeText(code).then(() => {
          btn.textContent = 'Copied!';
          setTimeout(() => { btn.textContent = 'Copy'; }, 2000);
        }).catch(() => {});
      });
    });

    container.querySelectorAll('.autotype-code-btn').forEach((btn) => {
      if (btn.dataset?.boundAutotype) return;
      if (btn.dataset) btn.dataset.boundAutotype = '1';
      btn.addEventListener('click', () => {
        const wrap = typeof btn.closest === 'function' ? btn.closest('.code-block-wrap') : null;
        const codeEl = wrap?.querySelector('pre code');
        const code = codeEl?.textContent || codeEl?.innerText || '';
        triggerKonsoleAutoType({
          text: code,
          isCode: true,
          buttonEl: btn,
          defaultLabel: '⌨️ AutoType'
        });
      });
    });
  }

  function attachMessageCopyButton(bubble, textToCopy, verifyMeta = null) {
    if (!bubble || !textToCopy || bubble.querySelector?.('.msg-actions')) return;
    const actions = document.createElement('div');
    actions.className = 'msg-actions';

    const btnVerify = document.createElement('button');
    btnVerify.type = 'button';
    btnVerify.className = 'msg-verify-btn';
    btnVerify.textContent = '🔍 Re-verify';
    btnVerify.title = 'Re-verify this answer for calculation/code mistakes & save a non-repeat Mistake Guard';
    btnVerify.addEventListener('click', () => {
      if (!requireDrawerAuth()) return;
      verifyResponseDraft({
        bubble,
        modelTurnRef: verifyMeta?.modelTurnRef || null,
        userTurn: verifyMeta?.userTurn || null,
        draftText: verifyMeta?.currentText || textToCopy,
        usedModel: verifyMeta?.usedModel || config.model,
        manual: true,
        focusFeedback: verifyMeta?.focusFeedback || '',
        fallbackBannerHtml: verifyMeta?.fallbackBannerHtml || '',
        triggerBtn: btnVerify
      });
    });

    const btnAutotype = document.createElement('button');
    btnAutotype.type = 'button';
    btnAutotype.className = 'msg-autotype-btn';
    btnAutotype.textContent = IS_MAC ? '⌨️ Terminal AutoType' : '⌨️ Konsole AutoType';
    btnAutotype.title = IS_MAC
      ? 'Copy macOS Terminal osascript AutoType command & save to AutoType folder'
      : 'Copy Kali Konsole xdotool AutoType command & save to AutoType folder';
    btnAutotype.addEventListener('click', () => {
      const payload = extractBubbleAnswerText(bubble, verifyMeta?.currentText || textToCopy);
      triggerKonsoleAutoType({
        text: payload,
        isCode: false,
        buttonEl: btnAutotype,
        defaultLabel: btnAutotype.textContent
      });
    });

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'msg-copy-btn';
    btn.textContent = '📋 Copy Answer';
    btn.addEventListener('click', () => {
      const plain = extractBubbleAnswerText(bubble, verifyMeta?.currentText || textToCopy);
      navigator.clipboard?.writeText(plain).then(() => {
        btn.textContent = '✓ Copied';
        setTimeout(() => { btn.textContent = '📋 Copy Answer'; }, 2000);
      }).catch(() => {});
    });

    actions.appendChild(btnVerify);
    actions.appendChild(btnAutotype);
    actions.appendChild(btn);
    bubble.appendChild(actions);
  }

  let activeStreamState = null;

  function resetStreamingButton() {
    isStreaming = false;
    btnSendMessage.innerHTML = icons.send;
    btnSendMessage.classList.remove('stop');
  }

  function renderReloadInBubble(modelBubble) {
    modelBubble.innerHTML = `
      <div class="error-box">
        <div>⚠️ Extension was updated or reloaded. Refresh this webpage tab once to reconnect.</div>
        <div class="error-actions">
          <button class="error-action-btn" data-action="refresh-tab">↻ Refresh Tab</button>
        </div>
      </div>
    `;
    modelBubble.querySelector('[data-action="refresh-tab"]')?.addEventListener('click', () => {
      window.location.reload();
    });
  }

  function buildCompactHistoryForApi(history) {
    if (!Array.isArray(history) || history.length === 0) return [];

    let lastPageTurnIdx = -1;
    const userTurnIndices = [];
    for (let i = 0; i < history.length; i++) {
      const turn = history[i];
      if (turn?.role === 'user') {
        userTurnIndices.push(i);
        const hasPageCtx = (turn.parts || []).some(
          (p) => typeof p?.text === 'string' && p.text.startsWith('[Attached Context: ')
        );
        if (hasPageCtx) lastPageTurnIdx = i;
      }
    }
    const recentImageThresholdIdx =
      userTurnIndices.length > 2 ? userTurnIndices[userTurnIndices.length - 2] : -1;

    return history.map((turn, idx) => {
      if (!turn || turn.role !== 'user' || !Array.isArray(turn.parts)) {
        return turn;
      }
      const compactParts = turn.parts.map((part) => {
        if (part?.inlineData && idx < recentImageThresholdIdx) {
          return { text: '[Earlier image omitted to conserve token quota]' };
        }
        if (
          typeof part?.text === 'string' &&
          idx < lastPageTurnIdx &&
          part.text.startsWith('[Attached Context: ')
        ) {
          const splitMarker = '\n\n[User Request]:\n';
          const splitAt = part.text.indexOf(splitMarker);
          if (splitAt > 0) {
            const headerAndBody = part.text.slice(0, splitAt);
            const userReq = part.text.slice(splitAt);
            if (headerAndBody.length > 1400) {
              const firstLineEnd = headerAndBody.indexOf('\n');
              const ctxHeader = firstLineEnd > 0 ? headerAndBody.slice(0, firstLineEnd) : '[Attached Context]';
              const snippet = headerAndBody.slice(firstLineEnd + 1, firstLineEnd + 901).trim();
              return {
                text: `${ctxHeader}\n${snippet}\n...[earlier webpage context condensed to conserve token quota]${userReq}`
              };
            }
          }
        }
        return part;
      });
      return { role: turn.role, parts: compactParts };
    });
  }

  function renderErrorInBubble(modelBubble, errorMessage, userTurn, status = 0, retryAfterMs = 0) {
    const isAuthIssue =
      status === 401 ||
      status === 403 ||
      (status === 400 && /api key|oauth|gmail|authentication|sealed/i.test(errorMessage || '')) ||
      /\(401\)|\(403\)|API key not valid|Missing Gemini API Key|Account lock|Gmail|sealed yet/i.test(errorMessage || '');
    const isRateLimit = status === 429;

    const actionsHtml = isAuthIssue
      ? `
          <button class="error-action-btn" data-action="open-settings">⚙️ Check API Key</button>
          <button class="error-action-btn" data-action="retry-current">↻ Retry</button>
        `
      : isRateLimit
        ? `
          <button class="error-action-btn" data-action="retry-current">↻ Retry Now</button>
          <button class="error-action-btn" data-action="retry-lite">⚡ Try Flash-Lite</button>
          <button class="error-action-btn" data-action="open-settings">🔑 Add Backup Key</button>
        `
        : `
          <button class="error-action-btn" data-action="retry-current">↻ Retry</button>
          <button class="error-action-btn" data-action="retry-flash">⚡ Try Gemini 3.8 Flash</button>
          <button class="error-action-btn" data-action="retry-lite">🚀 Try Flash-Lite</button>
        `;

    const autoSeconds = isRateLimit && retryAfterMs > 0 && retryAfterMs <= 60000
      ? Math.max(1, Math.ceil(retryAfterMs / 1000))
      : 0;

    modelBubble.innerHTML = `
      <div class="error-box">
        <div>⚠️ ${escapeHtml(errorMessage)}</div>
        ${autoSeconds ? `<div data-role="rate-countdown" style="margin-top: 6px; font-size: 11px; color: #cbd5e1;">⏳ Auto-retrying in ${autoSeconds}s... <button type="button" class="error-action-btn" data-action="cancel-auto-retry" style="margin-left: 6px;">Cancel</button></div>` : ''}
        <div class="error-actions">${actionsHtml}</div>
      </div>
    `;

    let countdownTimer = null;
    const stopCountdown = () => {
      if (countdownTimer) {
        clearInterval(countdownTimer);
        countdownTimer = null;
      }
    };

    if (autoSeconds > 0) {
      let remaining = autoSeconds;
      const countdownEl = modelBubble.querySelector('[data-role="rate-countdown"]');
      countdownTimer = setInterval(() => {
        remaining -= 1;
        if (remaining <= 0) {
          stopCountdown();
          if (!isStreaming) {
            streamTurn(userTurn, modelBubble, config.model);
          }
        } else if (countdownEl) {
          countdownEl.innerHTML = `⏳ Auto-retrying in ${remaining}s... <button type="button" class="error-action-btn" data-action="cancel-auto-retry" style="margin-left: 6px;">Cancel</button>`;
          countdownEl.querySelector('[data-action="cancel-auto-retry"]')?.addEventListener('click', () => {
            stopCountdown();
            countdownEl.remove();
          });
        }
      }, 1000);
      modelBubble.querySelector('[data-action="cancel-auto-retry"]')?.addEventListener('click', () => {
        stopCountdown();
        countdownEl?.remove();
      });
    }

    modelBubble.querySelector('[data-action="open-settings"]')?.addEventListener('click', () => {
      stopCountdown();
      if (!requireDrawerAuth()) return;
      brainPanel.classList.remove('active');
      populateSettingsForm();
      setSettingsKeyStatus(isAuthIssue ? 'error' : 'info', errorMessage);
      settingsPanel.classList.add('active');
      if (isRateLimit && inputBackupKeys && vaultStatus.accountMatch) inputBackupKeys.focus();
      else if (vaultStatus.accountMatch) inputApiKey.focus();
    });
    modelBubble.querySelector('[data-action="retry-current"]')?.addEventListener('click', () => {
      stopCountdown();
      streamTurn(userTurn, modelBubble, config.model);
    });
    modelBubble.querySelector('[data-action="retry-flash"]')?.addEventListener('click', () => {
      stopCountdown();
      streamTurn(userTurn, modelBubble, 'gemini-3.8-flash');
    });
    modelBubble.querySelector('[data-action="retry-lite"]')?.addEventListener('click', () => {
      stopCountdown();
      streamTurn(userTurn, modelBubble, 'gemini-3.5-flash-lite');
    });
  }

  const turnPageMeta = new WeakMap();
  const turnErrorFocus = new WeakMap();

  function rollbackUserTurn(userTurn) {
    if (conversationHistory[conversationHistory.length - 1] === userTurn) {
      conversationHistory.pop();
    }
    const meta = turnPageMeta.get(userTurn);
    if (meta && lastInjectedPageKey === meta.pageKey) {
      lastInjectedPageKey = meta.prevPageKey;
    }
  }

  function exportCurrentConversation(latestReply = '', { manual = false } = {}) {
    if (!authState.authenticated || !isExtensionAlive()) return;
    if (!manual && config.autoSaveConversations === false) return;
    if (!Array.isArray(conversationHistory) || conversationHistory.length === 0) return;

    const serializedMessages = conversationHistory
      .map((turn) => {
        const txt = (turn?.parts || [])
          .map((p) => (typeof p?.text === 'string' ? p.text : p?.inlineData ? '[Attached Image]' : ''))
          .filter(Boolean)
          .join('\n')
          .trim();
        return {
          role: turn?.role === 'user' ? 'user' : 'model',
          text: txt
        };
      })
      .filter((m) => m.text);

    if (serializedMessages.length === 0) return;

    try {
      chrome.runtime.sendMessage(
        {
          type: 'SAVE_CONVERSATION_EXPORT',
          conversationId: activeConversationId,
          pageTitle: document.title || 'Webpage',
          pageUrl: window.location.href || '',
          model: config.model,
          subfolder: config.saveSubfolder,
          manualDownload: Boolean(manual),
          latestReply: latestReply || serializedMessages[serializedMessages.length - 1]?.text || '',
          messages: serializedMessages
        },
        (resp) => {
          if (chrome.runtime.lastError || !resp) return;
          if (!resp.ok) {
            if (resp.authRequired) refreshAuthState();
            if (manual && typeof setSettingsKeyStatus === 'function') {
              setSettingsKeyStatus('error', resp.error || 'Could not export conversation.');
            }
            return;
          }
          if (manual) {
            const target = resp.customFolderName
              ? `📁 ${resp.customFolderName}`
              : `~/Downloads/${resp.subfolder || sanitizeSubfolderName(config.saveSubfolder)}/conversations/${resp.conversationFile}`;
            showAutoTypeToast(`✓ Exported conversation to ${target}`);
            if (typeof setSettingsKeyStatus === 'function') {
              setSettingsKeyStatus('ok', `✓ Saved ${resp.conversationFile} (${resp.savedMode || 'saved'})`);
            }
          }
          refreshDrawerFolderStatus();
        }
      );
    } catch {}
  }

  function buildCorrectedBannerHtml(issuesFound, verifierModel) {
    const issues = Array.isArray(issuesFound) ? issuesFound.filter(Boolean).slice(0, 4) : [];
    const listHtml = issues.length > 0
      ? `<ul>${issues.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`
      : '';
    const modelNote = verifierModel ? ` (${escapeHtml(verifierModel)})` : '';
    return `<div class="verify-corrected-banner"><strong>✨ Self-Corrected${modelNote}:</strong> Caught &amp; fixed mistake(s) automatically${listHtml}</div>`;
  }

  function clearVerifyStatusBar(bubble) {
    bubble?.querySelector?.('.verify-status-bar')?.remove?.();
  }

  function setVerifyStatusBar(bubble, kind, text) {
    if (!bubble) return;
    let bar = bubble.querySelector?.('.verify-status-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'verify-status-bar';
      const actionsEl = bubble.querySelector?.('.msg-actions');
      if (typeof bubble.insertBefore === 'function' && actionsEl && actionsEl.parentNode === bubble) {
        bubble.insertBefore(bar, actionsEl);
      } else {
        bubble.appendChild(bar);
      }
    }
    bar.className = `verify-status-bar ${kind || 'pending'}`;
    bar.textContent = text || '';
  }

  function verifyResponseDraft({
    bubble,
    modelTurnRef = null,
    userTurn = null,
    draftText = '',
    usedModel = config.model,
    manual = false,
    focusFeedback = '',
    fallbackBannerHtml = '',
    triggerBtn = null
  }) {
    if (!authState.authenticated || !isExtensionAlive() || !bubble || !draftText) return;

    abortActiveVerification();
    const myEpoch = activeVerificationEpoch;
    const verifyBtn = triggerBtn || bubble.querySelector?.('.msg-verify-btn') || null;
    if (verifyBtn) {
      verifyBtn.disabled = true;
      verifyBtn.textContent = '⏳ Auditing...';
    }
    setVerifyStatusBar(bubble, 'pending', '🔍 Re-verifying answer for mistakes & checking edge cases...');

    let verifyPort;
    try {
      verifyPort = chrome.runtime.connect({ name: 'gemini-stream' });
      activeVerifyPort = verifyPort;
    } catch {
      if (verifyBtn) {
        verifyBtn.disabled = false;
        verifyBtn.textContent = '🔍 Re-verify';
      }
      if (!manual) clearVerifyStatusBar(bubble);
      else setVerifyStatusBar(bubble, 'warning', '⚠️ Could not start re-verification.');
      return;
    }

    let settled = false;
    const resetVerifyBtn = () => {
      if (verifyBtn) {
        verifyBtn.disabled = false;
        verifyBtn.textContent = '🔍 Re-verify';
      }
    };

    verifyPort.onDisconnect.addListener(() => {
      if (activeVerifyPort === verifyPort) activeVerifyPort = null;
      resetVerifyBtn();
      if (!settled && myEpoch === activeVerificationEpoch) {
        if (!manual) {
          clearVerifyStatusBar(bubble);
        } else {
          setVerifyStatusBar(bubble, 'warning', '⚠️ Re-verification disconnected before completion.');
        }
      }
    });

    verifyPort.onMessage.addListener((msg) => {
      if (myEpoch !== activeVerificationEpoch) {
        try { verifyPort.disconnect(); } catch {}
        return;
      }

      if (msg.type === 'VERIFY_STATUS') {
        setVerifyStatusBar(bubble, 'pending', `🔍 ${msg.text}`);
        return;
      }

      if (msg.type !== 'VERIFY_RESULT') return;
      settled = true;
      resetVerifyBtn();
      if (activeVerifyPort === verifyPort) activeVerifyPort = null;
      try { verifyPort.disconnect(); } catch {}

      if (!authState.authenticated || !bubble.parentNode) return;

      if (!msg.ok || msg.verdict === 'SKIPPED') {
        if (manual) {
          setVerifyStatusBar(bubble, 'warning', `⚠️ Re-verify skipped: ${msg.error || 'Try again later.'}`);
        } else {
          clearVerifyStatusBar(bubble);
        }
        return;
      }

      if (msg.verdict === 'CORRECTED' && msg.correctedResponse) {
        const { cleanText, addedItems, forgottenCount } = applyBrainDirectives(msg.correctedResponse);
        const finalCorrected = cleanText || msg.correctedResponse.trim();

        let allAdded = addedItems.slice();
        const guardText =
          msg.mistakeRule ||
          (Array.isArray(msg.issuesFound) && msg.issuesFound[0]
            ? `Avoid repeating: ${msg.issuesFound[0]}`
            : '');
        if (guardText && config.brainEnabled !== false) {
          const gItem = addBrainMemory(guardText, { kind: 'guard' });
          if (gItem && !allAdded.some((x) => x.id === gItem.id)) {
            allAdded.push(gItem);
          }
        }

        if (modelTurnRef && Array.isArray(modelTurnRef.parts)) {
          modelTurnRef.parts = [{ text: finalCorrected }];
        }

        const bannerHtml = buildCorrectedBannerHtml(msg.issuesFound, msg.verifierModel);
        bubble.innerHTML = (fallbackBannerHtml || '') + bannerHtml + renderMarkdown(finalCorrected);
        attachCodeCopyHandlers(bubble);
        renderBrainSavedPills(bubble, allAdded, forgottenCount);
        attachMessageCopyButton(bubble, finalCorrected, {
          userTurn,
          modelTurnRef,
          usedModel: msg.verifierModel || usedModel,
          focusFeedback,
          fallbackBannerHtml
        });
        setVerifyStatusBar(
          bubble,
          'passed',
          `✨ Self-Corrected${msg.verifierModel ? ` (${msg.verifierModel})` : ''}${guardText ? ' · 🛡️ Guard saved' : ''}`
        );
        exportCurrentConversation(finalCorrected);
      } else {
        const verifierNote = msg.verifierModel ? ` (${msg.verifierModel})` : '';
        setVerifyStatusBar(bubble, 'passed', `🛡️ Re-verified${verifierNote} — No errors found ✓`);
      }
    });

    try {
      verifyPort.postMessage({
        type: 'VERIFY_DRAFT',
        draftModel: usedModel || config.model,
        draftText,
        userPrompt: extractUserPromptText(userTurn),
        lastUserParts: userTurn?.parts || [],
        mistakeGuards: config.brainEnabled !== false
          ? brainMemories.filter((m) => m.kind === 'guard').slice(0, 25).map((m) => m.text)
          : [],
        failedAttempts: sessionFailedAttempts.slice(-5),
        focusFeedback: focusFeedback || '',
        autoFallback: config.autoFallback !== false,
        manual: Boolean(manual)
      });
    } catch {
      settled = true;
      resetVerifyBtn();
      if (activeVerifyPort === verifyPort) activeVerifyPort = null;
      if (!manual) clearVerifyStatusBar(bubble);
      else setVerifyStatusBar(bubble, 'warning', '⚠️ Could not dispatch re-verification request.');
    }
  }

  function finalizeModelResponse(bubble, fallbackBannerHtml, rawText, userTurn, emptyMsgHtml, opts = {}) {
    if (rawText) {
      const { cleanText, addedItems, forgottenCount } = applyBrainDirectives(rawText);
      const displayText =
        cleanText || (addedItems.length > 0 || forgottenCount > 0 ? 'Brain memory updated.' : '');
      bubble.innerHTML = (fallbackBannerHtml || '') + renderMarkdown(displayText);
      attachCodeCopyHandlers(bubble);
      renderBrainSavedPills(bubble, addedItems, forgottenCount);
      if (displayText) {
        const modelTurnRef = {
          role: 'model',
          parts: [{ text: displayText }]
        };
        conversationHistory.push(modelTurnRef);
        const focusFeedback = opts.focusFeedback || turnErrorFocus.get(userTurn) || '';
        const usedModel = opts.usedModel || config.model;
        attachMessageCopyButton(bubble, displayText, {
          userTurn,
          modelTurnRef,
          usedModel,
          focusFeedback,
          fallbackBannerHtml
        });
        exportCurrentConversation(displayText);
        if (!opts.stopped && shouldAutoVerify(userTurn, displayText)) {
          verifyResponseDraft({
            bubble,
            modelTurnRef,
            userTurn,
            draftText: displayText,
            usedModel,
            manual: false,
            focusFeedback,
            fallbackBannerHtml
          });
        }
        return;
      }
    }
    rollbackUserTurn(userTurn);
    bubble.innerHTML = emptyMsgHtml;
  }

  function streamTurn(userTurn, modelBubble, modelOverride = null) {
    if (!requireDrawerAuth()) {
      resetStreamingButton();
      return;
    }
    if (!isExtensionAlive()) {
      resetStreamingButton();
      renderReloadInBubble(modelBubble);
      showReloadBanner();
      return;
    }

    abortActiveVerification();

    // Re-apply pageKey if retrying a previously rolled-back turn
    const retryMeta = turnPageMeta.get(userTurn);
    if (retryMeta) {
      lastInjectedPageKey = retryMeta.pageKey;
    }

    // Ensure userTurn is the final item in conversationHistory
    conversationHistory.push(userTurn);

    isStreaming = true;
    btnSendMessage.innerHTML = icons.stop;
    btnSendMessage.classList.add('stop');

    modelBubble.innerHTML = '';
    const cursor = document.createElement('span');
    cursor.className = 'streaming-cursor';
    modelBubble.appendChild(cursor);

    const state = {
      cursor,
      modelBubble,
      accumulatedText: '',
      fallbackBannerHtml: '',
      usedModel: modelOverride || config.model,
      userTurn,
      finished: false
    };
    activeStreamState = state;

    try {
      currentPort = chrome.runtime.connect({ name: 'gemini-stream' });
    } catch {
      cursor.remove();
      rollbackUserTurn(userTurn);
      resetStreamingButton();
      activeStreamState = null;
      currentPort = null;
      renderReloadInBubble(modelBubble);
      showReloadBanner();
      return;
    }

    currentPort.onDisconnect.addListener(() => {
      if (state.finished) return;
      state.finished = true;
      cursor.remove();
      rollbackUserTurn(userTurn);
      resetStreamingButton();
      activeStreamState = null;
      currentPort = null;
      if (!isExtensionAlive()) {
        renderReloadInBubble(modelBubble);
        showReloadBanner();
      } else if (!state.accumulatedText) {
        renderErrorInBubble(modelBubble, 'Connection to background worker closed unexpectedly.', userTurn);
      }
    });

    currentPort.onMessage.addListener((msg) => {
      if (msg.type === 'STATUS') {
        if (!state.accumulatedText) {
          modelBubble.innerHTML = `<span class="status-text-line">${escapeHtml(msg.text)}</span>`;
          modelBubble.appendChild(cursor);
          chatMessages.scrollTop = chatMessages.scrollHeight;
        }
      } else if (msg.type === 'FALLBACK_USED') {
        state.usedModel = msg.toModel || state.usedModel;
        state.fallbackBannerHtml = `<div class="fallback-note">⚡ High demand on <strong>${escapeHtml(msg.fromModel)}</strong> — switched to <strong>${escapeHtml(msg.toModel)}</strong></div>`;
      } else if (msg.type === 'CHUNK') {
        state.accumulatedText += msg.text;
        const visibleStreamText = stripBrainDirectives(state.accumulatedText, { hidePartial: true });
        modelBubble.innerHTML = state.fallbackBannerHtml + renderMarkdown(visibleStreamText);
        modelBubble.appendChild(cursor);
        chatMessages.scrollTop = chatMessages.scrollHeight;
      } else if (msg.type === 'DONE') {
        state.finished = true;
        cursor.remove();
        resetStreamingButton();
        activeStreamState = null;
        if (currentPort) {
          try { currentPort.disconnect(); } catch {}
          currentPort = null;
        }

        finalizeModelResponse(
          modelBubble,
          state.fallbackBannerHtml,
          state.accumulatedText,
          userTurn,
          '<span style="color: #94a3b8; font-style: italic;">No response returned by model.</span>',
          { usedModel: state.usedModel, stopped: false }
        );
      } else if (msg.type === 'ERROR') {
        state.finished = true;
        cursor.remove();
        rollbackUserTurn(userTurn);
        renderErrorInBubble(modelBubble, msg.error, userTurn, msg.status || 0, msg.retryAfterMs || 0);
        if (msg.authRequired || msg.needsBind || msg.needsKey || msg.accountMismatch) {
          refreshAuthState();
        }
        resetStreamingButton();
        activeStreamState = null;
        if (currentPort) {
          try { currentPort.disconnect(); } catch {}
          currentPort = null;
        }
      }
    });

    try {
      currentPort.postMessage({
        type: 'GENERATE',
        model: modelOverride || config.model,
        systemInstruction: buildEffectiveSystemInstruction(userTurn),
        autoFallback: config.autoFallback !== false,
        bypassCooldown: Boolean(modelOverride),
        contents: buildCompactHistoryForApi(conversationHistory)
      });
    } catch {
      state.finished = true;
      cursor.remove();
      rollbackUserTurn(userTurn);
      resetStreamingButton();
      activeStreamState = null;
      currentPort = null;
      renderReloadInBubble(modelBubble);
      showReloadBanner();
    }
  }

  let isPreparingContext = false;

  // Send message and stream Gemini response
  async function handleSendMessage(overridePrompt = null) {
    if (isStreaming) {
      // Act as stop button
      if (activeStreamState) {
        activeStreamState.finished = true;
      }
      if (currentPort) {
        try { currentPort.disconnect(); } catch {}
        currentPort = null;
      }
      if (activeStreamState) {
        activeStreamState.cursor.remove();
        finalizeModelResponse(
          activeStreamState.modelBubble,
          activeStreamState.fallbackBannerHtml,
          activeStreamState.accumulatedText,
          activeStreamState.userTurn,
          '<span style="color: #94a3b8; font-style: italic;">Generation stopped.</span>',
          { usedModel: activeStreamState.usedModel, stopped: true }
        );
        activeStreamState = null;
      }
      resetStreamingButton();
      return;
    }

    if (isPreparingContext) return;
    if (!requireDrawerAuth()) return;

    const rawPromptText = (overridePrompt !== null ? String(overridePrompt) : chatTextarea.value).trim();
    if (!rawPromptText && pendingImages.length === 0) return;

    // Local Brain commands (available directly without needing an API round-trip)
    if (
      overridePrompt === null &&
      !attachedContext &&
      pendingImages.length === 0 &&
      rawPromptText.startsWith('/')
    ) {
      if (/^\/brain$/i.test(rawPromptText)) {
        chatTextarea.value = '';
        chatTextarea.style.height = 'auto';
        settingsPanel.classList.remove('active');
        renderBrainList();
        brainPanel.classList.add('active');
        return;
      }

      const rememberMatch = /^\/remember(?:\s+([\s\S]+))?$/i.exec(rawPromptText);
      if (rememberMatch) {
        const fact = (rememberMatch[1] || '').trim();
        chatTextarea.value = '';
        chatTextarea.style.height = 'auto';
        appendMessage('user', rawPromptText);
        if (!fact) {
          appendMessage('model', 'Usage: `/remember <fact or preference to save>`');
          return;
        }
        const added = addBrainMemory(fact, { kind: 'memory' });
        const disabledNote =
          config.brainEnabled === false ? ' _(Note: Brain memory is currently disabled in Settings.)_' : '';
        const replyBubble = appendMessage(
          'model',
          added
            ? `Saved to Brain memory: "${added.text}"${disabledNote}`
            : `That memory is already saved in Brain.${disabledNote}`
        );
        if (added) {
          renderBrainSavedPills(replyBubble, [added], 0);
        }
        return;
      }

      const guardMatch = /^\/guard(?:\s+([\s\S]+))?$/i.exec(rawPromptText);
      if (guardMatch) {
        const rule = (guardMatch[1] || '').trim();
        chatTextarea.value = '';
        chatTextarea.style.height = 'auto';
        appendMessage('user', rawPromptText);
        if (!rule) {
          appendMessage('model', 'Usage: `/guard <mistake to avoid -> verified working fix>`');
          return;
        }
        const added = addBrainMemory(rule, { kind: 'guard' });
        const disabledNote =
          config.brainEnabled === false ? ' _(Note: Brain memory is currently disabled in Settings.)_' : '';
        const replyBubble = appendMessage(
          'model',
          added
            ? `Saved permanent Mistake Guard: "${added.text}"${disabledNote}`
            : `That Mistake Guard rule is already saved.${disabledNote}`
        );
        if (added) {
          renderBrainSavedPills(replyBubble, [added], 0);
        }
        return;
      }

      const forgetMatch = /^\/forget(?:\s+([\s\S]+))?$/i.exec(rawPromptText);
      if (forgetMatch) {
        const keyword = (forgetMatch[1] || '').trim();
        chatTextarea.value = '';
        chatTextarea.style.height = 'auto';
        appendMessage('user', rawPromptText);
        if (!keyword) {
          appendMessage('model', 'Usage: `/forget <keyword or phrase to remove>`');
          return;
        }
        const removed = forgetBrainByKeyword(keyword);
        const replyBubble = appendMessage(
          'model',
          removed > 0
            ? `Forgot ${removed} matching ${removed === 1 ? 'memory' : 'memories'} for "${keyword}".`
            : `No saved memories matched "${keyword}".`
        );
        if (removed > 0) {
          renderBrainSavedPills(replyBubble, [], removed);
        }
        return;
      }
    }

    if (!vaultStatus.accountMatch || !vaultStatus.hasKey) {
      openDrawer();
      configBanner.classList.add('active');
      populateSettingsForm();
      settingsPanel.classList.add('active');
      if (vaultStatus.accountMatch) {
        inputApiKey.focus();
      }
      return;
    }

    const promptText = rawPromptText || 'Please analyze the attached image(s).';
    const sentImages = pendingImages.slice();

    let activeCtx = attachedContext;
    const prevPageKey = lastInjectedPageKey;
    let appliedPageKey = null;

    // Auto-read active tab content when enabled and no explicit attachment or image is queued
    if (!activeCtx && sentImages.length === 0 && config.autoReadPage !== false) {
      isPreparingContext = true;
      try {
        const pageData = extractPageContent();
        const pageKey = `${pageData.url}::${pageData.rawTextLength}`;
        if (lastInjectedPageKey !== pageKey) {
          let image = null;
          if (pageData.rawTextLength < 50) {
            image = await captureScreenForTab();
          }
          activeCtx = {
            type: 'page',
            title: pageData.title,
            url: pageData.url,
            rawTextLength: pageData.rawTextLength,
            text: pageData.formatted,
            image
          };
          appliedPageKey = pageKey;
          lastInjectedPageKey = pageKey;
        }
      } finally {
        isPreparingContext = false;
      }
    } else if (activeCtx?.type === 'page' && activeCtx.url !== undefined) {
      appliedPageKey = `${activeCtx.url}::${activeCtx.rawTextLength ?? activeCtx.text.length}`;
      lastInjectedPageKey = appliedPageKey;
    }

    // Build context payload
    let fullUserContent = promptText;
    let contextTitle = null;

    if (activeCtx) {
      contextTitle = activeCtx.image && (activeCtx.rawTextLength || 0) < 50
        ? `📷 ${activeCtx.title}`
        : activeCtx.title;
      fullUserContent = `[Attached Context: ${activeCtx.title}]\n${activeCtx.text}\n\n[User Request]:\n${promptText}`;
    }

    const parts = [];
    if (activeCtx?.image?.data) {
      parts.push({
        inlineData: {
          mimeType: activeCtx.image.mimeType || 'image/jpeg',
          data: activeCtx.image.data
        }
      });
    }
    sentImages.forEach((img) => {
      if (img?.data) {
        parts.push({
          inlineData: {
            mimeType: img.mimeType || 'image/png',
            data: img.data
          }
        });
      }
    });
    parts.push({ text: fullUserContent });

    const userTurn = {
      role: 'user',
      parts
    };
    if (appliedPageKey) {
      turnPageMeta.set(userTurn, { pageKey: appliedPageKey, prevPageKey });
    }

    if (isUserReportingError(rawPromptText) && conversationHistory.length > 0) {
      let prevModelText = '';
      for (let i = conversationHistory.length - 1; i >= 0; i--) {
        if (conversationHistory[i]?.role === 'model') {
          prevModelText = (conversationHistory[i].parts || [])
            .map((p) => (typeof p?.text === 'string' ? p.text : ''))
            .join('\n')
            .trim();
          break;
        }
      }
      if (prevModelText) {
        sessionFailedAttempts.push({
          errorReport: rawPromptText.slice(0, 600),
          badSnippet: prevModelText.slice(0, 600),
          at: Date.now()
        });
        if (sessionFailedAttempts.length > 6) {
          sessionFailedAttempts = sessionFailedAttempts.slice(-6);
        }
        turnErrorFocus.set(userTurn, rawPromptText.slice(0, 600));
      }
    }

    // Append user message to UI
    appendMessage('user', promptText, contextTitle, sentImages);

    // Clear textarea & reset attachments
    chatTextarea.value = '';
    chatTextarea.style.height = 'auto';
    setAttachedContext(null);
    clearPendingImages();

    const modelBubble = appendMessage('model', '');
    streamTurn(userTurn, modelBubble);
  }

  btnSendMessage.addEventListener('click', () => handleSendMessage());

  // Textarea auto-resize & rock-solid Enter-to-send submission (Shift+Enter inserts newline)
  const handledEnterEvents = typeof WeakSet === 'function' ? new WeakSet() : null;
  let lastEnterSubmitAt = 0;
  let lastTextareaShiftDown = false;

  function isEnterSubmitShortcut(e) {
    if (!e || e.repeat) return false;
    if (e.isComposing || e.keyCode === 229) return false;
    const isEnterKey =
      e.key === 'Enter' ||
      e.code === 'Enter' ||
      e.code === 'NumpadEnter' ||
      e.keyCode === 13 ||
      e.which === 13;
    if (!isEnterKey) return false;
    if (e.shiftKey || e.altKey) return false;
    return true;
  }

  function isEventTargetingEl(e, targetEl) {
    if (!e || !targetEl) return false;
    if (e.target === targetEl) return true;
    if (typeof e.composedPath === 'function') {
      const path = e.composedPath();
      if (Array.isArray(path) && path.includes(targetEl)) return true;
    }
    return false;
  }

  function handleChatTextareaEnter(e) {
    lastTextareaShiftDown = Boolean(e?.shiftKey);
    if (!isEnterSubmitShortcut(e)) return false;
    if (handledEnterEvents?.has(e)) return true;
    handledEnterEvents?.add(e);

    e.preventDefault?.();
    e.stopPropagation?.();
    if (typeof e.stopImmediatePropagation === 'function') {
      e.stopImmediatePropagation();
    }

    const now = Date.now();
    if (now - lastEnterSubmitAt < 40) return true;
    lastEnterSubmitAt = now;

    if (!isStreaming) {
      handleSendMessage();
    }
    return true;
  }

  chatTextarea.addEventListener('input', () => {
    chatTextarea.style.height = 'auto';
    chatTextarea.style.height = Math.min(chatTextarea.scrollHeight, 120) + 'px';
  });

  chatTextarea.addEventListener('keydown', handleChatTextareaEnter, true);

  chatTextarea.addEventListener(
    'keypress',
    (e) => {
      if (isEnterSubmitShortcut(e) && Date.now() - lastEnterSubmitAt >= 40) {
        handleChatTextareaEnter(e);
      }
    },
    true
  );

  chatTextarea.addEventListener(
    'beforeinput',
    (e) => {
      if (
        (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') &&
        !lastTextareaShiftDown &&
        Date.now() - lastEnterSubmitAt >= 80
      ) {
        e.preventDefault?.();
        e.stopPropagation?.();
        lastEnterSubmitAt = Date.now();
        if (!isStreaming) {
          handleSendMessage();
        }
      }
    },
    true
  );

  // Stop keyboard events inside copilot from triggering host page shortcuts
  drawer.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen) {
      e.preventDefault();
      e.stopPropagation();
      if (settingsPanel.classList.contains('active')) {
        settingsPanel.classList.remove('active');
      } else if (brainPanel.classList.contains('active')) {
        brainPanel.classList.remove('active');
      } else {
        closeDrawer();
      }
      return;
    }
    e.stopPropagation();
  });

  async function triggerQuickPagePrompt(prompt) {
    if (!requireDrawerAuth()) return;
    if (isStreaming || isPreparingContext) return;
    isPreparingContext = true;
    try {
      const ctx = await preparePageContext({ forceScreenshot: false });
      setAttachedContext(ctx);
    } finally {
      isPreparingContext = false;
    }
    handleSendMessage(prompt);
  }

  // Quick Action Chips
  chipSummarize.addEventListener('click', () => {
    triggerQuickPagePrompt('Please summarize this webpage in a concise and well-structured format with bullet points.');
  });

  chipKeypoints.addEventListener('click', () => {
    triggerQuickPagePrompt('Extract the key takeaways, main arguments, and actionable insights from this page.');
  });

  chipExplain.addEventListener('click', () => {
    triggerQuickPagePrompt('Explain the core concept or topic of this page in simple terms, as if explaining to a beginner.');
  });

  // Drag-to-resize drawer width
  let isResizing = false;
  let startX, startWidth;

  resizeHandle.addEventListener('mousedown', (e) => {
    isResizing = true;
    startX = e.clientX;
    startWidth = parseInt(getComputedStyle(drawer).width, 10);
    resizeHandle.classList.add('active');
    document.body.style.userSelect = 'none';
  });

  function onWindowMouseMove(e) {
    if (!isResizing) return;
    const dx = startX - e.clientX;
    const newWidth = Math.max(340, Math.min(window.innerWidth * 0.9, startWidth + dx));
    drawer.style.width = `${newWidth}px`;
  }

  function onWindowMouseUp() {
    if (isResizing) {
      isResizing = false;
      resizeHandle.classList.remove('active');
      document.body.style.userSelect = '';
      const finalWidth = parseInt(drawer.style.width, 10);
      if (Number.isFinite(finalWidth) && finalWidth >= 340 && isExtensionAlive()) {
        try {
          chrome.storage.local?.set?.({ drawerWidth: finalWidth });
        } catch {}
      }
    }
  }

  window.addEventListener('mousemove', onWindowMouseMove);
  window.addEventListener('mouseup', onWindowMouseUp);

  // Text selection floating trigger
  let lastSelectionText = '';

  function onDocMouseUp(e) {
    if (!config.showSelectionTooltip) return;

    // Ignore clicks inside our own shadow DOM
    if (e.composedPath().includes(host)) return;

    setTimeout(() => {
      const selection = window.getSelection();
      const text = selection?.toString()?.trim();

      if (text && text.length >= 3 && text.length <= 4000) {
        lastSelectionText = text;
        const range = selection.getRangeAt(0);
        const rect = range.getBoundingClientRect();

        // Position tooltip nicely above selection
        const top = Math.max(10, rect.top - 40);
        const left = Math.min(window.innerWidth - 160, Math.max(10, rect.left + rect.width / 2 - 60));

        selectionTooltip.style.top = `${top}px`;
        selectionTooltip.style.left = `${left}px`;
        selectionTooltip.style.display = 'flex';
      } else {
        selectionTooltip.style.display = 'none';
      }
    }, 50);
  }

  function onDocMouseDown(e) {
    if (e.composedPath().includes(host)) return;
    selectionTooltip.style.display = 'none';
  }

  document.addEventListener('mouseup', onDocMouseUp);
  document.addEventListener('mousedown', onDocMouseDown);

  selectionTooltip.addEventListener('click', () => {
    selectionTooltip.style.display = 'none';
    if (!requireDrawerAuth()) return;
    openDrawer();
    setAttachedContext({
      type: 'selection',
      title: 'Selected Text',
      text: lastSelectionText
    });
    chatTextarea.placeholder = 'Ask about selected text... (or press Enter)';
    chatTextarea.focus();
  });

  // Reliable Toggle Shortcut (Command+A on macOS, Alt+A on Linux/Windows)
  let lastToggleTime = 0;
  let lastToggleSource = '';

  function triggerToggle(source) {
    const now = Date.now();
    if (lastToggleSource && lastToggleSource !== source && now - lastToggleTime < 200) {
      return;
    }
    lastToggleTime = now;
    lastToggleSource = source;
    toggleDrawer();
  }

  function isToggleShortcut(e) {
    if (!e || e.repeat) return false;
    const isKeyA = e.code === 'KeyA' || (e.key && e.key.toLowerCase() === 'a');
    if (!isKeyA) return false;
    if (IS_MAC) {
      return Boolean(e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey);
    }
    return Boolean(e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey);
  }

  function onWindowKeyDown(e) {
    if (
      isOpen &&
      (isEventTargetingEl(e, chatTextarea) || shadow?.activeElement === chatTextarea) &&
      handleChatTextareaEnter(e)
    ) {
      return;
    }

    if (!isToggleShortcut(e)) return;

    e.preventDefault();
    e.stopPropagation();
    if (typeof e.stopImmediatePropagation === 'function') {
      e.stopImmediatePropagation();
    }

    if (!isExtensionAlive()) {
      openDrawer();
      return;
    }

    triggerToggle('keydown');
  }

  window.addEventListener('keydown', onWindowKeyDown, true);

  function destroyInstance() {
    window.removeEventListener('keydown', onWindowKeyDown, true);
    window.removeEventListener('mousemove', onWindowMouseMove);
    window.removeEventListener('mouseup', onWindowMouseUp);
    document.removeEventListener('mouseup', onDocMouseUp);
    document.removeEventListener('mousedown', onDocMouseDown);
    try {
      chrome.storage.onChanged.removeListener(onStorageChanged);
    } catch {}
    if (currentPort) {
      try { currentPort.disconnect(); } catch {}
      currentPort = null;
    }
    host.remove();
    if (window.__antigravity_copilot_instance__?.host === host) {
      delete window.__antigravity_copilot_instance__;
    }
  }

  window.__antigravity_copilot_instance__ = {
    host,
    isAlive: isExtensionAlive,
    destroy: destroyInstance
  };

  // Listen for messages from background (e.g. keyboard shortcuts, context menus)
  if (isExtensionAlive()) {
    try {
      chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        if (message.action === 'TOGGLE_OVERLAY') {
          triggerToggle(message.source || 'message');
          sendResponse({ ok: true });
        } else if (message.action === 'TRIGGER_ACTION') {
          openDrawer();
          if (!authState.authenticated) {
            sendResponse({ ok: false, authRequired: true });
            return;
          }
          if (isStreaming || isPreparingContext) {
            sendResponse({ ok: false, busy: true });
            return;
          }
          if (message.subAction === 'SUMMARIZE') {
            triggerQuickPagePrompt('Summarize this page clearly with main takeaways.');
          } else if (message.subAction === 'EXPLAIN_SELECTION' && message.selectionText) {
            setAttachedContext({
              type: 'selection',
              title: 'Selected Text',
              text: message.selectionText
            });
            handleSendMessage('Explain this excerpt and provide clear context.');
          }
          sendResponse({ ok: true });
        }
      });
    } catch {}
  }

})();
