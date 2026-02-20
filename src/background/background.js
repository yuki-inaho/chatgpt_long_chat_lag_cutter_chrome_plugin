"use strict";

/**
 * background.js - Service Worker for ChatGPT Long Chat Lag Cutter
 *
 * Responsibilities:
 * - Save default settings to chrome.storage.local on first install
 * - Merge new keys into existing settings on extension update
 */

// Default configuration values
const DEFAULT_SETTINGS = {
  enabled: true,       // Whether DOM virtualization is active
  keepLastTurns: 5,    // Number of recent turns to keep in DOM
  stepTurns: 5,        // Number of turns to load when clicking "Load Previous"
  debug: false          // Enable debug logging in content scripts
};

const STORAGE_KEY = "cv_settings";

/**
 * On install or update, ensure default settings exist in storage.
 * Existing user settings are preserved; only missing keys are filled in.
 */
chrome.runtime.onInstalled.addListener(async (details) => {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  const existing = result[STORAGE_KEY] || {};

  // Merge: existing values take precedence over defaults
  const merged = { ...DEFAULT_SETTINGS, ...existing };

  await chrome.storage.local.set({ [STORAGE_KEY]: merged });

  if (details.reason === "install") {
    console.log("[ChatGPT Long Chat Lag Cutter] Default settings saved:", merged);
  } else if (details.reason === "update") {
    console.log("[ChatGPT Long Chat Lag Cutter] Settings merged on update:", merged);
  }
});
