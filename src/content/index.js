"use strict";

/**
 * index.js - Settings Bridge for ChatGPT Long Chat Lag Cutter
 *
 * Runs in the ISOLATED world alongside virtualizer.js.
 * Responsibilities:
 * - Load settings from chrome.storage.local on page load.
 * - Forward settings to virtualizer.js via window.postMessage.
 * - Listen for "syncSettings" messages from the popup and re-broadcast.
 * - Respond to "getStatus" messages from the popup with current status.
 */

const STORAGE_KEY = "cv_settings";

/**
 * Read settings from chrome.storage.local and post them to the page
 * so that virtualizer.js (same ISOLATED world) can receive them.
 */
async function broadcastSettings() {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  const settings = result[STORAGE_KEY] || {};
  window.postMessage({ type: "cv-settings", payload: settings }, location.origin);
}

// Broadcast settings on initial load
broadcastSettings();

/**
 * Listen for messages from the popup (via chrome.runtime.sendMessage).
 *
 * Supported message types:
 *  - "syncSettings": re-read storage and broadcast to virtualizer.
 *  - "getStatus":    return the current status from the panel DOM.
 */
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === "syncSettings") {
    broadcastSettings();
    sendResponse({ ok: true });
    return false; // synchronous response
  }

  if (message.type === "getStatus") {
    const panel = document.getElementById("cv-status-panel");
    const text = panel
      ? panel.querySelector("#cv-status-text")?.textContent || ""
      : "";

    // Parse "Rendered X / Y"
    const match = text.match(/Rendered\s+(\d+)\s*\/\s*(\d+)/);
    sendResponse({
      rendered: match ? parseInt(match[1], 10) : 0,
      total: match ? parseInt(match[2], 10) : 0,
      visible: panel ? panel.style.display !== "none" : false
    });
    return false; // synchronous response
  }

  return false;
});
