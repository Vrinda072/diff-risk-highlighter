const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { test, expect, chromium } = require('@playwright/test');
const { build } = require('../scripts/package.js');
const { pageHtml } = require('./github-pages.js');

const urls = {
  classic: 'https://github.com/synthetic/notes/pull/1/files',
  react: 'https://github.com/synthetic/notes/pull/1/changes',
};
const syntheticFiles = [
  { path: 'src/banner.js', hunks: [{ removed: ["const copy = 'Please try again';"], added: ["const copy = 'Please refresh the page';"] }] },
  { path: 'src/Notebook.java', hunks: [{ removed: ['try {', '    loadDraft();', '} catch (IOException e) { showReminder(e); }'], added: ['loadDraft();'] }] },
  { path: 'app/canvas.py', hunks: [{ removed: ['def resize_canvas(width, height):'], added: ['def resize_canvas(width, height, padding=0):'] }] },
  { path: 'README.md', hunks: [{ removed: ['Choose any date except Monday.'], added: ['Choose a weekday.'] }] },
];

function offlinePage(layout) {
  return pageHtml(layout, syntheticFiles)
    .replace('<title>', `<style>
      body { margin: 0; color: #1f2328; background: #fff; font: 15px/1.5 system-ui, sans-serif; }
      .fixture-header { background: #f6f8fa; border-bottom: 1px solid #d1d9e0; padding: 19px 52px; }
      .fixture-header small { color: #4b5866; }
      .fixture-main { max-width: 1168px; margin: 17px auto; padding: 0 18px; }
      h1 { margin: .35em 0 .1em; font-size: 26px; }
      .fixture-tab { display: inline-block; border-bottom: 2px solid #e06f5a; margin-top: 14px; padding: 4px 0; font-weight: 630; }
      .fixture-subtitle { color: #4b5866; margin: 0 0 10px; }
      .pr-toolbar { background: #f6f8fa; margin-bottom: 10px; padding: 0 12px; display: flex; align-items: center; border: 1px solid #d1d9e0; border-radius: 6px; }
      .file { border: 1px solid #d1d9e0; border-radius: 6px; margin: 11px 0; overflow: hidden; }
      .file-header { background: #f6f8fa; border-bottom: 1px solid #d1d9e0; padding: 5px 12px; font-weight: 640; }
      table { border-collapse: collapse; width: 100%; font: 13px/1.42 ui-monospace, SFMono-Regular, Consolas, monospace; }
      td { padding: 2px 10px; }
      .blob-num, .diff-line-row td:nth-child(-n+2) { width: 34px; }
      .blob-code-hunk, .diff-hunk-cell { background: #ddf4ff; color: #394c5a; }
      tr:has(.deletion, .blob-num-deletion) { background: #ffebe9; }
      tr:has(.addition, .blob-num-addition) { background: #dafbe1; }
    </style><title>`)
    .replace('<body>', `<body><header class="fixture-header">
      <strong>synthetic / notes</strong><br><small>Offline sample pull request · no real repository content</small>
      <h1>Polish notebook copying and preview</h1><p class="fixture-subtitle">#1 · 4 files changed</p>
      <span class="fixture-tab">Files changed</span>
    </header><main class="fixture-main">`)
    .replace('</body>', '</main></body>')
    .replace('<div class="pr-toolbar" style="height:40px"></div>', '<div class="pr-toolbar" style="height:34px">Review the changes in this pull request</div>')
    .replace(/<div class="file-header" data-path="([^"]+)"><\/div>/g, '<div class="file-header" data-path="$1">$1</div>');
}

// Local fallback for headless shells built without extension support. This
// executes the exact ZIP scripts in manifest order, but is not an MV3 install.
const replay = process.env.QUALITY_PACKAGE_REPLAY === '1';
test((replay ? 'packaged script replay' : 'installed Chrome extension') + ' gives fewer false HIGH badges in both GitHub layouts', async ({}, testInfo) => {
  const unpacked = fs.mkdtempSync(path.join(os.tmpdir(), 'driskh-quality-'));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'driskh-quality-profile-'));
  let context;
  try {
    execFileSync('unzip', ['-q', build().zip, '-d', unpacked]);
    const executablePath = process.env.QUALITY_CHROMIUM_PATH;
    context = await chromium.launchPersistentContext(profile, {
      ...(executablePath ? { executablePath } : { channel: 'chromium' }),
      headless: true,
      ignoreDefaultArgs: ['--disable-extensions'],
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 1,
      args: [`--disable-extensions-except=${unpacked}`, `--load-extension=${unpacked}`],
    });
    await context.route(/^https?:\/\//, (route) => {
      const layout = Object.keys(urls).find((key) => urls[key] === route.request().url());
      return layout ? route.fulfill({ contentType: 'text/html', body: offlinePage(layout) }) : route.abort();
    });
    const manifest = JSON.parse(fs.readFileSync(path.join(unpacked, 'manifest.json'), 'utf8'));
    if (!replay) {
      let [worker] = context.serviceWorkers();
      if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 9000 });
      expect(await worker.evaluate(() => chrome.runtime.getManifest().version)).toBe(manifest.version);
    }

    for (const [layout, url] of Object.entries(urls)) {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (err) => errors.push(err.message));
      if (replay) await page.addInitScript(() => { globalThis.chrome ??= {}; });
      await page.goto(url);
      if (replay) {
        for (const file of manifest.content_scripts[0].js) {
          await page.addScriptTag({ path: path.join(unpacked, file) });
        }
        expect(errors).toEqual([]);
      }
      await expect(page.locator('.driskh-count--high b')).toHaveText('1');
      await expect(page.locator('.driskh-count--medium b')).toHaveText('1');
      await expect(page.locator('.driskh-count--low b')).toHaveText('2');
      await expect(page.locator('.driskh-badge--high')).toHaveCount(1);
      await expect(page.locator('.driskh-badge--medium')).toHaveCount(1);
      await expect(page.locator('.driskh-jump-chip')).toHaveText('Notebook.java');
      const high = page.locator('.driskh-badge--high');
      await high.focus();
      await high.press('Enter');
      await expect(page.locator('.driskh-reason').filter({ hasText: 'Removed exception handling' })).toBeVisible();
      if (layout === 'classic') await page.screenshot({ path: testInfo.outputPath(replay ? 'packaged-script-replay-1280x800.png' : 'diff-risk-highlighter-1280x800.png') });
      expect(errors).toEqual([]);
      await page.close();
    }
  } finally {
    if (context) await context.close();
    fs.rmSync(unpacked, { recursive: true, force: true });
    fs.rmSync(profile, { recursive: true, force: true });
  }
});
