const FOLDER_IDB_NAME = 'antigravity_folder_vault_v1';
const FOLDER_IDB_STORE = 'handles';
const FOLDER_IDB_RECORD = 'custom_dir_handle';

function openFolderIdb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(FOLDER_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(FOLDER_IDB_STORE)) {
        db.createObjectStore(FOLDER_IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open folder storage DB.'));
  });
}

async function readSavedFolderHandle() {
  const db = await openFolderIdb();
  try {
    return await new Promise((resolve) => {
      const tx = db.transaction(FOLDER_IDB_STORE, 'readonly');
      const req = tx.objectStore(FOLDER_IDB_STORE).get(FOLDER_IDB_RECORD);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } finally {
    try { db.close(); } catch {}
  }
}

async function saveFolderHandle(handle) {
  const db = await openFolderIdb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(FOLDER_IDB_STORE, 'readwrite');
      const req = tx.objectStore(FOLDER_IDB_STORE).put(handle, FOLDER_IDB_RECORD);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error || new Error('Failed to store folder handle.'));
    });
  } finally {
    try { db.close(); } catch {}
  }
}

async function deleteFolderHandle() {
  const db = await openFolderIdb();
  try {
    await new Promise((resolve) => {
      const tx = db.transaction(FOLDER_IDB_STORE, 'readwrite');
      const req = tx.objectStore(FOLDER_IDB_STORE).delete(FOLDER_IDB_RECORD);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    });
  } finally {
    try { db.close(); } catch {}
  }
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
    'if ! command -v xdotool >/dev/null 2>&1; then',
    '  echo "xdotool is required. Install with: sudo apt install xdotool" >&2',
    '  exit 1',
    'fi',
    'echo "Click inside the paste-blocked website field now..."',
    'for i in 5 4 3 2 1; do',
    '  printf "\\rTyping %s in %ss... " "$(basename "$SRC_FILE")" "$i"',
    '  sleep 1',
    'done',
    'echo "Go!"',
    'xdotool type --clearmodifiers --delay "${AUTOTYPE_DELAY:-12}" --file "$SRC_FILE"',
    'echo "Finished AutoType!"',
    ''
  ].join('\n');
}

async function seedCustomDirectory(dirHandle) {
  await dirHandle.getDirectoryHandle('conversations', { create: true });
  const autoDir = await dirHandle.getDirectoryHandle('autotype', { create: true });
  const scriptFile = await autoDir.getFileHandle('autotype.sh', { create: true });
  const writable = await scriptFile.createWritable();
  await writable.write(buildAutotypeShellScript());
  await writable.close();
}

document.addEventListener('DOMContentLoaded', async () => {
  const authGateBox = document.getElementById('auth-gate-box');
  const setupWorkspace = document.getElementById('setup-workspace');
  const defaultStatus = document.getElementById('default-folder-status');
  const customStatus = document.getElementById('custom-folder-status');
  const btnPick = document.getElementById('btn-pick-custom-folder');
  const btnClear = document.getElementById('btn-clear-custom-folder');
  const cmdPreview = document.getElementById('konsole-cmd-preview');
  const btnCopyCmd = document.getElementById('btn-copy-folder-cmd');
  const toastEl = document.getElementById('folder-toast');

  function showToast(msg) {
    toastEl.textContent = msg;
    setTimeout(() => {
      if (toastEl.textContent === msg) toastEl.textContent = '';
    }, 3000);
  }

  async function refreshCustomStatus() {
    const handle = await readSavedFolderHandle();
    if (!handle) {
      customStatus.textContent = 'No custom Linux folder linked yet. Click below to pick or create a separate folder anywhere on your system.';
      btnClear.style.display = 'none';
      return;
    }
    const perm = typeof handle.queryPermission === 'function'
      ? await handle.queryPermission({ mode: 'readwrite' })
      : 'prompt';
    customStatus.innerHTML = perm === 'granted'
      ? `✓ Custom folder linked: <strong>${handle.name}</strong> (conversations/ &amp; autotype/ synced automatically)`
      : `Linked folder: <strong>${handle.name}</strong> (click Pick Folder again to re-grant write permission)`;
    btnClear.style.display = 'inline-block';
  }

  chrome.runtime.sendMessage({ type: 'GET_FOLDER_STATUS' }, async (resp) => {
    if (chrome.runtime.lastError || !resp?.ok || !resp.authenticated) {
      authGateBox.style.display = 'block';
      setupWorkspace.style.display = 'none';
      return;
    }

    authGateBox.style.display = 'none';
    setupWorkspace.style.display = 'flex';
    const sub = resp.subfolder || 'Antigravity-Copilot';
    defaultStatus.innerHTML = `Conversations &amp; AutoType files automatically save to:<br><strong>~/Downloads/${sub}/</strong>`;
    cmdPreview.textContent = `bash ~/Downloads/${sub}/autotype/autotype.sh code`;
    await refreshCustomStatus();
  });

  btnPick.addEventListener('click', async () => {
    if (typeof window.showDirectoryPicker !== 'function') {
      showToast('File System Access directory picker is unsupported in this browser version.');
      return;
    }
    try {
      const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
      const perm = await handle.requestPermission({ mode: 'readwrite' });
      if (perm !== 'granted') {
        showToast('Write permission was not granted for that folder.');
        return;
      }
      await seedCustomDirectory(handle);
      await saveFolderHandle(handle);
      chrome.runtime.sendMessage({ type: 'SET_CUSTOM_FOLDER_META', folderName: handle.name });
      await refreshCustomStatus();
      showToast(`✓ Linked custom folder "${handle.name}" with conversations/ and autotype/!`);
    } catch (err) {
      if (err?.name !== 'AbortError') {
        showToast(`Could not link folder: ${err?.message || 'Error'}`);
      }
    }
  });

  btnClear.addEventListener('click', async () => {
    await deleteFolderHandle();
    chrome.runtime.sendMessage({ type: 'SET_CUSTOM_FOLDER_META', folderName: '' });
    await refreshCustomStatus();
    showToast('Custom folder unlinked (Downloads/Antigravity-Copilot remains active).');
  });

  btnCopyCmd.addEventListener('click', () => {
    navigator.clipboard?.writeText(cmdPreview.textContent || '').then(() => {
      showToast('✓ Konsole AutoType folder command copied!');
    }).catch(() => {});
  });
});
