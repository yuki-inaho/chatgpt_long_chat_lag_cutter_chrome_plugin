/**
 * virtualizer.spec.ts - E2E tests for ChatGPT Visualizer
 *
 * Prerequisites:
 *   1. npm install && npx playwright install chromium
 *   2. Set TEST_CHAT_URL to a conversation with 20+ turns.
 *   3. First run: `npm run test:headed` — log in to ChatGPT manually.
 *   4. Subsequent runs: session is reused via persistent profile.
 *
 * Run:
 *   TEST_CHAT_URL=https://chatgpt.com/c/xxx npm run test:headed
 */

import { test, expect } from "../fixtures/extension";

// Helper: extract rendered/total from the status panel text.
async function getStatusCounts(page: import("@playwright/test").Page) {
  const text = await page.locator("#cv-status-text").textContent();
  const match = text?.match(/Rendered\s+(\d+)\s*\/\s*(\d+)/);
  return {
    rendered: match ? parseInt(match[1], 10) : 0,
    total: match ? parseInt(match[2], 10) : 0,
  };
}

test.describe("ChatGPT Visualizer", () => {
  test("extension loads and status panel appears", async ({ extensionPage }) => {
    // The status panel should become visible within 15 seconds.
    const panel = extensionPage.locator("#cv-status-panel");
    await expect(panel).toBeVisible({ timeout: 15_000 });
  });

  test("virtualization reduces rendered turns", async ({ extensionPage }) => {
    const panel = extensionPage.locator("#cv-status-panel");
    await expect(panel).toBeVisible({ timeout: 15_000 });

    const { rendered, total } = await getStatusCounts(extensionPage);
    // With default keepLastTurns=15 + pinTailTurns=4 = 19 max kept,
    // for a 20+ turn conversation rendered should be less than total.
    expect(rendered).toBeGreaterThan(0);
    expect(total).toBeGreaterThan(rendered);
  });

  test("Load Previous button increases rendered count", async ({ extensionPage }) => {
    const panel = extensionPage.locator("#cv-status-panel");
    await expect(panel).toBeVisible({ timeout: 15_000 });

    const before = await getStatusCounts(extensionPage);
    expect(before.total).toBeGreaterThan(before.rendered);

    // Click "Load Previous"
    await extensionPage.locator("#cv-load-prev-btn").click();

    // Wait for the rendered count to increase
    await expect(async () => {
      const after = await getStatusCounts(extensionPage);
      expect(after.rendered).toBeGreaterThan(before.rendered);
    }).toPass({ timeout: 5_000 });
  });

  test("Reset button restores default count", async ({ extensionPage }) => {
    const panel = extensionPage.locator("#cv-status-panel");
    await expect(panel).toBeVisible({ timeout: 15_000 });

    // First, load more turns
    await extensionPage.locator("#cv-load-prev-btn").click();
    await extensionPage.waitForTimeout(1_000);

    const expanded = await getStatusCounts(extensionPage);

    // Click Reset
    await extensionPage.locator("#cv-reset-btn").click();

    // Rendered count should decrease back to the default window
    await expect(async () => {
      const reset = await getStatusCounts(extensionPage);
      expect(reset.rendered).toBeLessThan(expanded.rendered);
    }).toPass({ timeout: 5_000 });
  });
});
