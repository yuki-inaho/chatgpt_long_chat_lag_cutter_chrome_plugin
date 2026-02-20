/**
 * extension.ts - Playwright fixture for Chrome extension testing
 *
 * Provides a persistent browser context with the extension loaded,
 * and an `extensionPage` fixture pre-navigated to TEST_CHAT_URL.
 *
 * Usage:
 *   import { test, expect } from "../fixtures/extension";
 *   test("my test", async ({ extensionPage }) => { ... });
 *
 * Persistent profile directory: <project>/test-profile/
 *   - First run: log in to ChatGPT manually in the headed browser.
 *   - Subsequent runs: the session is reused automatically.
 *
 * Environment variables:
 *   TEST_CHAT_URL - (required) URL of a ChatGPT conversation for testing.
 */

import { test as base, chromium, type BrowserContext, type Page } from "@playwright/test";
import path from "path";

// Path to the extension root (where manifest.json lives)
const EXTENSION_PATH = path.resolve(__dirname, "../..");

// Persistent profile for session reuse (login once, reuse forever)
const USER_DATA_DIR = path.resolve(__dirname, "../../test-profile");

/**
 * Custom test fixtures:
 *   context       - BrowserContext with extension loaded
 *   extensionPage - Page navigated to TEST_CHAT_URL
 */
export const test = base.extend<{
  context: BrowserContext;
  extensionPage: Page;
}>({
  // Override the default context fixture to use persistent context
  context: async ({}, use) => {
    const context = await chromium.launchPersistentContext(USER_DATA_DIR, {
      headless: false,
      args: [
        `--disable-extensions-except=${EXTENSION_PATH}`,
        `--load-extension=${EXTENSION_PATH}`,
      ],
      viewport: { width: 1280, height: 800 },
    });

    await use(context);
    await context.close();
  },

  // Provide a page that is already navigated to the test chat URL
  extensionPage: async ({ context }, use) => {
    const chatUrl = process.env.TEST_CHAT_URL;
    if (!chatUrl) {
      throw new Error(
        "TEST_CHAT_URL environment variable is required.\n" +
        "Set it to a ChatGPT conversation URL with 20+ turns.\n" +
        "Example: TEST_CHAT_URL=https://chatgpt.com/c/abc123"
      );
    }

    const page = await context.newPage();
    await page.goto(chatUrl, { waitUntil: "domcontentloaded" });

    // Wait for ChatGPT to render at least one turn (up to 30s)
    await page.waitForSelector(
      'article[data-testid^="conversation-turn-"]',
      { timeout: 30_000 }
    );

    await use(page);
    await page.close();
  },
});

export { expect } from "@playwright/test";
