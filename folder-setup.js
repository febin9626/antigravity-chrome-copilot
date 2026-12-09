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

async function writeHandleFile(dirHandle, subDir, filename, content) {
  const targetDir = subDir ? await dirHandle.getDirectoryHandle(subDir, { create: true }) : dirHandle;
  const fileHandle = await targetDir.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(content);
  await writable.close();
}

async function seedCustomDirectory(dirHandle) {
  await dirHandle.getDirectoryHandle('conversations', { create: true });
  await writeHandleFile(dirHandle, 'autotype', 'autotype.sh', buildAutotypeShellScript());
}

async function syncArchiveToDirectory(dirHandle) {
  const archiveResp = await new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ type: 'GET_ARCHIVED_CONVERSATIONS' }, (resp) => {
        resolve(resp || null);
      });
    } catch {
      resolve(null);
    }
  });
  if (!archiveResp?.ok) return 0;

  let count = 0;
  const convs = Array.isArray(archiveResp.conversations) ? archiveResp.conversations : [];
  for (const c of convs) {
    if (!c?.fileBase) continue;
    if (c.mdText) await writeHandleFile(dirHandle, 'conversations', `${c.fileBase}.md`, c.mdText);
    if (c.jsonPayload) await writeHandleFile(dirHandle, 'conversations', `${c.fileBase}.json`, c.jsonPayload);
    count += 1;
  }
  const auto = archiveResp.latestAutotype || {};
  if (auto.latestResponse) await writeHandleFile(dirHandle, 'autotype', 'latest-response.txt', auto.latestResponse);
  if (auto.latestCode) await writeHandleFile(dirHandle, 'autotype', 'latest-code.txt', auto.latestCode);
  return count;
}

document.addEventListener('DOMContentLoaded', async () => {
  const authGateBox = document.getElementById('auth-gate-box');
  const setupWorkspace = document.getElementById('setup-workspace');
  const defaultStatus = document.getElementById('default-folder-status');
  const customStatus = document.getElementById('custom-folder-status');
  const btnPick = document.getElementById('btn-pick-custom-folder');
  const btnSync = document.getElementById('btn-sync-custom-folder');
  const btnClear = document.getElementById('btn-clear-custom-folder');
  const cmdPreview = document.getElementById('konsole-cmd-preview');
  const btnCopyCmd = document.getElementById('btn-copy-folder-cmd');
  const toastEl = document.getElementById('folder-toast');

  function showToast(msg) {
    toastEl.textContent = msg;
    setTimeout(() => {
      if (toastEl.textContent === msg) toastEl.textContent = '';
    }, 3500);
  }

  async function refreshCustomStatus() {
    const handle = await readSavedFolderHandle();
    if (!handle) {
      customStatus.textContent = 'No custom Linux folder linked yet. Click below to pick or create a separate folder anywhere on your system (zero Chrome download popups).';
      if (btnSync) btnSync.style.display = 'none';
      btnClear.style.display = 'none';
      return;
    }
    const perm = typeof handle.queryPermission === 'function'
      ? await handle.queryPermission({ mode: 'readwrite' })
      : 'prompt';
    customStatus.innerHTML = perm === 'granted'
      ? `✓ Custom folder linked: <strong>${handle.name}</strong> (conversations/ &amp; autotype/ synced silently with zero popups)`
      : `Linked folder: <strong>${handle.name}</strong> (click Pick Folder or Sync Saved Chats Now to grant write permission)`;
    if (btnSync) btnSync.style.display = 'inline-block';
    btnClear.style.display = 'inline-block';
    if (cmdPreview && handle.name) {
      cmdPreview.textContent = `bash ~/${handle.name}/autotype/autotype.sh code`;
    }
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
    defaultStatus.innerHTML = `Silent encrypted archive active (<strong>${sub}</strong>) — chatting never triggers Chrome download popups.`;
    cmdPreview.textContent = resp.customFolderName
      ? `bash ~/${resp.customFolderName}/autotype/autotype.sh code`
      : `bash ~/Downloads/${sub}/autotype/autotype.sh code`;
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
      const syncedCount = await syncArchiveToDirectory(handle);
      await saveFolderHandle(handle);
      chrome.runtime.sendMessage({ type: 'SET_CUSTOM_FOLDER_META', folderName: handle.name });
      await refreshCustomStatus();
      showToast(`✓ Linked "${handle.name}" & synced ${syncedCount} conversation(s) + autotype/ silently!`);
    } catch (err) {
      if (err?.name !== 'AbortError') {
        showToast(`Could not link folder: ${err?.message || 'Error'}`);
      }
    }
  });

  btnSync?.addEventListener('click', async () => {
    const handle = await readSavedFolderHandle();
    if (!handle) return;
    try {
      const perm = typeof handle.requestPermission === 'function'
        ? await handle.requestPermission({ mode: 'readwrite' })
        : 'granted';
      if (perm !== 'granted') {
        showToast('Write permission denied.');
        return;
      }
      await seedCustomDirectory(handle);
      const syncedCount = await syncArchiveToDirectory(handle);
      await refreshCustomStatus();
      showToast(`✓ Synced ${syncedCount} conversation(s) & AutoType files into "${handle.name}"!`);
    } catch (err) {
      showToast(`Sync failed: ${err?.message || 'Error'}`);
    }
  });

  btnClear.addEventListener('click', async () => {
    await deleteFolderHandle();
    chrome.runtime.sendMessage({ type: 'SET_CUSTOM_FOLDER_META', folderName: '' });
    await refreshCustomStatus();
    showToast('Custom folder unlinked (silent internal archive remains active).');
  });

  btnCopyCmd.addEventListener('click', () => {
    navigator.clipboard?.writeText(cmdPreview.textContent || '').then(() => {
      showToast('✓ Konsole AutoType folder command copied!');
    }).catch(() => {});
  });
});
