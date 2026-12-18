// Diff Risk Highlighter — content script (through Milestone 5: optional
// LLM explanations)
//
// GitHub's PR tabs (Conversation / Files changed / Commits) may be a full
// page reload or a Turbo-morphed SPA transition depending on session state
// (see docs/github-diff-dom.md — only tested logged-out so far, where it
// was a full reload). Rather than assume one or the other, the manifest
// matches any `/pull/*` URL so a full reload always re-injects and
// re-runs this script, AND this script listens for Turbo's navigation
// events in case a logged-in session morphs the DOM instead without
// re-injecting anything.
//
// See docs/github-diff-dom.md for the selectors relied on below.

(function () {
  // /files is the classic (server-rendered table) UI; /changes is GitHub's
  // React rewrite of the same tab, rolled out platform-wide some time
  // between 2026-08-26 and 2026-09-23 (confirmed live against two
  // unrelated repos — see docs/github-diff-dom.md). /files still
  // client-redirects to /changes today, but matching both means this
  // doesn't silently stop working again if that redirect is ever removed
  // or a session lands on the classic UI for any reason.
  const FILES_TAB_PATH = /\/pull\/\d+\/(files|changes)(\/|$)/;

  function isFilesChangedPage() {
    return FILES_TAB_PATH.test(location.pathname);
  }

  // -----------------------------------------------------------------------
  // Enable/disable toggle, persisted via chrome.storage so it survives the
  // full-page-reload navigation confirmed in Milestone 1 (an in-memory-only
  // flag would reset on every PR tab switch).
  // -----------------------------------------------------------------------

  const STORAGE_KEY = 'driskhEnabled';
  let enabled = true; // optimistic default until storage responds, so the
  // very first paint isn't stuck in a disabled state on a slow read

  function setEnabled(/** @type {boolean} */ next, { persist = true } = {}) {
    enabled = next;
    document.documentElement.classList.toggle('driskh-disabled', !enabled);
    const box = /** @type {HTMLInputElement | null} */ (document.querySelector(`#${SUMMARY_BAR_ID} .driskh-toggle-input`));
    if (box) box.checked = enabled; // also reached via the toolbar button, not just the switch
    if (persist && chrome?.storage?.local) {
      chrome.storage.local.set({ [STORAGE_KEY]: enabled });
    }
    if (enabled) {
      fullScanNeeded = true;
      runProcessPage();
    }
  }

  // -----------------------------------------------------------------------
  // Hunk extraction
  // -----------------------------------------------------------------------

  // A hunk boundary ("@@ -a,b +c,d @@ ...") row is identified by its
  // td.blob-code-hunk cell; it's *not* a standalone row — it shares a <tr>
  // with an expand-up/expand-down link cell (or, for a wholly new/deleted
  // file, a pair of non-expandable line-number cells instead — same
  // td.blob-code-hunk marker either way). `data-hunk` on later rows marks
  // group membership, not a boundary, and is not used here (see
  // docs/github-diff-dom.md for the full writeup).
  //
  // `hunkCell` is carried on each hunk alongside `headerRow` so markHunk
  // can append a badge/button without needing to know which DOM shape
  // (classic table vs. the newer React grid below) produced this hunk.
  function extractHunksFromFile(/** @type {HTMLElement} */ fileEl, /** @type {Element} */ table) {
    const header = /** @type {HTMLElement | null} */ (fileEl.querySelector('.file-header'));
    const filePath =
      header?.dataset.path || fileEl.dataset.tagsearchPath || '(unknown path)';

    /** @type {Driskh.PageHunk[]} */
    const hunks = [];
    /** @type {Driskh.PageHunk | null} */
    let current = null;

    for (const row of /** @type {NodeListOf<HTMLElement>} */ (table.querySelectorAll('tr'))) {
      const hunkCell = /** @type {HTMLElement | null} */ (row.querySelector('td.blob-code-hunk'));
      if (hunkCell) {
        current = { filePath, headerRow: row, hunkCell, rows: [], addedLines: [], removedLines: [] };
        hunks.push(current);
        continue;
      }
      if (!current) continue; // stray row before any hunk boundary (shouldn't normally happen)

      current.rows.push(row);
      const addInner = row.querySelector('td.blob-code-addition .blob-code-inner');
      if (addInner) current.addedLines.push(addInner.textContent);
      const delInner = row.querySelector('td.blob-code-deletion .blob-code-inner');
      if (delInner) current.removedLines.push(delInner.textContent);
    }

    return hunks;
  }

  // GitHub's React rewrite of Files Changed (confirmed live 2026-09-23 —
  // see docs/github-diff-dom.md for the full DOM capture). Structurally
  // simpler than it first looks: despite the "grid" framing, every line —
  // boundary, context, addition, or deletion — is still exactly one
  // <tr class="diff-line-row">, in the same top-to-bottom order a classic
  // unified diff would produce. Only the selectors changed:
  //   - hunk boundary:  td.diff-hunk-cell        (was td.blob-code-hunk)
  //   - added line:     code.diff-text.addition  (was td.blob-code-addition)
  //   - removed line:   code.diff-text.deletion  (was td.blob-code-deletion)
  //   - line text:      .diff-text-inner         (was .blob-code-inner)
  // The badge/button is appended into the hunk's own flex row (alongside
  // GitHub's expand-up/down button) rather than the <td> directly, so it
  // lays out inline with the existing controls instead of wrapping onto
  // its own line below them.
  function extractHunksFromNewDiffTable(/** @type {Element} */ table, /** @type {string} */ filePath) {
    /** @type {Driskh.PageHunk[]} */
    const hunks = [];
    /** @type {Driskh.PageHunk | null} */
    let current = null;

    for (const row of /** @type {NodeListOf<HTMLElement>} */ (table.querySelectorAll('tr.diff-line-row'))) {
      const hunkTd = /** @type {HTMLElement | null} */ (row.querySelector('td.diff-hunk-cell'));
      if (hunkTd) {
        const hunkCell = /** @type {HTMLElement} */ (hunkTd.querySelector('div.d-flex.flex-row') || hunkTd);
        current = { filePath, headerRow: row, hunkCell, rows: [], addedLines: [], removedLines: [] };
        hunks.push(current);
        continue;
      }
      if (!current) continue;

      current.rows.push(row);
      const addInner = row.querySelector('td.diff-text-cell code.diff-text.addition .diff-text-inner');
      if (addInner) current.addedLines.push(addInner.textContent);
      const delInner = row.querySelector('td.diff-text-cell code.diff-text.deletion .diff-text-inner');
      if (delInner) current.removedLines.push(delInner.textContent);
    }

    return hunks;
  }

  // -----------------------------------------------------------------------
  // Visual markers: colored left edge (inset box-shadow, so it never
  // changes row width/layout) + a small badge on the hunk's own header
  // row. Low-risk hunks are left untouched — the point is to draw the eye
  // to the few hunks that need it, not to paint every row a color.
  // -----------------------------------------------------------------------

  let nextHunkId = 0;
  // Review progress is scoped to the loaded diff, not a verdict on a file or
  // a previous revision. A replaced row or page reload is unchecked again.
  const checkedRows = new WeakSet();
  /** @type {WeakMap<HTMLElement, (open: boolean) => void>} */
  const openers = new WeakMap();
  /** @type {WeakMap<HTMLElement, string>} */
  const reviewChecks = new WeakMap();
  /** @type {Map<string, string>} */
  const checkBySignal = new Map([
    ['error-handling', 'Check what happens if this operation fails. Look for a test of that failure path.'],
    ['boundary', 'Check the value just below, at, and just above the changed boundary.'],
    ['signature', 'Check existing callers and tests for the changed arguments or defaults.'],
    ['weakened-test', 'Identify what the previous test guaranteed and check that another test still covers it.'],
    ['condition', 'Compare which inputs take this branch before and after. Look for a test of a changed case.'],
    ['concurrency', 'Check which state is shared and where the code protects updates to it.'],
    ['sql', 'Check that values are passed as parameters rather than built into query text.'],
    ['security', 'Check the intended access rules and whether existing tests still enforce them.'],
    ['security-in-test', 'Check that the updated test still verifies its original access rules.'],
    ['memory', 'Check the size and lifetime assumptions against the callers and tests.'],
    ['large-hunk', 'Pick one behavior this block changes and trace an existing test that covers it.'],
  ]);

  function markHunk(/** @type {Driskh.PageHunk} */ hunk, /** @type {Driskh.Assessment & {signal?: string}} */ result) {
    if (hunk.headerRow.dataset.driskhProcessed) return; // idempotent across rescans
    hunk.headerRow.dataset.driskhProcessed = 'true';
    hunk.headerRow.dataset.driskhLevel = result.level;
    hunk.headerRow.dataset.driskhReason = result.reason;
    hunk.headerRow.dataset.driskhFile = hunk.filePath;
    markedRows.add(hunk.headerRow);
    summaryStale = true;

    if (result.level === 'low') return;
    reviewChecks.set(hunk.headerRow, checkBySignal.get(result.signal || '') ||
      'Check the behavior that changed and identify a test that would fail if it changed unintentionally.');

    hunk.headerRow.id = `driskh-hunk-${nextHunkId++}`;

    const markClass = `driskh-edge-${result.level}`;
    hunk.headerRow.children[0] && hunk.headerRow.children[0].classList.add(markClass);
    for (const row of hunk.rows) {
      if (row.children[0]) row.children[0].classList.add(markClass);
    }

    const hunkCell = hunk.hunkCell;
    if (hunkCell && !hunkCell.querySelector('.driskh-badge')) {
      // A real button, so the reason is reachable by keyboard, touch and
      // screen readers, not only by hovering with a mouse.
      const badge = document.createElement('button');
      badge.type = 'button';
      badge.className = `driskh-badge driskh-badge--${result.level}`;
      badge.textContent = result.level.toUpperCase();
      badge.title = result.reason;
      badge.setAttribute('aria-label', `${result.level} risk: ${result.reason} Press to show details.`);
      badge.setAttribute('aria-expanded', 'false');
      badge.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleReason(hunk, result, badge);
      });
      hunkCell.appendChild(badge);
      openers.set(hunk.headerRow, (open) => {
        if (open && badge.getAttribute('aria-expanded') !== 'true') toggleReason(hunk, result, badge);
        badge.focus({ preventScroll: true });
      });

      // Milestone 5: fully optional, opt-in, high-risk-only. Nothing here
      // runs — and no network request happens anywhere — unless the user
      // clicks this button.
      if (result.level === 'high') {
        const explainBtn = document.createElement('button');
        explainBtn.type = 'button';
        explainBtn.className = 'driskh-explain-btn';
        labelExplainButton(explainBtn);
        explainBtn.addEventListener('click', (event) => {
          if (event.isTrusted) requestExplanation(hunk, result, explainBtn);
        });
        hunkCell.appendChild(explainBtn);
      }
    }
  }

  // Talks to src/background.js via chrome.runtime.sendMessage rather than
  // fetching directly, because a content script's fetch is subject to
  // GitHub's own CSP — a background service worker's isn't (see
  // background.js for the full reasoning). Which provider answers (Ollama,
  // Gemini, Anthropic) is chosen on the extension's options page.
  const NEEDS_SETUP = new Set(['not-configured', 'no-permission', 'no-api-key', 'invalid-api-key']);

  function showExplainError(/** @type {HTMLButtonElement} */ button, /** @type {string} */ message) {
    let note = button.parentElement && button.parentElement.querySelector('.driskh-explain-error');
    if (!note) {
      note = document.createElement('span');
      note.className = 'driskh-explanation driskh-explain-error';
      button.after(note);
    }
    note.textContent = message;
  }

  function requestExplanation(/** @type {Driskh.PageHunk} */ hunk, /** @type {Driskh.Assessment} */ result, /** @type {HTMLButtonElement} */ button) {
    const provider = explainProvider;
    const cloud = provider === 'gemini' ? 'Google (Gemini)' : provider === 'anthropic' ? 'Anthropic (Claude)' : '';
    if (cloud) {
      const header = (hunk.headerRow.textContent?.match(/@@[^@]*@@/) || [''])[0];
      const target = header ? `${hunk.filePath} (${header})` : hunk.filePath;
      // Native confirmation keeps the decision keyboard-accessible. Cancel
      // returns before the code is sent even to our own service worker.
      const approved = window.confirm(
        `Send the selected change in ${target} to ${cloud}?\n\n` +
        'This shares the file path, flag reason and up to 6,000 characters of added and removed code. ' +
        'Only continue if you have permission to share this code. Cancel sends nothing.'
      );
      if (!approved || !button.isConnected) return;
    }
    button.disabled = true;
    button.textContent = 'Thinking…';
    button.title = '';
    button.parentElement?.querySelector('.driskh-explain-error')?.remove();

    chrome.runtime.sendMessage(
      {
        type: 'driskh-explain',
        provider,
        cloudConfirmed: Boolean(cloud),
        hunk: {
          filePath: hunk.filePath,
          reason: result.reason,
          addedLines: hunk.addedLines,
          removedLines: hunk.removedLines,
        },
      },
      (response) => {
        if (chrome.runtime.lastError || !response) {
          resetExplainButton(button, 'Could not reach the extension background page.');
          showExplainError(button, 'Could not reach the extension. Try reloading it from chrome://extensions.');
          return;
        }

        if (response.error) {
          resetExplainButton(button, response.detail || response.message);
          showExplainError(button, response.message || `Explanation failed (${response.error}).`);
          if (NEEDS_SETUP.has(response.error)) chrome.runtime.sendMessage({ type: 'driskh-open-options' });
          return;
        }

        button.parentElement?.querySelector('.driskh-explain-error')?.remove();
        const note = document.createElement('span');
        note.className = 'driskh-explanation';
        note.textContent = `💡 ${response.explanation}`;
        button.replaceWith(note);
      }
    );
  }

  function resetExplainButton(/** @type {HTMLButtonElement} */ button, /** @type {string} */ title) {
    button.disabled = false;
    labelExplainButton(button);
    if (title) button.title = title;
  }

  // The button says which provider will get the hunk, so nobody sends code
  // somewhere without knowing it.
  /** @type {Record<string, string[]>} */
  const EXPLAIN_LABELS = {
    ollama: ['Explain · local', 'Sends the hunk to your local Ollama service. Use a local model to keep it on this computer.'],
    gemini: ['Explain · Gemini', 'Asks before sending this hunk to Google (Gemini).'],
    anthropic: ['Explain · Claude', 'Asks before sending this hunk to Anthropic.'],
    '': ['Explain', 'Choose a provider first. Nothing is sent until you do.'],
  };
  let explainProvider = '';

  function labelExplainButton(/** @type {HTMLButtonElement} */ button) {
    const [text, hint] = EXPLAIN_LABELS[explainProvider] || EXPLAIN_LABELS[''];
    button.textContent = text;
    button.title = hint;
    button.setAttribute('aria-label', `${text}. ${hint}`);
  }

  function setExplainProvider(/** @type {Record<string, any>} */ stored) {
    const settings = (stored && stored.driskhSettings) || {};
    explainProvider = settings.provider || (stored && stored.driskhApiKey ? 'anthropic' : '');
    /** @type {NodeListOf<HTMLButtonElement>} */
    (document.querySelectorAll('.driskh-explain-btn:not(:disabled)')).forEach((button) => labelExplainButton(button));
  }

  // -----------------------------------------------------------------------
  // Reason panel and local feedback
  // -----------------------------------------------------------------------

  const FEEDBACK_KEY = 'driskhFeedback';
  const FEEDBACK_LIMIT = 500;

  function toggleReason(/** @type {Driskh.PageHunk} */ hunk, /** @type {Driskh.Assessment} */ result, /** @type {HTMLButtonElement} */ badge) {
    const open = hunk.hunkCell.querySelector('.driskh-reason');
    if (open) {
      open.remove();
      badge.setAttribute('aria-expanded', 'false');
      return;
    }
    const panel = document.createElement('span');
    panel.className = 'driskh-reason';
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-label', 'Why this hunk was flagged');
    const text = document.createElement('span');
    text.textContent = result.reason;
    panel.appendChild(text);
    const checked = document.createElement('button');
    checked.type = 'button';
    checked.className = 'driskh-feedback-btn driskh-checked-btn';
    checked.textContent = 'Checked';
    checked.title = 'Track this hunk for this page only. Does not approve the pull request.';
    checked.setAttribute('aria-pressed', String(checkedRows.has(hunk.headerRow)));
    checked.addEventListener('click', (event) => {
      event.stopPropagation();
      if (checkedRows.has(hunk.headerRow)) checkedRows.delete(hunk.headerRow);
      else checkedRows.add(hunk.headerRow);
      checked.setAttribute('aria-pressed', String(checkedRows.has(hunk.headerRow)));
      updateReviewProgress(document.getElementById(SUMMARY_BAR_ID));
    });
    panel.appendChild(checked);
    for (const [verdict, label] of [['useful', 'Useful'], ['not-useful', 'Not useful']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'driskh-feedback-btn';
      button.dataset.verdict = verdict;
      button.textContent = label;
      button.title = 'Saved only in this browser. Export it from the extension options.';
      button.setAttribute('aria-pressed', 'false');
      button.addEventListener('click', (e) => {
        e.stopPropagation();
        saveFeedback(hunk, result, verdict);
        panel.querySelectorAll('.driskh-feedback-btn').forEach((b) => b.setAttribute('aria-pressed', String(b === button)));
      });
      panel.appendChild(button);
    }
    panel.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        panel.remove();
        badge.setAttribute('aria-expanded', 'false');
        badge.focus();
      }
    });
    badge.setAttribute('aria-expanded', 'true');
    hunk.hunkCell.appendChild(panel); // after Explain, so that button stays beside the badge
  }

  function saveFeedback(/** @type {Driskh.PageHunk} */ hunk, /** @type {Driskh.Assessment} */ result, /** @type {string} */ verdict) {
    if (!chrome?.storage?.local) return;
    const pr = location.pathname.replace(/\/(files|changes)(\/.*)?$/, '');
    const header = (hunk.headerRow.textContent.match(/@@[^@]*@@/) || [''])[0];
    const clip = (/** @type {string[]} */ lines) => lines.slice(0, 60).map((/** @type {string} */ l) => l.slice(0, 300));
    const entry = {
      key: `${pr}|${hunk.filePath}|${header}`,
      at: new Date().toISOString(),
      pr,
      file: hunk.filePath,
      header,
      level: result.level,
      reason: result.reason,
      verdict,
      removedLines: clip(hunk.removedLines),
      addedLines: clip(hunk.addedLines),
    };
    chrome.storage.local.get({ [FEEDBACK_KEY]: [] }, (stored) => {
      const saved = /** @type {{key: string}[]} */ (stored[FEEDBACK_KEY] || []);
      const others = saved.filter((/** @type {any} */ f) => f.key !== entry.key);
      chrome.storage.local.set({ [FEEDBACK_KEY]: [...others, entry].slice(-FEEDBACK_LIMIT) });
    });
  }

  // -----------------------------------------------------------------------
  // Sticky summary bar
  // -----------------------------------------------------------------------

  const SUMMARY_BAR_ID = 'driskh-summary-bar';

  function getOrCreateSummaryBar() {
    let bar = document.getElementById(SUMMARY_BAR_ID);
    if (bar) return bar;

    // #files is the classic UI's file-list container; the React rewrite
    // (see extractHunksFromNewDiffTable above) has no such element, so
    // fall back to its one page-wide diffs-list container instead.
    const anchor =
      document.getElementById('files') ||
      document.querySelector('[data-testid="progressive-diffs-list"]');
    if (!anchor || !anchor.parentElement) return null;

    bar = document.createElement('div');
    bar.id = SUMMARY_BAR_ID;
    // Sticks at the same offset as GitHub's own per-file sticky headers
    // (measured, not hardcoded, so it keeps working if GitHub's toolbar
    // height changes). It can cosmetically overlap the currently-stuck
    // file header for the height of this bar during scroll — a documented
    // tradeoff, not a layout break (see README Known Limitations). The
    // React rewrite has no .pr-toolbar at all, so this degrades to a
    // plain top:0 stick there rather than failing.
    const toolbar = document.querySelector('.pr-toolbar');
    const top = toolbar ? Math.round(toolbar.getBoundingClientRect().height) : 0;
    bar.style.top = `${top}px`;

    anchor.parentElement.insertBefore(bar, anchor);
    return bar;
  }

  const renderedHtml = new WeakMap();

  const MARKED_ROW = 'tr[data-driskh-level]';
  // Every rated hunk row, so the bar doesn't search the whole page on every
  // scan. A full scan rebuilds it from the page, which drops removed rows.
  /** @type {Set<HTMLElement>} */
  let markedRows = new Set();
  let summaryStale = true;

  /** @type {WeakMap<HTMLElement, HTMLElement[]>} */
  const reviewQueue = new WeakMap();

  const PLAN_SIZE = 3;

  function updateReviewPlan(/** @type {HTMLElement} */ bar, /** @type {HTMLElement[]} */ remaining) {
    const list = bar.querySelector('.driskh-plan-items');
    if (!list) return;
    const items = remaining.slice(0, PLAN_SIZE).map((row) => `
      <li>
        <button type="button" class="driskh-feedback-btn driskh-plan-jump" data-driskh-target="${escapeHtml(row.id).replaceAll('"', '&quot;')}">
          Jump to ${escapeHtml(row.dataset.driskhFile || 'changed block')}
        </button>
        <span class="driskh-plan-level">${escapeHtml((row.dataset.driskhLevel || '').toUpperCase())}</span>
        <p>${escapeHtml(row.dataset.driskhReason || '')}</p>
        <p><strong>Check:</strong> ${escapeHtml(reviewChecks.get(row) || 'Read this change in context.')}</p>
      </li>`).join('');
    const html = items ? `<ol>${items}</ol>` : '<p>No unchecked flags in the loaded diff. Continue reviewing the rest of the PR.</p>';
    // MutationObserver must see an idle page once the diff settles.
    if (planHtml.get(list) !== html) {
      planHtml.set(list, html);
      list.innerHTML = html;
    }
  }

  /** @type {WeakMap<Element, string>} */
  const planHtml = new WeakMap();

  function updateReviewProgress(/** @type {HTMLElement | null} */ bar) {
    if (!bar) return;
    const queue = (reviewQueue.get(bar) || []).filter((row) => row.isConnected);
    const remaining = queue.filter((row) => !checkedRows.has(row));
    const scanned = queue.length;
    updateReviewPlan(bar, remaining);
    const button = /** @type {HTMLButtonElement | null} */ (bar.querySelector('.driskh-review-next'));
    const progress = bar.querySelector('.driskh-review-progress');
    if (!button || !progress) return;
    button.disabled = remaining.length === 0;
    const label = `${scanned - remaining.length}/${scanned} flags checked`;
    if (progress.textContent !== label) progress.textContent = label;
  }

  function renderSummaryBar() {
    const headerRows = Array.from(markedRows).filter((row) => row.isConnected);

    // Even with nothing scanned yet (or highlighting off), keep a minimal
    // bar around so the toggle stays reachable — this is the one thing
    // that should never be skipped for performance, since it's how the
    // user gets back to "on".
    const bar = getOrCreateSummaryBar();
    if (!bar) return;

    /** @type {Record<string, number>} */
    const counts = { high: 0, medium: 0, low: 0 };
    /** @type {{id: string, label: string, reason: string}[]} */
    const highLinks = [];
    /** @type {HTMLElement[]} */
    const highRows = [];
    /** @type {HTMLElement[]} */
    const mediumRows = [];
    for (const row of headerRows) {
      const level = row.dataset.driskhLevel || 'low';
      counts[level] = (counts[level] || 0) + 1;
      if (level === 'high') highRows.push(row);
      if (level === 'medium') mediumRows.push(row);
    }
    // Files can arrive out of order. Read high then medium, in page order
    // within each level, without changing any engine scores.
    const inPageOrder = (/** @type {HTMLElement} */ a, /** @type {HTMLElement} */ b) =>
      a === b ? 0 : (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
    highRows.sort(inPageOrder);
    mediumRows.sort(inPageOrder);
    reviewQueue.set(bar, [...highRows, ...mediumRows].filter((row) => openers.has(row)));
    highRows.forEach((row, i) => {
      const label = (row.dataset.driskhFile || '').split('/').pop() || '';
      highLinks.push({ id: row.id || `driskh-hunk-${i}`, label, reason: row.dataset.driskhReason || '' });
    });

    const MAX_VISIBLE_LINKS = 8;
    // Two high hunks in one file would otherwise read identically ("context.rs",
    // "context.rs"), so repeats get a position suffix: "context.rs (1/2)".
    /** @type {Record<string, number>} */
    const labelTotals = {};
    highLinks.forEach((l) => { labelTotals[l.label] = (labelTotals[l.label] || 0) + 1; });
    /** @type {Record<string, number>} */
    const labelSeen = {};
    highLinks.forEach((l) => {
      if (labelTotals[l.label] > 1) {
        labelSeen[l.label] = (labelSeen[l.label] || 0) + 1;
        l.label = `${l.label} (${labelSeen[l.label]}/${labelTotals[l.label]})`;
      }
    });
    const visibleLinks = highLinks.slice(0, MAX_VISIBLE_LINKS);
    const overflow = highLinks.length - visibleLinks.length;
    const total = headerRows.length;

    const pill = (/** @type {Driskh.Level} */ level, /** @type {number} */ n) =>
      `<span class="driskh-pill driskh-pill--${level} driskh-count driskh-count--${level}${n === 0 ? ' driskh-pill--zero' : ''}"><b>${n}</b> ${level}</span>`;

    const meterHtml = ['high', 'medium', 'low']
      .filter((level) => counts[level] > 0)
      .map((level) => `<i class="driskh-meter-seg driskh-meter-seg--${level}" style="flex:${counts[level]}"></i>`)
      .join('');

    const statsHtml =
      total > 0
        ? `
      <span class="driskh-summary-counts">
        ${pill('high', counts.high)}${pill('medium', counts.medium)}${pill('low', counts.low)}
      </span>
      <span class="driskh-total">${total} hunk${total === 1 ? '' : 's'} scanned</span>
      <span class="driskh-meter" role="img" aria-label="${counts.high} high, ${counts.medium} medium, ${counts.low} low risk hunks of ${total}">${meterHtml}</span>
      ${
        visibleLinks.length > 0
          ? `<span class="driskh-summary-jumps"><span class="driskh-jump-label">Jump to</span>
              ${visibleLinks
                .map(
                  (l) =>
                    `<button type="button" class="driskh-jump-chip" data-driskh-target="${l.id}" title="${escapeHtml(l.reason)}">${escapeHtml(l.label)}</button>`
                )
                .join('')}
              ${overflow > 0 ? `<span class="driskh-jump-overflow">+${overflow} more</span>` : ''}
            </span>`
          : `<span class="driskh-summary-clear">Nothing here looks high-risk</span>`
      }`
        : `<span class="driskh-summary-counts driskh-summary-counts--empty">No readable hunks loaded yet</span>`;

    const nextHtml = `
      <span class="driskh-brand"><span class="driskh-brand-dot"></span>Diff Risk</span>
      ${statsHtml}
      <details class="driskh-review-plan">
        <summary>Review plan</summary>
        <div class="driskh-plan-body">
          <p>Up to three unchecked changes, high before medium. Ties follow the diff order.</p>
          <p><strong>${total} loaded hunk${total === 1 ? '' : 's'} scanned.</strong> This is not full PR coverage. Collapsed or unloaded diffs, binaries, and content the extension cannot read are not included. Unflagged changes can still matter.</p>
          <div class="driskh-plan-items"></div>
        </div>
      </details>
      ${highRows.length + mediumRows.length > 0 ? `<span class="driskh-review-queue">
        <button type="button" class="driskh-feedback-btn driskh-review-next">Next unchecked</button>
        <span class="driskh-review-progress" role="status"></span>
      </span>` : ''}
      <label class="driskh-switch" title="Show or hide risk highlighting">
        <input type="checkbox" class="driskh-toggle-input" />
        <span class="driskh-switch-track"></span>
        <span class="driskh-switch-label">Highlight</span>
      </label>
    `;

    // Rewriting innerHTML unconditionally would re-fire on every call even
    // when nothing actually changed (e.g. a rescan triggered by an
    // unrelated part of the page mutating) — skip the write, and the
    // reflow/paint that comes with it, when the content is identical.
    // Cached on the element, not in a closure: if React unmounts and
    // remounts the page, getOrCreateSummaryBar() makes a fresh, empty bar
    // and a closure-level cache would wrongly say "already rendered".
    //
    // The switch's checked state is deliberately NOT part of that HTML: if it
    // were, flipping it would change the HTML, re-render the bar, and replace
    // the very checkbox the user just clicked (dropping keyboard focus).
    // It's synced as a property instead.
    const syncToggle = () => {
      const box = /** @type {HTMLInputElement | null} */ (bar.querySelector('.driskh-toggle-input'));
      if (box) box.checked = enabled;
    };
    if (renderedHtml.get(bar) === nextHtml) {
      syncToggle();
      updateReviewProgress(bar);
      return;
    }
    const keepPlanOpen = !!bar.querySelector('.driskh-review-plan[open]');
    renderedHtml.set(bar, nextHtml);
    bar.innerHTML = nextHtml;
    const plan = /** @type {HTMLDetailsElement | null} */ (bar.querySelector('.driskh-review-plan'));
    if (plan) plan.open = keepPlanOpen;
    syncToggle();
    updateReviewProgress(bar);

    if (!bar.dataset.driskhClickBound) {
      bar.dataset.driskhClickBound = 'true';
      bar.addEventListener('click', (e) => {
        const clicked = /** @type {HTMLElement} */ (e.target);
        const planJump = /** @type {HTMLElement | null} */ (clicked.closest('.driskh-plan-jump'));
        if (planJump) {
          const row = (reviewQueue.get(bar) || []).find((item) =>
            item.isConnected && item.id === planJump.dataset.driskhTarget && !checkedRows.has(item));
          if (enabled && row) {
            bar.querySelector('.driskh-review-plan')?.removeAttribute('open');
            openers.get(row)?.(true);
            row.scrollIntoView({ block: 'center' });
          }
          return;
        }
        if (clicked.closest('.driskh-review-next')) {
          const row = (reviewQueue.get(bar) || []).find((item) => item.isConnected && !checkedRows.has(item));
          if (enabled && row) {
            openers.get(row)?.(true);
            row.scrollIntoView({ block: 'center' });
          }
          return;
        }
        const chip = /** @type {HTMLElement | null} */ (clicked.closest('.driskh-jump-chip'));
        if (!chip) return;
        const target = document.getElementById(chip.dataset.driskhTarget || '');
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
      bar.addEventListener('change', (e) => {
        const input = /** @type {HTMLInputElement} */ (e.target);
        if (input.classList.contains('driskh-toggle-input')) {
          setEnabled(input.checked);
        }
      });
    }
  }

  function escapeHtml(/** @type {string} */ str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  // -----------------------------------------------------------------------
  // Orchestration
  // -----------------------------------------------------------------------

  function injectStylesOnce() {
    if (document.getElementById('driskh-styles')) return;
    const style = document.createElement('style');
    style.id = 'driskh-styles';
    // Colors come from GitHub's own Primer CSS variables (so light, dark and
    // high-contrast themes all just work), with the light-theme hex as a
    // fallback if a variable is ever renamed.
    style.textContent = `
      :root {
        --driskh-high: var(--fgColor-danger, #cf222e);
        --driskh-high-bg: var(--bgColor-danger-muted, #ffebe9);
        --driskh-high-solid: var(--bgColor-danger-emphasis, #cf222e);
        --driskh-med: var(--fgColor-attention, #9a6700);
        --driskh-med-bg: var(--bgColor-attention-muted, #fff8c5);
        --driskh-med-solid: var(--bgColor-attention-emphasis, #bf8700);
        --driskh-low-solid: var(--borderColor-default, #d1d9e0);
        --driskh-muted: var(--fgColor-muted, #59636e);
      }

      /* left-edge stripe on every row of a flagged hunk (inset shadow, so it
         never changes layout) */
      .driskh-edge-high { box-shadow: inset 4px 0 0 0 var(--driskh-high-solid); }
      .driskh-edge-medium { box-shadow: inset 4px 0 0 0 var(--driskh-med-solid); }

      /* badge + explain button live in the hunk header's flex row */
      .driskh-badge {
        display: inline-flex;
        align-items: center;
        align-self: center;
        gap: 5px;
        margin-left: 10px;
        padding: 1px 8px 1px 6px;
        border-radius: 2em;
        font: 600 11px/18px var(--fontStack-system, -apple-system, 'Segoe UI', sans-serif);
        letter-spacing: 0.03em;
        cursor: default;
        white-space: nowrap;
      }
      button.driskh-badge { border: 0; cursor: pointer; }
      .driskh-badge::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
      .driskh-badge--high { background: var(--driskh-high-bg); color: var(--driskh-high); }
      .driskh-badge--medium { background: var(--driskh-med-bg); color: var(--driskh-med); }

      .driskh-explain-btn {
        align-self: center;
        margin-left: 8px;
        padding: 0 9px;
        border-radius: 2em;
        border: 1px solid var(--borderColor-default, #d1d9e0);
        background: var(--bgColor-default, #fff);
        color: var(--driskh-muted);
        font: 500 11px/18px var(--fontStack-system, -apple-system, 'Segoe UI', sans-serif);
        cursor: pointer;
        white-space: nowrap;
      }
      .driskh-explain-btn:hover:not(:disabled) { background: var(--bgColor-neutral-muted, #eaeef2); color: var(--fgColor-default, #1f2328); }
      .driskh-explain-btn:disabled { cursor: progress; opacity: 0.7; }
      .driskh-explanation {
        align-self: center;
        margin-left: 10px;
        max-width: 70ch;
        font: italic 12px/1.4 var(--fontStack-system, -apple-system, 'Segoe UI', sans-serif);
        color: var(--driskh-muted);
        white-space: normal;
      }

      .driskh-explain-error { color: var(--driskh-high); font-style: normal; }
      .driskh-reason {
        align-self: center;
        display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px;
        margin-left: 8px; padding: 4px 10px; max-width: 80ch;
        border: 1px solid var(--borderColor-default, #d1d9e0); border-radius: 8px;
        background: var(--bgColor-default, #fff); color: var(--fgColor-default, #1f2328);
        font: 12px/1.45 var(--fontStack-system, -apple-system, 'Segoe UI', sans-serif);
        white-space: normal;
      }
      .driskh-feedback-btn {
        padding: 0 9px; border-radius: 2em; cursor: pointer;
        border: 1px solid var(--borderColor-default, #d1d9e0); background: transparent;
        color: var(--driskh-muted); font: 500 11px/18px inherit;
      }
      .driskh-feedback-btn[aria-pressed='true'] {
        background: var(--bgColor-neutral-muted, #eaeef2); color: var(--fgColor-default, #1f2328); font-weight: 700;
      }
      .driskh-badge:focus-visible, .driskh-feedback-btn:focus-visible {
        outline: 2px solid var(--focus-outlineColor, #0969da); outline-offset: 2px;
      }

      /* summary bar */
      #${SUMMARY_BAR_ID} {
        position: sticky;
        z-index: 10;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px 12px;
        margin-bottom: 12px;
        padding: 8px 14px;
        border: 1px solid var(--borderColor-default, #d1d9e0);
        border-radius: 8px;
        background: var(--bgColor-muted, #f6f8fa);
        color: var(--fgColor-default, #1f2328);
        font: 12px/1.4 var(--fontStack-system, -apple-system, 'Segoe UI', sans-serif);
        box-shadow: 0 1px 0 rgba(31, 35, 40, 0.04);
      }
      .driskh-brand { display: inline-flex; align-items: center; gap: 7px; font-weight: 600; font-size: 13px; }
      .driskh-brand-dot {
        width: 10px; height: 10px; border-radius: 3px;
        background: linear-gradient(135deg, var(--driskh-high-solid) 0 50%, var(--driskh-med-solid) 50% 100%);
      }
      .driskh-summary-counts { display: inline-flex; gap: 6px; }
      .driskh-summary-counts--empty, .driskh-summary-clear, .driskh-total { color: var(--driskh-muted); }
      .driskh-pill {
        display: inline-flex; align-items: baseline; gap: 4px;
        padding: 1px 9px; border-radius: 2em; font-weight: 500;
      }
      .driskh-pill b { font-weight: 700; }
      .driskh-pill--high { background: var(--driskh-high-bg); color: var(--driskh-high); }
      .driskh-pill--medium { background: var(--driskh-med-bg); color: var(--driskh-med); }
      .driskh-pill--low { background: var(--bgColor-neutral-muted, #eaeef2); color: var(--driskh-muted); }
      .driskh-pill--zero { opacity: 0.55; }

      .driskh-meter {
        display: inline-flex; width: 72px; height: 8px; gap: 2px;
        border-radius: 4px; overflow: hidden;
      }
      .driskh-meter-seg { display: block; min-width: 4px; border-radius: 2px; }
      .driskh-meter-seg--high { background: var(--driskh-high-solid); }
      .driskh-meter-seg--medium { background: var(--driskh-med-solid); }
      .driskh-meter-seg--low { background: var(--driskh-low-solid); }

      .driskh-review-plan > summary { cursor: pointer; font-weight: 600; }
      .driskh-review-plan[open] { flex-basis: 100%; order: 1; }
      .driskh-plan-body { max-height: 37vh; overflow: auto; padding: 6px 12px; border: 1px solid var(--borderColor-default, #d0d7de); border-radius: 6px; }
      .driskh-plan-body p { margin: 5px 0; }
      .driskh-plan-body ol { margin: 8px 0; padding-inline-start: 22px; }
      .driskh-plan-body li + li { margin-top: 8px; }
      .driskh-plan-level { margin-inline-start: 8px; color: var(--driskh-muted); font-size: 11px; }
      .driskh-review-queue { display: inline-flex; align-items: center; gap: 6px; color: var(--driskh-muted); }
      .driskh-review-next:disabled { cursor: default; opacity: 0.55; }
      .driskh-summary-jumps { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 5px; }
      .driskh-jump-label { color: var(--driskh-muted); }
      .driskh-jump-chip {
        padding: 0 8px; border-radius: 2em; cursor: pointer;
        border: 1px solid var(--driskh-high-solid);
        background: var(--driskh-high-bg); color: var(--driskh-high);
        font: 500 11px/18px var(--fontStack-monospace, ui-monospace, monospace);
      }
      .driskh-jump-chip:hover { background: var(--driskh-high-solid); color: var(--fgColor-onEmphasis, #fff); }
      .driskh-jump-overflow { color: var(--driskh-muted); }
      .driskh-jump-chip:focus-visible, .driskh-explain-btn:focus-visible,
      .driskh-switch input:focus-visible + .driskh-switch-track {
        outline: 2px solid var(--focus-outlineColor, #0969da); outline-offset: 2px;
      }

      /* toggle switch */
      .driskh-switch {
        margin-left: auto; display: inline-flex; align-items: center; gap: 7px;
        color: var(--driskh-muted); cursor: pointer; user-select: none; -webkit-user-select: none;
      }
      .driskh-switch input { position: absolute; opacity: 0; width: 0; height: 0; }
      .driskh-switch-track {
        position: relative; width: 28px; height: 16px; border-radius: 8px;
        background: var(--driskh-low-solid); transition: background 0.15s;
      }
      .driskh-switch-track::after {
        content: ''; position: absolute; top: 2px; left: 2px; width: 12px; height: 12px;
        border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(0,0,0,.3);
        transition: transform 0.15s;
      }
      .driskh-switch input:checked + .driskh-switch-track { background: var(--bgColor-success-emphasis, #1f883d); }
      .driskh-switch input:checked + .driskh-switch-track::after { transform: translateX(12px); }

      /* Disabled: hide markers without discarding the data-driskh-* attributes,
         so re-enabling is instant (no re-scan) */
      html.driskh-disabled .driskh-edge-high,
      html.driskh-disabled .driskh-edge-medium { box-shadow: none; }
      html.driskh-disabled .driskh-badge,
      html.driskh-disabled .driskh-reason,
      html.driskh-disabled .driskh-explain-btn,
      html.driskh-disabled .driskh-explanation,
      html.driskh-disabled .driskh-summary-counts,
      html.driskh-disabled .driskh-total,
      html.driskh-disabled .driskh-meter,
      html.driskh-disabled .driskh-summary-jumps,
      html.driskh-disabled .driskh-review-queue,
      html.driskh-disabled .driskh-review-plan,
      html.driskh-disabled .driskh-summary-clear { display: none; }
    `;
    document.head.appendChild(style);
  }

  // Cheap early-exit: counting hunk-header cells is far cheaper than
  // walking every row, so a file whose count hasn't changed since its
  // last scan is skipped entirely. This matters at scale (100+ files) and
  // especially for individual huge files (thousands of rows) that are
  // otherwise re-walked on every unrelated DOM mutation.
  function countHunkHeaders(/** @type {Element} */ table) {
    return table.querySelectorAll('td.blob-code-hunk').length;
  }

  function assessAndMark(/** @type {Driskh.PageHunk} */ hunk) {
    // GitHub emits a trailing "expand to end of file" boundary row after a
    // file's last hunk: same boundary cell, but no @@ header and no lines
    // under it. Counting it as a scanned hunk inflated the summary ("2 hunks"
    // on a 1-hunk PR). Requires zero rows so a real hunk is never skipped.
    if (hunk.rows.length === 0 && hunk.addedLines.length === 0 && hunk.removedLines.length === 0) {
      hunk.headerRow.dataset.driskhProcessed = 'true';
      return;
    }
    const result = DiffRiskEngine.assessHunkDetailed({
      filePath: hunk.filePath,
      addedLines: hunk.addedLines,
      removedLines: hunk.removedLines,
    });
    markHunk(hunk, result);
  }

  const CLASSIC_FILE = '.file[data-tagsearch-path]';
  const REACT_TABLE = 'table[aria-label^="Diff for: "]';
  const FILE_CONTAINER = `${CLASSIC_FILE}, ${REACT_TABLE}`;
  const SCAN_DELAY_MS = 150;
  const SWEEP_AFTER_QUIET_MS = 1000;

  // The file containers that changed since the last scan. A huge pull request
  // streams in file by file, and rescanning every file each time made the
  // work grow with the square of the number of files.
  /** @type {Set<Element>} */
  const changedFiles = new Set();
  let fullScanNeeded = true;

  function noteMutations(/** @type {MutationRecord[]} */ records) {
    for (const record of records) {
      const inside = record.target instanceof Element ? record.target.closest(FILE_CONTAINER) : null;
      if (inside) changedFiles.add(inside);
      for (const node of record.addedNodes) {
        if (inside || !(node instanceof Element)) continue;
        if (node.matches(FILE_CONTAINER)) changedFiles.add(node);
        else if (node.firstElementChild) node.querySelectorAll(FILE_CONTAINER).forEach((file) => changedFiles.add(file));
      }
      for (const node of record.removedNodes) {
        if (node instanceof Element && (node.matches(MARKED_ROW) || node.querySelector(MARKED_ROW))) summaryStale = true;
      }
    }
  }

  // Classic server-rendered table (see extractHunksFromFile) and GitHub's
  // React rewrite (see extractHunksFromNewDiffTable). A container whose hunk
  // count hasn't changed since its last scan is skipped without walking rows.
  function scanFile(/** @type {HTMLElement} */ container) {
    const isReact = container.matches(REACT_TABLE);
    const table = isReact ? container : container.querySelector('table.diff-table');
    if (!table) return; // binary file, or diff collapsed behind "Load diff"/lazy-loaded fragment

    const currentHunkCount = isReact ? table.querySelectorAll('td.diff-hunk-cell').length : countHunkHeaders(table);
    if (currentHunkCount === Number(container.dataset.driskhHunkCount || 0)) return;
    container.dataset.driskhHunkCount = String(currentHunkCount);

    const hunks = isReact
      ? extractHunksFromNewDiffTable(table, (table.getAttribute('aria-label') || '').replace(/^Diff for:\s*/, '') || '(unknown path)')
      : extractHunksFromFile(container, table);
    for (const hunk of hunks) {
      if (!hunk.headerRow.dataset.driskhProcessed) assessAndMark(hunk);
    }
  }

  function processPage() {
    if (!isFilesChangedPage()) {
      // GitHub navigates between PR tabs without a full reload, and the
      // bar's parent can outlive the Files tab — don't leave it behind.
      document.getElementById(SUMMARY_BAR_ID)?.remove();
      changedFiles.clear();
      fullScanNeeded = true;
      return;
    }

    const files = fullScanNeeded
      ? Array.from(document.querySelectorAll(FILE_CONTAINER))
      : Array.from(changedFiles).filter((file) => file.isConnected);
    if (fullScanNeeded && files.length === 0) return; // still loading

    injectStylesOnce();

    if (enabled) {
      for (const file of files) scanFile(/** @type {HTMLElement} */ (file));
    }
    if (fullScanNeeded) {
      markedRows = new Set(/** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll(MARKED_ROW)));
      summaryStale = true;
    }
    changedFiles.clear();
    fullScanNeeded = false;

    if (summaryStale || !document.getElementById(SUMMARY_BAR_ID)) {
      renderSummaryBar();
      summaryStale = false;
    }
  }

  // Also catches GitHub's own lazy-loaded diff content: large/collapsed
  // files load their table via an <include-fragment> that swaps in real
  // markup later (on "Load diff" click, or automatically for some files)
  // — confirmed live against a real PR where a 2,848-line deletion loaded
  // this way and was correctly picked up on the next scheduled scan.
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let sweepTimer;
  const observer = new MutationObserver((records) => {
    noteMutations(records);
    scheduleScan();
    // Safety net: once the page goes quiet, look at everything once, so a
    // change the bookkeeping above misses is still picked up.
    clearTimeout(sweepTimer);
    sweepTimer = setTimeout(() => {
      fullScanNeeded = true;
      runProcessPage();
    }, SWEEP_AFTER_QUIET_MS);
  });

  // processPage's own writes (badges, dataset flags, the summary bar)
  // are themselves childList/subtree mutations, so the observer above
  // would otherwise react to its own output — confirmed live: without
  // this guard, an idle PR page with nothing actually changing still
  // ran dozens of scans in a few seconds, forever, because rewriting the
  // summary bar's innerHTML re-triggered the very observer watching for
  // that rewrite. Disconnecting for the duration of our own synchronous
  // write (and reconnecting right after — nothing else can run in
  // between, JS is single-threaded) breaks the self-triggering loop
  // without missing any genuine external mutation.
  function runProcessPage() {
    noteMutations(observer.takeRecords()); // disconnect() would drop them
    observer.disconnect();
    try {
      processPage();
    } finally {
      observer.observe(document.documentElement, { childList: true, subtree: true });
    }
  }

  let scanScheduled = false;
  function scheduleScan() {
    if (scanScheduled) return;
    scanScheduled = true;
    setTimeout(() => {
      scanScheduled = false;
      runProcessPage();
    }, SCAN_DELAY_MS);
  }

  // Read the saved on/off state only now that `observer` and `scheduleScan`
  // exist — setEnabled() calls runProcessPage(), which needs both.
  if (chrome?.storage?.local) {
    chrome.storage.local.get({ [STORAGE_KEY]: true }, (result) => {
      setEnabled(result[STORAGE_KEY] !== false, { persist: false });
    });
    chrome.storage.local.get(['driskhSettings', 'driskhApiKey'], setExplainProvider);
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes[STORAGE_KEY]) {
        setEnabled(changes[STORAGE_KEY].newValue !== false, { persist: false });
      }
      if (changes.driskhSettings || changes.driskhApiKey) {
        chrome.storage.local.get(['driskhSettings', 'driskhApiKey'], setExplainProvider);
      }
    });
  }

  const scanEverything = () => {
    fullScanNeeded = true;
    scheduleScan();
  };
  document.addEventListener('turbo:load', scanEverything);
  document.addEventListener('turbo:frame-load', scanEverything);

  observer.observe(document.documentElement, { childList: true, subtree: true });

  scheduleScan();
})();
