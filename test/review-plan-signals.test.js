const test = require('node:test');
const assert = require('node:assert/strict');
const { assessHunk, assessHunkDetailed } = require('../src/risk-engine.js');

test('the winning rule gives review guidance a stable ID without changing legacy results', () => {
  const cases = [
    [{ filePath: 'retry.js', removedLines: ['try {', '  send();', '} catch (err) { log(err); }'], addedLines: ['send();'] }, 'error-handling'],
    [{ filePath: 'app/utils.py', removedLines: ['def get_proxies(url, no_proxy):'], addedLines: ['def get_proxies(url, no_proxy=None):'] }, 'signature'],
    [{ filePath: 'app/names.py', removedLines: ['    total = count + 2'], addedLines: ['    total = item_count + 2'] }, undefined],
  ];
  for (const [hunk, expected] of cases) {
    const { signal, ...assessment } = assessHunkDetailed(hunk);
    assert.equal(signal, expected);
    assert.deepEqual(assessment, assessHunk(hunk));
  }
});
