"use strict";

/**
 * popup.js - Settings UI logic for ChatGPT Long Chat Lag Cutter
 *
 * Responsibilities:
 * - Load current settings from chrome.storage.local and populate the UI.
 * - Save updated settings on "Save & Reload" click.
 * - Notify the active tab to re-read settings.
 * - Display the current virtualization status (Rendered X / Y).
 */

const STORAGE_KEY = "cv_settings";

// DOM references
const elEnabled = document.getElementById("toggle-enabled");
const elKeep = document.getElementById("input-keep");
const elStep = document.getElementById("input-step");
const elDebug = document.getElementById("toggle-debug");
const elStatus = document.getElementById("status-text");
const elSave = document.getElementById("btn-save");

/**
 * Load settings from storage and populate UI elements.
 */
async function loadSettings() {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  const s = result[STORAGE_KEY] || {};

  elEnabled.checked = s.enabled !== false;
  elKeep.value = s.keepLastTurns ?? 5;
  elStep.value = s.stepTurns ?? 5;
  elDebug.checked = s.debug === true;
}

/**
 * Save the current UI values to storage, notify the content script,
 * and reload the active tab so changes take effect.
 */
async function saveSettings() {
  const settings = {
    enabled: elEnabled.checked,
    keepLastTurns: Math.max(1, Math.min(100, parseInt(elKeep.value, 10) || 5)),
    stepTurns: Math.max(5, Math.min(100, parseInt(elStep.value, 10) || 5)),
    debug: elDebug.checked
  };

  await chrome.storage.local.set({ [STORAGE_KEY]: settings });

  // Notify content script on the active tab
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) {
    try {
      await chrome.tabs.sendMessage(tab.id, { type: "syncSettings" });
      // Reload the tab to apply changes cleanly
      chrome.tabs.reload(tab.id);
    } catch (_) {
      // Content script may not be loaded (non-ChatGPT tab)
    }
  }

  // Close popup after save
  window.close();
}

/**
 * Fetch the current virtualization status from the active tab's
 * content script and display it.
 */
async function fetchStatus() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) {
      elStatus.textContent = "No active tab";
      return;
    }

    const response = await chrome.tabs.sendMessage(tab.id, { type: "getStatus" });
    if (response && response.visible) {
      elStatus.textContent = `Rendered ${response.rendered} / ${response.total}`;
    } else {
      elStatus.textContent = "Virtualization inactive";
    }
  } catch (_) {
    elStatus.textContent = "Not connected to ChatGPT";
  }
}

// Initialize
document.addEventListener("DOMContentLoaded", () => {
  loadSettings();
  fetchStatus();
});

elSave.addEventListener("click", saveSettings);
