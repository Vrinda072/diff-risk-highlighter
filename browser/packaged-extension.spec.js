// Tests the artifact we would actually ship: build the release ZIP, unpack it
// into a temp folder, load THAT folder into Chromium, and drive it on both
// GitHub layouts. github.com requests are answered from local markup, so this
// is the real extension with no network.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { test: base, expect, chromium } = require('@playwright/test');
const { build } = require('../scripts/package.js');
const { classicFile, reactFile, pageHtml, SAMPLE_FILES, LATE_FILE } = require('./github-pages.js');

const CONSENT_URL = 'https://github.com/acme/demo/pull/8/files';
const CONSENT_FILE = {
  path: 'app/pagination.py',
  hunks: [
    { removed: ['    if page == 0: return []'], added: ['    return first_page'] },
    { removed: ['    if page == 10: return []'], added: ['    return last_page'] },
  ],
};
const LAYOUTS = {
  classic: { url: 'https://github.com/acme/demo/pull/1/files', render: classicFile, list: '#files' },
  react: { url: 'https://github.com/acme/demo/pull/2/changes', render: reactFile, list: '[data-testid="progressive-diffs-list"]' },
};

const test = base.extend({
  ext: [
    async ({}, use) => {
      const { zip, files } = build();
      const unpacked = fs.mkdtempSync(path.join(os.tmpdir(), 'driskh-zip-'));
      execFileSync('unzip', ['-q', zip, '-d', unpacked]);
      const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'driskh-profile-'));
      const context = await chromium.launchPersistentContext(profile, {
        ...(process.env.PACKAGED_CHROMIUM_PATH ? { executablePath: process.env.PACKAGED_CHROMIUM_PATH } : { channel: 'chromium' }),
        headless: true,
        args: [`--disable-extensions-except=${unpacked}`, `--load-extension=${unpacked}`],
      });
      await context.route(/^https?:\/\//, (route) => {
        const url = route.request().url();
        if (url === CONSENT_URL) return route.fulfill({ contentType: 'text/html', body: pageHtml('classic', [CONSENT_FILE]) });
        const layout = Object.keys(LAYOUTS).find((k) => url === LAYOUTS[k].url);
        if (layout) return route.fulfill({ contentType: 'text/html', body: pageHtml(layout, SAMPLE_FILES) });
        return route.abort();
      });
      let [worker] = context.serviceWorkers();
      if (!worker) worker = await context.waitForEvent('serviceworker');
      await use({ context, worker, unpacked, files });
      await context.close();
      fs.rmSync(unpacked, { recursive: true, force: true });
      fs.rmSync(profile, { recursive: true, force: true });
    },
    { scope: 'worker' },
  ],
});

test('the ZIP holds exactly the runtime files', async ({ ext }) => {
  const found = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else found.push(path.relative(ext.unpacked, full).split(path.sep).join('/'));
    }
  })(ext.unpacked);
  // Chromium may add its own _metadata folder to a loaded extension.
  expect(found.filter((f) => !f.startsWith('_metadata/')).sort()).toEqual([...ext.files].sort());
});

test('the service worker starts from the packaged files', async ({ ext }) => {
  const info = await ext.worker.evaluate(() => ({
    name: chrome.runtime.getManifest().name,
    explainLoaded: typeof self.DriskhExplain,
  }));
  expect(info).toEqual({ name: 'Diff Risk Highlighter', explainLoaded: 'object' });
});

for (const [layout, cfg] of Object.entries(LAYOUTS)) {
  test(`${layout} layout: review plan explains priorities, updates, and shows scan limits`, async ({ ext }) => {
    const page = await ext.context.newPage();
    await page.goto(cfg.url);
    const plan = page.locator('.driskh-review-plan');
    await plan.locator('summary').press('Enter');
    await expect(plan).toHaveAttribute('open', '');
    const cards = plan.locator('li');
    await expect(plan).toContainText('3 loaded hunks scanned.');
    await expect(plan).toContainText('This is not full PR coverage.');
    await expect(cards).toHaveCount(2);
    await expect(cards.nth(0)).toContainText('HIGH');
    await expect(cards.nth(1)).toContainText('Check existing callers');

    const late = [LATE_FILE,
      { ...LATE_FILE, path: 'src/AnotherRetry.java' },
      { ...LATE_FILE, path: 'src/LastRetry.java' }];
    await page.evaluate(([selector, html]) => {
      document.querySelector(selector).insertAdjacentHTML('beforeend', html);
    }, [cfg.list, late.map(cfg.render).join('')]);
    await expect(plan).toHaveAttribute('open', '');
    await expect(plan).toContainText('6 loaded hunks scanned.');
    await expect(cards).toHaveCount(3);
    await expect(cards.nth(1)).toContainText('Check what happens if this operation fails.');
    await expect(cards.nth(2)).toContainText('AnotherRetry.java');

    await plan.getByRole('button', { name: 'Jump to src/Retry.java', exact: true }).press('Enter');
    await expect(plan).not.toHaveAttribute('open');
    const retry = page.locator('tr[data-driskh-file="src/Retry.java"]');
    await expect(retry.locator('.driskh-badge')).toBeFocused();
    await retry.getByRole('button', { name: 'Checked', exact: true }).press('Space');
    await plan.locator('summary').press('Enter');
    await expect(cards).toHaveCount(3);
    await expect(plan.getByRole('button', { name: 'Jump to src/Retry.java', exact: true })).toHaveCount(0);
    await expect(cards.nth(2)).toContainText('LastRetry.java');

    await page.close();
  });

  test(`${layout} layout: walk the review queue without AI or posting a review`, async ({ ext }) => {
    const page = await ext.context.newPage();
    const unexpectedRequests = [];
    page.on('request', (request) => {
      if (request.method() !== 'GET' || !request.url().startsWith('https://github.com/')) unexpectedRequests.push(request.url());
    });
    await page.goto(cfg.url);
    const next = page.getByRole('button', { name: 'Next unchecked' });
    const progress = page.getByRole('status');
    const high = page.locator('.driskh-badge--high').first();
    const medium = page.locator('.driskh-badge--medium');
    const checked = page.getByRole('button', { name: 'Checked', exact: true });
    await expect(progress).toHaveText('0/2 flags checked');
    await next.press('Enter');
    await expect(high).toBeFocused();
    await expect(high).toHaveAttribute('aria-expanded', 'true');
    await checked.first().press('Space');
    await expect(checked.first()).toHaveAttribute('aria-pressed', 'true');
    await expect(checked.first()).toBeFocused();
    await expect(progress).toHaveText('1/2 flags checked');

    await page.evaluate(([sel, html]) => document.querySelector(sel).insertAdjacentHTML('beforeend', html), [cfg.list, cfg.render(LATE_FILE)]);
    await expect(progress).toHaveText('1/3 flags checked');
    await next.click();
    const lateBadge = page.locator('[data-driskh-file="src/Retry.java"] .driskh-badge');
    await expect(lateBadge).toBeFocused(); // A late high flag still precedes medium.
    await page.locator('[data-driskh-file="src/Retry.java"]').getByRole('button', { name: 'Checked', exact: true }).click();
    await next.click();
    await expect(medium).toBeFocused();
    await page.locator('tr[data-driskh-level="medium"]').getByRole('button', { name: 'Checked', exact: true }).click();
    await expect(progress).toHaveText('3/3 flags checked');
    await expect(next).toBeDisabled();

    await checked.first().click();
    await expect(progress).toHaveText('2/3 flags checked');
    await next.click();
    await expect(high).toBeFocused();
    await page.locator('#driskh-summary-bar .driskh-switch').click();
    await expect(next).toBeHidden();
    await page.locator('#driskh-summary-bar .driskh-switch').click();
    await expect(progress).toHaveText('2/3 flags checked');

    await page.reload();
    await expect(progress).toHaveText('0/2 flags checked');
    expect(unexpectedRequests).toEqual([]);
    await page.close();
  });

  test(`${layout} layout: scan, lazy load, toggle, remount, tab switch, settles`, async ({ ext }) => {
    const page = await ext.context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => m.type() === 'error' && /chrome-extension/.test(m.location().url || '') && errors.push(m.text()));
    await page.goto(cfg.url);

    const bar = page.locator('#driskh-summary-bar');
    const pill = (level) => bar.locator(`.driskh-count--${level} b`);
    const counts = async (high, medium, low) => {
      await expect(pill('high')).toHaveText(String(high));
      await expect(pill('medium')).toHaveText(String(medium));
      await expect(pill('low')).toHaveText(String(low));
    };
    // The real content script, injected by Chromium from the unpacked ZIP.
    await counts(1, 1, 1);
    await expect(page.locator('.driskh-badge--high')).toHaveCount(1);
    await expect(page.locator('.driskh-badge--medium')).toHaveCount(1);
    await expect(page.locator('.driskh-explain-btn')).toHaveCount(1);

    // A file GitHub loads later gets scanned and added to the summary.
    await page.evaluate(([sel, html]) => document.querySelector(sel).insertAdjacentHTML('beforeend', html), [cfg.list, cfg.render(LATE_FILE)]);
    await counts(2, 1, 1);
    await expect(page.locator('.driskh-badge--high')).toHaveCount(2);

    const toggle = bar.locator('.driskh-switch');
    await toggle.click();
    await expect(page.locator('.driskh-badge').first()).toBeHidden();
    await toggle.click();
    await expect(page.locator('.driskh-badge').first()).toBeVisible();

    // The page re-renders and throws our bar away: it must come back, filled.
    await page.evaluate(() => {
      document.getElementById('driskh-summary-bar').remove();
      document.body.appendChild(document.createElement('span'));
    });
    await counts(2, 1, 1);

    // Leaving the Files tab without a reload removes the bar; returning restores it.
    await page.evaluate(() => {
      history.pushState(null, '', location.pathname.replace(/\/(files|changes)$/, ''));
      document.body.appendChild(document.createElement('span'));
    });
    await expect(bar).toHaveCount(0);
    await page.evaluate((url) => {
      history.pushState(null, '', url);
      document.body.appendChild(document.createElement('span'));
    }, cfg.url);
    await counts(2, 1, 1);

    // Idle page: no DOM writes should keep happening (self-retrigger loop).
    await page.waitForTimeout(600);
    const mutations = await page.evaluate(
      () =>
        new Promise((resolve) => {
          let n = 0;
          const observer = new MutationObserver((list) => (n += list.length));
          observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
          setTimeout(() => {
            observer.disconnect();
            resolve(n);
          }, 1500);
        })
    );
    expect(mutations).toBe(0);

    // With no provider chosen, Explain says so (and opens the options page).
    const opened = ext.context.waitForEvent('page', (p) => p.url().includes('options.html'));
    await page.locator('.driskh-explain-btn').first().click();
    await expect(page.locator('.driskh-explain-error').first()).toContainText(/options/i);
    const options = await opened;
    await expect(options.getByRole('heading', { name: 'Explain settings' })).toBeVisible();
    await options.close();

    expect(errors).toEqual([]);
    await page.close();
  });
}

test('the shipped manifest grants no site access up front', async ({ ext }) => {
  const info = await ext.worker.evaluate(async () => ({
    required: chrome.runtime.getManifest().host_permissions || [],
    granted: (await chrome.permissions.getAll()).origins.filter((o) => !o.startsWith('https://github.com/')),
    optional: chrome.runtime.getManifest().optional_host_permissions,
  }));
  expect(info.required).toEqual([]);
  expect(info.granted).toEqual([]);
  expect(info.optional).toHaveLength(4);
});

test('keyboard: open a badge for its reason, mark it, close it', async ({ ext }) => {
  await ext.worker.evaluate(() => chrome.storage.local.clear());
  const page = await ext.context.newPage();
  await page.goto(LAYOUTS.classic.url);
  const badge = page.locator('.driskh-badge--high').first();
  await expect(badge).toHaveAccessibleName(/high risk: .*SQL/i);
  await expect(badge).toHaveAttribute('aria-expanded', 'false');

  await badge.focus();
  await page.keyboard.press('Enter');
  await expect(badge).toHaveAttribute('aria-expanded', 'true');
  const panel = page.locator('.driskh-reason');
  await expect(panel).toContainText(/SQL query construction/);

  await panel.getByRole('button', { name: 'Not useful' }).press('Enter');
  await expect(panel.getByRole('button', { name: 'Not useful' })).toHaveAttribute('aria-pressed', 'true');
  await panel.getByRole('button', { name: 'Useful', exact: true }).press('Enter'); // changing your mind replaces it
  await expect
    .poll(async () => (await ext.worker.evaluate(() => chrome.storage.local.get('driskhFeedback'))).driskhFeedback)
    .toMatchObject([{ verdict: 'useful', level: 'high', file: 'src/UserDao.java', pr: '/acme/demo/pull/1' }]);

  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(badge).toBeFocused();

  const options = await ext.context.newPage();
  await options.goto(`chrome-extension://${new URL(ext.worker.url()).host}/src/options.html`);
  await expect(options.locator('#feedbackCount')).toContainText('1 saved on this computer: 1 useful, 0 not useful');
  const [download] = await Promise.all([options.waitForEvent('download'), options.locator('#exportFeedback').click()]);
  const exported = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
  expect(exported.feedback).toHaveLength(1);
  await options.close();
  await page.close();
});

test('Explain names the provider and will not call it without permission', async ({ ext }) => {
  await ext.worker.evaluate(() => chrome.storage.local.clear());
  const outside = [];
  ext.context.on('request', (r) => /googleapis|anthropic|11434/.test(r.url()) && outside.push(r.url()));
  const page = await ext.context.newPage();
  await page.goto(LAYOUTS.classic.url);
  const button = page.locator('.driskh-explain-btn').first();
  await expect(button).toHaveText('Explain');

  await ext.worker.evaluate(() => chrome.storage.local.set({ driskhSettings: { provider: 'gemini', geminiKey: 'AIza-test' } }));
  await expect(button).toHaveText('Explain · Gemini'); // updates live
  await expect(button).toHaveAttribute('title', /Google/);

  // Close leftover tabs so the options page this click opens is a fresh one.
  for (const other of ext.context.pages()) if (other !== page) await other.close();
  const opened = ext.context.waitForEvent('page', (p) => p.url().includes('options.html'));
  page.once('dialog', (dialog) => dialog.accept());
  await button.click();
  await expect(page.locator('.driskh-explain-error').first()).toContainText(/Allow access/);
  // Wait for the options page it opens: with Gemini chosen, that page must not
  // contact Ollama either (it once did, which only showed up intermittently).
  const options = await opened;
  await options.waitForLoadState('networkidle');
  await options.waitForTimeout(500);
  expect(outside).toEqual([]);
  await options.close();
  await page.close();
});

test('per-hunk cloud approval: a page script and Cancel send nothing; only the approved hunk is shared', async ({ ext }) => {
  await ext.worker.evaluate(() => {
    self.privacyOriginal = { originFor: self.DriskhExplain.originFor, fetch: self.fetch };
    self.privacyCalls = [];
    self.DriskhExplain.originFor = () => null; // provider host grants are covered separately
    self.fetch = async (url, opts) => {
      self.privacyCalls.push({ url, body: opts.body });
      const result = String(url).includes('googleapis')
        ? { candidates: [{ content: { parts: [{ text: 'Check the pagination boundary.' }] } }] }
        : { content: [{ type: 'text', text: 'Check the pagination boundary.' }] };
      return new Response(JSON.stringify(result), { status: 200 });
    };
    return chrome.storage.local.set({ driskhSettings: { provider: 'gemini', geminiKey: 'test-only' } });
  });
  const calls = () => ext.worker.evaluate(() => self.privacyCalls);
  const page = await ext.context.newPage();
  try {
    await page.goto(CONSENT_URL);
    const buttons = page.locator('.driskh-explain-btn');
    await expect(buttons).toHaveCount(2);
    const selected = buttons.first();
    await expect(selected).toHaveText('Explain · Gemini');
    let scriptedPrompts = 0;
    const rejectScripted = (dialog) => { scriptedPrompts++; void dialog.dismiss(); };
    page.on('dialog', rejectScripted);
    await selected.evaluate((e) => e.click());
    expect(await calls()).toEqual([]);
    expect(scriptedPrompts).toBe(0);
    page.off('dialog', rejectScripted);

    let ask;
    page.once('dialog', (dialog) => { ask = dialog.message(); void dialog.dismiss(); });
    await selected.press('Enter');
    expect(ask).toMatch(/app\/pagination\.py.*@@ -1,5 \+1,5 @@.*Google \(Gemini\)/);
    expect(ask).toMatch(/Cancel sends nothing/);
    expect(await calls()).toEqual([]);

    page.once('dialog', (dialog) => { ask = dialog.message(); void dialog.accept(); });
    await selected.press('Enter');
    await expect(page.getByText('Check the pagination boundary.')).toBeVisible();
    const first = await calls();
    expect(first).toHaveLength(1);
    expect(first[0].url).toContain('generativelanguage.googleapis.com');
    expect(first[0].body).toContain('first_page');
    expect(first[0].body).not.toContain('last_page');

    await ext.worker.evaluate(() => chrome.storage.local.set({ driskhSettings: { provider: 'anthropic', anthropicKey: 'test-only' } }));
    const second = page.locator('.driskh-explain-btn');
    await expect(second).toHaveText('Explain · Claude');
    page.once('dialog', (dialog) => { ask = dialog.message(); void dialog.dismiss(); });
    await second.press('Enter');
    expect(ask).toMatch(/app\/pagination\.py.*@@ -11,5 \+11,5 @@.*Anthropic \(Claude\)/);
    expect(await calls()).toHaveLength(1);
  } finally {
    await page.close();
    await ext.worker.evaluate(async () => {
      self.DriskhExplain.originFor = self.privacyOriginal.originFor;
      self.fetch = self.privacyOriginal.fetch;
      await chrome.storage.local.clear();
    });
  }
});
