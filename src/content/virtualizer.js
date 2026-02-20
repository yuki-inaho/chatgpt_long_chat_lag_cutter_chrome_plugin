"use strict";

/**
 * virtualizer.js - DOM Virtualization Engine for ChatGPT
 *
 * Keeps only the most recent N turns in the DOM and replaces detached
 * turns with a height-preserving spacer.  Provides a fixed status panel
 * with "Load Previous" / "Reset" controls.
 *
 * Injected at document_idle in the ISOLATED world (same origin as the page).
 *
 * Key concepts:
 *  - "turn": a single user or assistant message block (<article>).
 *  - "detached turn": a turn removed from the DOM and stored in memory.
 *  - "spacer": a <div> whose height equals the sum of detached turn heights.
 *  - "anchor scroll": before/after DOM mutations the scroll offset is
 *    compensated so the viewport does not jump.
 */

(function () {
  // ─── Constants & IDs ──────────────────────────────────────────────
  const LOG_PREFIX = "[CV]";
  const SPACER_ID = "cv-top-spacer";
  const PANEL_ID = "cv-status-panel";
  const HEIGHT_ATTR = "data-cv-height";
  const TURN_SELECTOR_PRIMARY = 'article[data-testid^="conversation-turn-"]';
  const TURN_SELECTOR_FALLBACK = '[data-message-author-role]';

  // ─── Mutable State ────────────────────────────────────────────────
  const state = {
    enabled: true,
    keepLastTurns: 5,
    stepTurns: 5,
    pinTailTurns: 4,    // extra tail turns kept for streaming stability
    debug: false,

    extraTurns: 0,       // additional turns revealed by "Load Previous"
    detachedTurns: [],   // { element, height } tuples removed from DOM
    currentUrl: "",      // for detecting SPA navigation

    // cached references (set during initialize)
    turnContainer: null,
    scrollContainer: null,
    spacer: null,
    panel: null,

    // observers
    mutationObserver: null,
    resizeObserver: null,
    navInterval: null,

    // scheduling flag
    updateScheduled: false,
    initRetries: 0,
    maxInitRetries: 20
  };

  // ─── Logging ──────────────────────────────────────────────────────

  /** Log only when debug mode is enabled. */
  function log(...args) {
    if (state.debug) {
      console.log(LOG_PREFIX, ...args);
    }
  }

  // ═══════════════════════════════════════════════════════════════════
  //  3a: Turn Detection
  // ═══════════════════════════════════════════════════════════════════

  /**
   * Return all conversation turn elements currently in the DOM.
   * Prefers the primary testid-based selector; falls back to
   * role-attribute ancestor lookup.
   *
   * @returns {HTMLElement[]} Array of turn elements, document order.
   */
  function getAllTurns() {
    let turns = Array.from(document.querySelectorAll(TURN_SELECTOR_PRIMARY));
    if (turns.length > 0) return turns;

    // Fallback: find elements with a message role and walk up to the
    // nearest <article> or direct child of the conversation container.
    log("Primary selector returned 0 turns, trying fallback");
    const roleEls = document.querySelectorAll(TURN_SELECTOR_FALLBACK);
    const seen = new Set();
    roleEls.forEach((el) => {
      const article = el.closest("article") || el.parentElement;
      if (article && !seen.has(article)) {
        seen.add(article);
        turns.push(article);
      }
    });
    return turns;
  }

  // ═══════════════════════════════════════════════════════════════════
  //  3b: Container & Scroll Container Detection
  // ═══════════════════════════════════════════════════════════════════

  /**
   * Find the direct parent element that contains all turn elements.
   *
   * @returns {HTMLElement|null}
   */
  function findTurnContainer() {
    const turns = getAllTurns();
    if (turns.length === 0) return null;
    return turns[0].parentElement;
  }

  /**
   * Walk up from the turn container to find the nearest scrollable
   * ancestor (overflow-y: auto | scroll).  Falls back to
   * document.documentElement.
   *
   * @param {HTMLElement} turnContainer
   * @returns {HTMLElement}
   */
  function findScrollContainer(turnContainer) {
    let el = turnContainer;
    while (el && el !== document.documentElement) {
      const style = getComputedStyle(el);
      if (style.overflowY === "auto" || style.overflowY === "scroll") {
        return el;
      }
      el = el.parentElement;
    }
    return document.documentElement;
  }

  // ═══════════════════════════════════════════════════════════════════
  //  3c: Spacer Management
  // ═══════════════════════════════════════════════════════════════════

  /**
   * Create the top spacer element that maintains total scroll height
   * when turns are detached.
   *
   * @returns {HTMLDivElement}
   */
  function createSpacer() {
    const spacer = document.createElement("div");
    spacer.id = SPACER_ID;
    spacer.style.cssText =
      "height:0px;overflow:hidden;transition:height 0.1s ease;";
    return spacer;
  }

  /**
   * Measure a turn's rendered height and cache it in a data attribute.
   * Must be called while the turn is still attached to the DOM.
   *
   * @param {HTMLElement} turn
   * @returns {number} The measured height in pixels.
   */
  function measureTurnHeight(turn) {
    const h = turn.getBoundingClientRect().height;
    turn.setAttribute(HEIGHT_ATTR, String(h));
    return h;
  }

  /**
   * Recalculate the spacer height from all detached turns.
   */
  function updateSpacerHeight() {
    if (!state.spacer) return;
    const total = state.detachedTurns.reduce((sum, t) => sum + t.height, 0);
    state.spacer.style.height = total + "px";
  }

  /**
   * Restore all detached turns back into the DOM and clear the list.
   * Shared by renderAll, resetVirtualization, and fullReset to avoid
   * duplicating the insertion logic.
   */
  function restoreAllDetachedTurns() {
    const container = state.turnContainer;
    if (!container) return;

    const insertBefore =
      state.spacer && state.spacer.nextSibling
        ? state.spacer.nextSibling
        : container.firstChild;

    for (const entry of state.detachedTurns) {
      container.insertBefore(entry.element, insertBefore);
    }
    state.detachedTurns = [];
    updateSpacerHeight();
  }

  // ═══════════════════════════════════════════════════════════════════
  //  3e: Scroll Anchor Compensation
  // ═══════════════════════════════════════════════════════════════════

  /**
   * Execute `callback` while preserving the user's perceived scroll
   * position.  An "anchor" element is chosen (the first currently-
   * visible turn), its viewport-relative Y is recorded, the callback
   * mutates the DOM, and then scrollTop is adjusted by the delta.
   *
   * @param {Function} callback  Synchronous DOM-mutating function.
   */
  function withScrollAnchor(callback) {
    const sc = state.scrollContainer;
    if (!sc) {
      callback();
      return;
    }

    // Pick the first visible turn as anchor
    const visibleTurns = getAllTurns();
    let anchor = null;
    let anchorTop = 0;

    for (const turn of visibleTurns) {
      const rect = turn.getBoundingClientRect();
      // Pick the first turn whose bottom is below the viewport top
      if (rect.bottom > 0) {
        anchor = turn;
        anchorTop = rect.top;
        break;
      }
    }

    callback();

    if (anchor && anchor.isConnected) {
      const newTop = anchor.getBoundingClientRect().top;
      const delta = newTop - anchorTop;
      sc.scrollTop += delta;
    }
  }

  // ═══════════════════════════════════════════════════════════════════
  //  3d: Virtualization Apply / Restore / Reset
  // ═══════════════════════════════════════════════════════════════════

  /**
   * Core virtualization logic.
   *
   * 1. Get all turns currently in the DOM.
   * 2. Determine the "keep window" (tail turns to keep rendered).
   * 3. Detach turns outside the window, preserving their heights.
   * 4. Restore any previously-detached turns that now fall inside the window.
   * 5. Update spacer and status panel.
   */
  function applyVirtualization() {
    if (!state.enabled || !state.turnContainer) return;

    const allDomTurns = getAllTurns();
    // Total = currently visible + previously detached
    const totalTurns = allDomTurns.length + state.detachedTurns.length;
    if (totalTurns === 0) return;

    const keepCount = Math.min(
      totalTurns,
      state.keepLastTurns + state.extraTurns + state.pinTailTurns
    );
    const detachTarget = totalTurns - keepCount; // how many should be detached

    log(
      `applyVirtualization: total=${totalTurns}, keep=${keepCount}, ` +
      `detachTarget=${detachTarget}, currentDetached=${state.detachedTurns.length}`
    );

    // --- Phase A: Restore detached turns that should now be visible ---
    // This happens when user clicks "Load Previous".
    if (state.detachedTurns.length > detachTarget) {
      const restoreCount = state.detachedTurns.length - detachTarget;
      const toRestore = state.detachedTurns.splice(
        state.detachedTurns.length - restoreCount,
        restoreCount
      );

      withScrollAnchor(() => {
        const insertBefore =
          state.spacer && state.spacer.nextSibling
            ? state.spacer.nextSibling
            : state.turnContainer.firstChild;

        for (const entry of toRestore) {
          state.turnContainer.insertBefore(entry.element, insertBefore);
        }
        updateSpacerHeight();
      });
    }

    // --- Phase B: Detach turns that exceed the keep window ---
    if (state.detachedTurns.length < detachTarget) {
      const freshTurns = getAllTurns();
      const toDetachCount = detachTarget - state.detachedTurns.length;

      withScrollAnchor(() => {
        for (let i = 0; i < toDetachCount && i < freshTurns.length; i++) {
          const turn = freshTurns[i];
          const height = parseFloat(turn.getAttribute(HEIGHT_ATTR)) ||
            measureTurnHeight(turn);
          turn.remove();
          state.detachedTurns.push({ element: turn, height });
        }
        updateSpacerHeight();
      });
    }

    // --- Phase C: Update UI ---
    const renderedCount = getAllTurns().length;
    updateStatusPanel(renderedCount, totalTurns);
    setupResizeObserver();

    log(`Result: rendered=${renderedCount}, total=${totalTurns}`);
  }

  /**
   * Reveal the previous N turns (stepTurns) by increasing the extra
   * turn count and re-applying virtualization.
   */
  function restorePrevious() {
    state.extraTurns += state.stepTurns;
    log(`restorePrevious: extraTurns now ${state.extraTurns}`);
    applyVirtualization();
  }

  /**
   * Render all turns: restore every detached turn and disable virtualization
   * window so all messages are visible at once.
   */
  function renderAll() {
    log("renderAll");

    withScrollAnchor(() => {
      restoreAllDetachedTurns();
    });

    // Set extraTurns high enough so applyVirtualization keeps everything
    const allTurns = getAllTurns();
    state.extraTurns = allTurns.length;

    const totalTurns = allTurns.length;
    updateStatusPanel(totalTurns, totalTurns);
    log(`renderAll complete: all ${totalTurns} turns visible`);
  }

  /**
   * Reset the view to default: show only the last keepLastTurns.
   */
  function resetVirtualization() {
    state.extraTurns = 0;
    log("resetVirtualization");

    // Restore ALL detached turns first, then re-apply
    withScrollAnchor(() => {
      restoreAllDetachedTurns();
    });

    applyVirtualization();
  }

  // ═══════════════════════════════════════════════════════════════════
  //  3f: Status Panel UI
  // ═══════════════════════════════════════════════════════════════════

  /**
   * Create the fixed status panel at the bottom-right of the viewport.
   * Contains: status text, "Load Previous" button, "Reset" button.
   *
   * @returns {HTMLDivElement}
   */
  function createStatusPanel() {
    const panel = document.createElement("div");
    panel.id = PANEL_ID;
    panel.style.cssText = [
      "position:fixed",
      "bottom:80px",
      "right:20px",
      "z-index:10000",
      "background:rgba(0,0,0,0.85)",
      "color:#e0e0e0",
      "border-radius:8px",
      "padding:8px 12px",
      "font-size:13px",
      "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif",
      "display:flex",
      "align-items:center",
      "gap:8px",
      "box-shadow:0 2px 8px rgba(0,0,0,0.3)",
      "user-select:none"
    ].join(";");

    // Helper: create a styled panel button
    const BASE_BTN_STYLE =
      "color:#fff;border:none;border-radius:4px;padding:3px 8px;font-size:12px;cursor:pointer";
    function createPanelButton(id, label, bgColor, onClick) {
      const btn = document.createElement("button");
      btn.id = id;
      btn.textContent = label;
      btn.style.cssText = `background:${bgColor};${BASE_BTN_STYLE}`;
      btn.addEventListener("click", onClick);
      return btn;
    }

    // Status text
    const statusText = document.createElement("span");
    statusText.id = "cv-status-text";
    statusText.textContent = "Rendered 0 / 0";
    panel.appendChild(statusText);

    // Buttons
    panel.appendChild(createPanelButton("cv-load-prev-btn", "Load Previous", "#4a9eff", restorePrevious));
    panel.appendChild(createPanelButton("cv-reset-btn", "Reset", "#666", resetVirtualization));
    panel.appendChild(createPanelButton("cv-render-all-btn", "Render All", "#e67e22", renderAll));

    return panel;
  }

  /**
   * Update the status panel text and button visibility.
   *
   * @param {number} rendered  Currently rendered turn count.
   * @param {number} total     Total turn count (rendered + detached).
   */
  function updateStatusPanel(rendered, total) {
    if (!state.panel) return;

    const text = state.panel.querySelector("#cv-status-text");
    if (text) {
      text.textContent = `Rendered ${rendered} / ${total}`;
    }

    // Hide panel when no virtualization is active
    state.panel.style.display = rendered < total ? "flex" : "none";

    // Hide Load Previous / Render All when all turns are already showing
    const hasDetached = state.detachedTurns.length > 0;
    const loadBtn = state.panel.querySelector("#cv-load-prev-btn");
    if (loadBtn) {
      loadBtn.style.display = hasDetached ? "inline-block" : "none";
    }
    const renderAllBtn = state.panel.querySelector("#cv-render-all-btn");
    if (renderAllBtn) {
      renderAllBtn.style.display = hasDetached ? "inline-block" : "none";
    }
  }

  // ═══════════════════════════════════════════════════════════════════
  //  3g: Observers (Mutation & Resize)
  // ═══════════════════════════════════════════════════════════════════

  /**
   * Watch the turn container for child-list changes (new messages,
   * conversation switches).  Debounced via requestAnimationFrame.
   */
  function setupMutationObserver() {
    if (state.mutationObserver) {
      state.mutationObserver.disconnect();
    }
    if (!state.turnContainer) return;

    state.mutationObserver = new MutationObserver((mutations) => {
      // Check if children were added
      let childrenChanged = false;
      let allRemoved = false;

      for (const m of mutations) {
        if (m.type === "childList") {
          if (m.addedNodes.length > 0) childrenChanged = true;
          // Detect conversation switch: all turn elements removed
          if (m.removedNodes.length > 0 && getAllTurns().length === 0) {
            allRemoved = true;
          }
        }
      }

      if (allRemoved) {
        log("All turns removed — likely conversation switch");
        fullReset();
        return;
      }

      if (childrenChanged) {
        // Measure new turns before applying virtualization
        const turns = getAllTurns();
        for (const t of turns) {
          if (!t.getAttribute(HEIGHT_ATTR)) {
            measureTurnHeight(t);
          }
        }
        scheduleUpdate();
      }
    });

    state.mutationObserver.observe(state.turnContainer, {
      childList: true,
      subtree: false
    });
    log("MutationObserver attached to turnContainer");
  }

  /**
   * Watch the tail turns (last pinTailTurns) for size changes caused
   * by streaming / progressive rendering.
   */
  function setupResizeObserver() {
    if (state.resizeObserver) {
      state.resizeObserver.disconnect();
    }

    state.resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const el = entry.target;
        const newH = entry.contentRect.height;
        el.setAttribute(HEIGHT_ATTR, String(newH));
      }
      // If the user is near the bottom, keep them there
      autoScrollToBottom();
    });

    const turns = getAllTurns();
    const tailStart = Math.max(0, turns.length - state.pinTailTurns);
    for (let i = tailStart; i < turns.length; i++) {
      state.resizeObserver.observe(turns[i]);
    }
    log(`ResizeObserver watching ${turns.length - tailStart} tail turns`);
  }

  /**
   * If the user is scrolled near the bottom (within 150px), scroll to
   * the very bottom.  This keeps the view pinned during streaming.
   */
  function autoScrollToBottom() {
    const sc = state.scrollContainer;
    if (!sc) return;
    const threshold = 150;
    const distanceFromBottom =
      sc.scrollHeight - sc.scrollTop - sc.clientHeight;
    if (distanceFromBottom < threshold) {
      sc.scrollTop = sc.scrollHeight;
    }
  }

  /**
   * Debounced scheduling of applyVirtualization via rAF.
   */
  function scheduleUpdate() {
    if (state.updateScheduled) return;
    state.updateScheduled = true;
    requestAnimationFrame(() => {
      state.updateScheduled = false;
      applyVirtualization();
    });
  }

  // ═══════════════════════════════════════════════════════════════════
  //  3h: Navigation Watcher (SPA URL Change Detection)
  // ═══════════════════════════════════════════════════════════════════

  /**
   * Poll for URL changes every 500ms to detect SPA navigation
   * (ChatGPT switches conversations without full page reloads).
   */
  function setupNavigationWatcher() {
    if (state.navInterval) {
      clearInterval(state.navInterval);
    }

    state.currentUrl = location.href;

    state.navInterval = setInterval(() => {
      if (location.href !== state.currentUrl) {
        log(`URL changed: ${state.currentUrl} → ${location.href}`);
        fullReset();
      }
    }, 500);

    log("Navigation watcher started");
  }

  /**
   * Tear down everything and re-initialize after a delay.
   * Used when the conversation changes or the DOM is fully rebuilt.
   */
  function fullReset() {
    log("fullReset: tearing down and re-initializing");

    // Disconnect observers
    if (state.mutationObserver) {
      state.mutationObserver.disconnect();
      state.mutationObserver = null;
    }
    if (state.resizeObserver) {
      state.resizeObserver.disconnect();
      state.resizeObserver = null;
    }
    if (state.navInterval) {
      clearInterval(state.navInterval);
      state.navInterval = null;
    }

    // Attempt to restore detached turns (best-effort)
    if (state.turnContainer && state.turnContainer.isConnected) {
      try {
        restoreAllDetachedTurns();
      } catch (_) {
        // Container may have been replaced; just clear the list
        state.detachedTurns = [];
      }
    } else {
      state.detachedTurns = [];
    }
    state.extraTurns = 0;

    // Remove spacer
    const oldSpacer = document.getElementById(SPACER_ID);
    if (oldSpacer) oldSpacer.remove();
    state.spacer = null;

    // Remove panel
    const oldPanel = document.getElementById(PANEL_ID);
    if (oldPanel) oldPanel.remove();
    state.panel = null;

    state.turnContainer = null;
    state.scrollContainer = null;
    state.currentUrl = location.href;
    state.initRetries = 0;

    // Re-initialize after a short delay for the new DOM to settle
    setTimeout(() => initialize(), 500);
  }

  // ═══════════════════════════════════════════════════════════════════
  //  3i: Initialization & Settings Listener
  // ═══════════════════════════════════════════════════════════════════

  /**
   * Main initialization routine.  Retries up to maxInitRetries times
   * if no turns are found yet (ChatGPT may still be rendering).
   */
  function initialize() {
    log("initialize: attempt", state.initRetries + 1);

    const turns = getAllTurns();
    if (turns.length === 0) {
      state.initRetries++;
      if (state.initRetries < state.maxInitRetries) {
        log(`No turns found, retrying in 500ms (${state.initRetries}/${state.maxInitRetries})`);
        setTimeout(() => initialize(), 500);
      } else {
        log("Max init retries reached. Giving up (will retry on URL change).");
      }
      return;
    }

    // Detect containers
    state.turnContainer = findTurnContainer();
    if (!state.turnContainer) {
      log("ERROR: turnContainer not found");
      return;
    }
    state.scrollContainer = findScrollContainer(state.turnContainer);

    // Create and insert spacer at the top of the turn container
    state.spacer = createSpacer();
    state.turnContainer.insertBefore(state.spacer, state.turnContainer.firstChild);

    // Create and insert status panel
    state.panel = createStatusPanel();
    document.body.appendChild(state.panel);

    // Pre-measure all turn heights while they are in the DOM
    for (const turn of turns) {
      measureTurnHeight(turn);
    }

    // Apply initial virtualization
    applyVirtualization();

    // Start observers
    setupMutationObserver();
    setupResizeObserver();
    setupNavigationWatcher();

    log("Initialization complete");
  }

  /**
   * Listen for settings updates from the content script bridge (index.js).
   * Settings are sent via window.postMessage with type "cv-settings".
   */
  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    if (!event.data || event.data.type !== "cv-settings") return;

    const s = event.data.payload;
    if (!s) return;

    log("Received settings:", s);

    state.enabled = s.enabled ?? state.enabled;
    state.keepLastTurns = s.keepLastTurns ?? state.keepLastTurns;
    state.stepTurns = s.stepTurns ?? state.stepTurns;
    state.debug = s.debug ?? state.debug;

    if (!state.enabled) {
      // Restore all turns and hide panel
      if (state.turnContainer) {
        restoreAllDetachedTurns();
      }
      if (state.panel) state.panel.style.display = "none";
    } else {
      applyVirtualization();
    }
  });

  // Kick off initialization
  initialize();
})();
