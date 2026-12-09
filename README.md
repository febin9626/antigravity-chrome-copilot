# Antigravity On-Screen Copilot (Chrome Extension)

An on-screen AI assistant extension for Google Chrome inspired by the Claude extension cover-up overlay. It allows you to chat, ask questions, explain highlighted text, and summarize entire web pages right inside your active tab without ever having to switch tabs.

---

## ✨ Features

- **In-Tab Slide-Over Drawer (Cover-Up UX)**: Slides smoothly from the right side of any webpage when triggered, floating directly over your current tab.
- **Shadow DOM Encapsulation**: 100% isolated inside a Shadow Root so host website CSS (Tailwind, resets, Bootstrap) can never distort or conflict with the assistant.
- **Drag-to-Resize (Persisted)**: Drag the left border of the drawer to resize between 340px and 90% screen width (saved across pages).
- **Copy & Paste / Drag-and-Drop Images**: Paste screenshots or copied images directly into the chat input (`Ctrl+V` / `Cmd+V`), drag and drop image files onto the input box, or pick local images via the toolbar button (up to 5 images per message, with thumbnail preview/remove and automatic oversized-image downscaling).
- **Persistent Per-User Encrypted Brain Memory**: Save durable facts, preferences, and custom instructions across tabs and restarts, isolated and AES-GCM encrypted per authenticated Gmail account. Manage entries in the Brain slide-over panel, use `/remember <fact>`, `/forget <keyword>`, or `/brain`, or ask Antigravity in conversation to remember/forget something (with inline Undo pills).
- **Deep Active-Tab Reading + Vision Screen Fallback**: Live recursive DOM walker traverses standard pages, open Shadow DOM, same-origin `<iframe>`s, and form/editor inputs; automatically reads the active tab on chat (toggleable via footer pill) and falls back to `chrome.tabs.captureVisibleTab` screen capture for canvas/PDF/image tabs (plus manual 📷 Capture Screen button).
- **Indian University Textbook Math Typesetting**: Structures math/engineering/physics answers in step-by-step exam style (Given, To Find/Prove, Formula, Steps with `∵`/`∴`/`⇒`, Answer) and renders matrices, determinants, stacked fractions, square roots, subscripts/superscripts, and math symbols visually without raw LaTeX or computer syntax.
- **Full-Project Gmail Authentication & Write-Only 5-Protocol Vault**: Every surface (extension popup, floating drawer, page extraction, screenshot capture, Brain memory, settings, and Gemini requests) is gated behind Gmail authentication using Chrome's native `chrome.identity` session (`identity` + `identity.email`) with live `onSignInChanged` enforcement and a salted PBKDF2-SHA256 Gmail + PIN fallback when Chrome isn't profile-signed-in. Once signed in, the 5-Protocol Cryptographic Vault automatically binds to your Gmail account, clears API key inputs on save, never displays saved keys again, never exposes secrets to host-page content scripts, and seals keys inside `background.js` using a non-extractable IndexedDB AES-256-GCM master key, PBKDF2-SHA256 identity derivation, dual-layer AAD encryption, HMAC-SHA256 integrity checks, and header-only transport (`x-goog-api-key`).
- **Rate-Limit Recovery (`429`) & High-Demand Bypass (`503`)**: Rotates sequentially across healthy Gemini model buckets on `429` without bursting RPM, honors server `Retry-After` delays with bounded auto-wait countdowns, condenses older webpage dumps & images to protect TPM quota, rotates across optional backup project API keys, and races top healthy models cleanly on `503`.
- **Two-Pass Auto-Reverify, Self-Correction & Non-Repeat Mistake Guards**: Every substantive answer is automatically audited by a peer Critic verification pass (`VERIFY_DRAFT`) before you rely on it (plus one-click **🔍 Re-verify** per reply). Caught math, code, syntax, or logic flaws are auto-corrected in place (updating chat history and saved conversation/AutoType files) while saving a permanent encrypted **🛡️ Mistake Guard** (`/guard ...` or automatic) in your Gmail Brain Vault. Multi-turn payload errors (`400` role alternation/context overflow), empty zero-token streams, and transient network drops also self-heal automatically, and reported errors/tracebacks are blocked from repeating in the same conversation or across future tabs.
- **Selection Tooltip ("Ask Antigravity")**: Highlight any text on any page to pop up an instant action tooltip.
- **Real-Time Streaming Output & Copy**: Streams responses token-by-token via Gemini SSE, ignores internal thought tokens (`part.thought`), and provides per-code-block and full-answer copy buttons.
- **Konsole/Terminal AutoType (On-Demand Only for Paste-Blocked Sites)**: Antigravity keeps normal answers clean and only outputs Konsole `xdotool` commands when you explicitly ask for AutoType in chat, or when you click **⌨️ AutoType** on a code block / **⌨️ Konsole AutoType** on a reply (generating a safe single-line base64 `xdotool type --clearmodifiers --delay 12 --file -` command + `autotype/autotype.sh`).
- **Press `Enter` to Send (`Shift+Enter` for New Line)**: Capture-phase keyboard handling submits messages reliably with `Enter` / `NumpadEnter` even on websites that intercept keyboard events.
- **Dedicated System Folder Conversation & AutoType Storage**: Automatically exports every completed conversation (`conversations/<id>_<slug>.md` and `.json`) and the latest AutoType payloads (`autotype/latest-response.txt`, `autotype/latest-code.txt`, `autotype/autotype.sh`) into `~/Downloads/Antigravity-Copilot/` (customizable subfolder), with an optional `folder-setup.html` File System Access API picker (`📁 Pick Custom System Folder`) for syncing directly to any chosen Linux folder.
- **Cross-Platform Shortcut (`Command + A` on macOS / `Alt + A` on Linux & Windows)**: Wired via both Chrome `commands` (`"mac": "Command+A"`, `"default": "Alt+A"`) and an in-tab capture-phase listener with automatic re-injection into open tabs on reload and graceful `Refresh Tab` recovery.
- **Latest Gemini Model Generation**: Full support for next-gen models:
  - **Gemini 4 Hydrogen** (`gemini-4-hydrogen`): Flagship daily driver with 1M unified context and fast agentic execution.
  - **Gemini 4 Neon** (`gemini-4-neon`): Frontier-level reasoning and complex problem solving.
  - **Gemini 4 Carbon** (`gemini-4-carbon`): Maximum reasoning depth for intensive analytical tasks.
  - **Gemini 4 Argon** (`gemini-4-argon`): Efficient interactive response loops.
  - **Gemini 3.8 Flash** (`gemini-3.8-flash`): High-speed, high-efficiency workhorse.
  - **Gemini 3.6 Flash** (`gemini-3.6-flash`): Fast general-purpose model with independent rate-limit quota.
  - **Gemini 3.5 Flash-Lite** / **3.1 Flash-Lite** (`gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`): High-throughput, lowest-latency models.
  - **Gemini 3.1 Pro Preview** (`gemini-3.1-pro-preview`): Advanced multi-step reasoning.
  - **Custom Model ID**: Ability to input any custom or preview model string without modifying code.
- **Clean Parameter Architecture**: Deprecated parameters (`temperature`, `top_p`, `top_k`) have been removed in accordance with Gemini 4 and 3.8 API specifications, and max output window is configured for 32k+ tokens.

---

## 📁 Project Structure

```
antigravity-chrome-copilot/
├── manifest.json         # Manifest V3 configuration & permissions
├── background.js        # Background service worker (SSE streaming, context menus, shortcuts)
├── content.js           # Content script with Shadow DOM overlay drawer, FAB & tooltip
├── overlay.css          # Reference stylesheet
├── popup/
│   ├── popup.html       # Toolbar popup UI
│   ├── popup.css        # Toolbar styling
│   └── popup.js         # Settings & quick actions
├── icons/
│   ├── icon16.png
│   ├── icon48.png
│   └── icon128.png
└── README.md
```

---

## 🚀 How to Install and Run in Google Chrome

1. **Open Extensions in Chrome**:
   - In Google Chrome, navigate to `chrome://extensions` in your address bar.
2. **Enable Developer Mode**:
   - Toggle the switch labeled **Developer mode** in the top-right corner.
3. **Load the Extension**:
   - Click the **Load unpacked** button in the top-left corner.
   - Select the folder:
     ```
     /home/febin/.gemini/antigravity/scratch/antigravity-chrome-copilot
     ```
4. **Sign In with Gmail & Seal Your Gemini API Key**:
   - Click the Antigravity icon in your Chrome toolbar (or press **`Command + A`** on macOS / **`Alt + A`** on Linux & Windows on any webpage).
   - Click **Sign In with Gmail** (uses your signed-in Chrome Gmail profile automatically in 1 click, or lets you unlock via **Gmail + Lock PIN** if your Chrome profile is not signed in).
   - Once signed in, enter your [Google AI Studio API Key](https://aistudio.google.com/api-keys) in Settings or the popup and click **Verify & Save Settings** (the key is sealed immediately to your Gmail identity and never displayed again).
5. **Use Anywhere**:
   - Press **`Command + A`** (macOS) or **`Alt + A`** (Linux/Windows), or click the purple floating tab on the right edge of any webpage to open the copilot!
   - Highlight any text to see the instant action tooltip.
   - Click **Summarize this webpage** to get an instant breakdown.

## ⌨️ Terminal / Konsole AutoType & Dedicated Conversation Folder

### Dedicated Folder Layout (Zero-Popup Silent Sync)
Every completed conversation and AutoType snippet is saved silently in your encrypted in-extension archive (with zero Chrome download notifications while chatting). Link any dedicated Linux or macOS system folder once via **📁 Folder** (`folder-setup.html` -> **📁 Pick or Create Custom System Folder**) to write files silently directly to disk:
- `conversations/<conversationId>_<page-slug>.md` — readable Markdown transcript of the conversation
- `conversations/<conversationId>_<page-slug>.json` — structured JSON export (`conversationId`, `pageTitle`, `pageUrl`, `model`, `messages`)
- `autotype/latest-response.txt` — plaintext of the latest AI reply
- `autotype/latest-code.txt` — latest fenced code block (or explicit snippet from **⌨️ AutoType**)
- `autotype/autotype.sh` — cross-platform helper using `xdotool` on Linux and built-in `osascript` on macOS (`bash ~/<YourFolder>/autotype/autotype.sh code` or `reply`)

Or click **💾 Export Chat Now** inside Settings anytime to export a single clean `.md` transcript manually to `~/Downloads/<Subfolder>/conversations/`.

### Typing into Paste-Blocked Websites
- **On Linux (Konsole + `xdotool`)**: Requires `xdotool` (`sudo apt install xdotool`). Click **⌨️ AutoType** on any code block or reply, paste the command into Konsole (`Ctrl+Shift+V`), press Enter, and focus the paste-blocked field within 5 seconds.
- **On macOS (Terminal + built-in `osascript`)**: Click **⌨️ AutoType** on any code block or reply, paste the command into Terminal (`Cmd+V`), press Return, and click inside the paste-blocked field within 5 seconds (grant Accessibility permission to Terminal if prompted by macOS).
