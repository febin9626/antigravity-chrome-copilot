# Antigravity On-Screen Copilot (Chrome Extension)

An on-screen AI assistant extension for Google Chrome inspired by the Claude extension cover-up overlay. It allows you to chat, ask questions, explain highlighted text, and summarize entire web pages right inside your active tab without ever having to switch tabs.

---

## ✨ Features

- **In-Tab Slide-Over Drawer (Cover-Up UX)**: Slides smoothly from the right side of any webpage when triggered, floating directly over your current tab.
- **Shadow DOM Encapsulation**: 100% isolated inside a Shadow Root so host website CSS (Tailwind, resets, Bootstrap) can never distort or conflict with the assistant.
- **Drag-to-Resize (Persisted)**: Drag the left border of the drawer to resize between 340px and 90% screen width (saved across pages).
- **Copy & Paste / Drag-and-Drop Images**: Paste screenshots or copied images directly into the chat input (`Ctrl+V` / `Cmd+V`), drag and drop image files onto the input box, or pick local images via the toolbar button (up to 5 images per message, with thumbnail preview/remove and automatic oversized-image downscaling).
- **Persistent Brain Memory**: Save durable facts, preferences, and custom instructions across tabs and browser restarts (`chrome.storage.local`). Manage entries in the Brain slide-over panel, use `/remember <fact>`, `/forget <keyword>`, or `/brain`, or ask Antigravity in conversation to remember/forget something (with inline Undo pills).
- **Deep Active-Tab Reading + Vision Screen Fallback**: Live recursive DOM walker traverses standard pages, open Shadow DOM, same-origin `<iframe>`s, and form/editor inputs; automatically reads the active tab on chat (toggleable via footer pill) and falls back to `chrome.tabs.captureVisibleTab` screen capture for canvas/PDF/image tabs (plus manual 📷 Capture Screen button).
- **Indian University Textbook Math Typesetting**: Structures math/engineering/physics answers in step-by-step exam style (Given, To Find/Prove, Formula, Steps with `∵`/`∴`/`⇒`, Answer) and renders matrices, determinants, stacked fractions, square roots, subscripts/superscripts, and math symbols visually without raw LaTeX or computer syntax.
- **Resilient Retry & 503 High-Demand Fallback**: Automatically retries transient API errors (`429`, `500`, `502`, `503`, `504`) and falls back across Gemini models when a flagship model hits temporary high demand, with inline Retry / quick-switch buttons.
- **Selection Tooltip ("Ask Antigravity")**: Highlight any text on any page to pop up an instant action tooltip.
- **Real-Time Streaming Output & Copy**: Streams responses token-by-token via Gemini SSE, ignores internal thought tokens (`part.thought`), and provides per-code-block and full-answer copy buttons.
- **Reliable `Alt + A` Shortcut**: Wired via both Chrome `commands` and an in-tab capture-phase listener with automatic re-injection into open tabs on reload and graceful `Refresh Tab` recovery.
- **Latest Gemini Model Generation**: Full support for next-gen models:
  - **Gemini 4 Hydrogen** (`gemini-4-hydrogen`): Flagship daily driver with 1M unified context and fast agentic execution.
  - **Gemini 4 Neon** (`gemini-4-neon`): Frontier-level reasoning and complex problem solving.
  - **Gemini 4 Carbon** (`gemini-4-carbon`): Maximum reasoning depth for intensive analytical tasks.
  - **Gemini 4 Argon** (`gemini-4-argon`): Efficient interactive response loops.
  - **Gemini 3.8 Flash** (`gemini-3.8-flash`): High-speed, high-efficiency workhorse.
  - **Gemini 3.8 Pro** (`gemini-3.8-pro`): Advanced multi-step reasoning.
  - **Gemini 3.5 Flash-Lite** (`gemini-3.5-flash-lite`): Lowest latency for instant responses.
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
4. **Configure Your Gemini API Key**:
   - Click the Antigravity icon in your Chrome toolbar (or click the floating side tab on any webpage and click **Enter Key** / ⚙️).
   - Enter your [Google AI Studio API Key](https://aistudio.google.com/app/apikey) and click **Save Settings**.
5. **Use Anywhere**:
   - Press `Alt + A` or click the purple floating tab on the right edge of any webpage to open the copilot!
   - Highlight any text to see the instant action tooltip.
   - Click **Summarize this webpage** to get an instant breakdown.
