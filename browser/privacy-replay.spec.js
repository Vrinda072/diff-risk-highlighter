// An offline replay for Chromium builds without native extension loading.
// It executes the ZIP's actual content scripts and worker, with Chrome's bridge mocked.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { test, expect, chromium } = require('@playwright/test');
const { build } = require('../scripts/package.js');
const { pageHtml } = require('./github-pages.js');

const URL = 'https://github.com/acme/demo/pull/8/files';
const FILE = { path: 'app/pagination.py', hunks: [
  { removed: ['    if page == 0: return []'], added: ['    return first_page'] },
  { removed: ['    if page == 10: return []'], added: ['    return last_page'] },
] };

test('packaged privacy replay: native consent chooses one hunk and worker enforces provider', async () => {
  const executablePath = process.env.PACKAGED_CHROMIUM_PATH;
  test.skip(!executablePath, 'Optional replay for a Chromium build without native extension loading');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'driskh-privacy-replay-'));
  let browser;
  try {
    execFileSync('unzip', ['-q', build().zip, '-d', dir]);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    expect(manifest.permissions).toEqual(['storage']);
    expect(manifest.host_permissions).toBeUndefined();
    expect(manifest.optional_host_permissions).toHaveLength(4);
    const state = { driskhSettings: { provider: 'gemini', geminiKey: 'fixture-key' } };
    const getURL = (p) => 'chrome-extension://fixture/' + p;
    const outside = [];
    let listener;
    const noop = { addListener() {} };
    const scope = vm.createContext({
      chrome: {
        runtime: { onMessage: { addListener(fn) { listener = fn; } }, getURL },
        storage: { local: { get: async () => state }, onChanged: noop },
        permissions: { contains: async () => true },
        action: { onClicked: noop, setBadgeText() {}, setBadgeBackgroundColor() {} },
      },
      fetch: async (url, req) => {
        outside.push({ url, body: req.body });
        return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Check the pagination boundary.' }] } }] }) };
      },
    });
    scope.self = scope;
    scope.importScripts = (script) => vm.runInContext(fs.readFileSync(path.join(dir, 'src', script), 'utf8'), scope);
    vm.runInContext(fs.readFileSync(path.join(dir, manifest.background.service_worker), 'utf8'), scope);
    const send = (message, senderUrl = URL) => new Promise((resolve) => {
      if (!listener(message, { url: senderUrl }, resolve)) resolve(undefined);
    });
    const hunk = { filePath: FILE.path, addedLines: ['    return first_page'] };
    expect(await send({ type: 'driskh-explain', provider: 'gemini', hunk })).toMatchObject({ error: 'confirmation-required' });
    expect(await send({ type: 'driskh-explain', provider: 'anthropic', cloudConfirmed: true, hunk })).toMatchObject({ error: 'provider-changed' });
    expect(await send({ type: 'driskh-test-provider', hunk })).toBeUndefined();
    expect(outside).toEqual([]);

    browser = await chromium.launch({ executablePath, headless: true });
    const page = await browser.newPage();
    await page.route('**/*', (route) => route.request().url() === URL
      ? route.fulfill({ contentType: 'text/html', body: pageHtml('classic', [FILE]) }) : route.abort());
    await page.exposeFunction('testWorker', (message) => send(message));
    await page.addInitScript((stored) => {
      globalThis.chrome = {
        runtime: { sendMessage: (message, callback) => { void globalThis.testWorker(message).then(callback); } },
        storage: { local: { get: (keys, callback) => callback(stored) }, onChanged: { addListener() {} } },
      };
    }, state);
    await page.goto(URL);
    for (const file of manifest.content_scripts[0].js) await page.addScriptTag({ path: path.join(dir, file) });
    const buttons = page.locator('.driskh-explain-btn');
    await expect(buttons).toHaveCount(2);
    const chosen = buttons.first();
    await expect(chosen).toHaveText('Explain · Gemini');
    let scriptedPrompts = 0;
    const dismissScripted = (d) => { scriptedPrompts++; void d.dismiss(); };
    page.on('dialog', dismissScripted);
    await chosen.evaluate((button) => button.click());
    expect(scriptedPrompts).toBe(0);
    expect(outside).toEqual([]);
    page.off('dialog', dismissScripted);

    let message;
    page.once('dialog', (d) => { message = d.message(); void d.dismiss(); });
    await chosen.press('Enter');
    expect(message).toMatch(/app\/pagination\.py.*@@ -1,5 \+1,5 @@.*Google \(Gemini\)/);
    expect(outside).toEqual([]);

    page.once('dialog', (d) => { void d.accept(); });
    await chosen.press('Enter');
    await expect(page.getByText('Check the pagination boundary.')).toBeVisible();
    expect(outside).toHaveLength(1);
    expect(outside[0].url).toContain('generativelanguage.googleapis.com');
    expect(outside[0].body).toContain('first_page');
    expect(outside[0].body).not.toContain('last_page');

    // Changing the provider while the dialog was open does not redirect consent.
    const second = page.locator('.driskh-explain-btn');
    page.once('dialog', (d) => {
      state.driskhSettings.provider = 'anthropic';
      void d.accept();
    });
    await second.press('Enter');
    await expect(page.locator('.driskh-explain-error')).toContainText('provider changed');
    expect(outside).toHaveLength(1);

    // The options test can only send a synthetic sample even if supplied a hunk.
    state.driskhSettings.provider = 'gemini';
    await send({ type: 'driskh-test-provider', hunk }, getURL('src/options.html'));
    expect(outside).toHaveLength(2);
    expect(outside[1].body).toContain('app/pagination.js');
    expect(outside[1].body).not.toContain('first_page');
  } finally {
    if (browser) await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
