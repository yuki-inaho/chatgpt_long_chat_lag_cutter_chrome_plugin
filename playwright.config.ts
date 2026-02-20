/**
 * playwright.config.ts - Playwright configuration for ChatGPT Visualizer E2E tests
 *
 * NOTE: Chrome extension testing requires headed mode (headless: false)
 * because Chromium's headless mode does not support extensions.
 *
 * Environment variables:
 *   TEST_CHAT_URL - URL of a ChatGPT conversation with 20+ turns for testing.
 *                   Example: https://chatgpt.com/c/abc123-def456
 */

import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 60_000, // 60s per test (ChatGPT can be slow to load)
  retries: 0,
  workers: 1, // Must be 1 — persistent context cannot be shared

  use: {
    headless: false, // Required for extension testing
    viewport: { width: 1280, height: 800 },
  },
});
