const { test } = require('node:test');
const assert = require('node:assert/strict');
const cases = require('./fixtures/benign/error-handling-dev.json');
const { assessHunk, _internal: { detectRemovedErrorHandling } } = require('../src/risk-engine.js');

for (const fixture of cases) {
  test('exception review signal: ' + fixture.id, () => {
    const result = assessHunk(fixture);
    assert.equal(result.level === 'high', fixture.reviewFirst);
    assert.equal(/Removed exception handling/.test(result.reason), fixture.reviewFirst);
  });
}

test('same-line and rewrapped JavaScript handlers remain equivalent', () => {
  assert.equal(detectRemovedErrorHandling(
    ['try { readDraft(); } catch (e) { showReminder(e); } finally { resetSpinner(); }'],
    ['try {', '  readDraft();', '} catch(e) {', '  showReminder(e);', '}', 'finally { resetSpinner(); }'],
    'app/note.js',
  ), false);
});

test('source examples under docs are still evaluated', () => {
  const result = assessHunk({
    filePath: 'docs/working-sample.py',
    removedLines: ['except IOError:', '    show_reminder()'],
    addedLines: [],
  });
  assert.equal(result.level, 'high');
  assert.match(result.reason, /Removed exception handling/);
});

test('language families outside scope retain the legacy removal behavior', () => {
  assert.equal(detectRemovedErrorHandling(['rescue IOError', '  show_reminder'], ['show_reminder'], 'sample.rb'), true);
});

test('documentation preserves a paired Python exception example but not a prose outline', () => {
  const filePath = 'docs/notes.md';
  const addedLines = ['Show the updated example.'];
  const code = ['    try:', '        load_draft()', '    except DraftError:', '        show_reminder()'];
  const prose = ['    try:', '        These are options for your draft', '    except March:', '        The dates are different'];
  assert.equal(assessHunk({ filePath, removedLines: code, addedLines }).level, 'high');
  assert.equal(assessHunk({ filePath, removedLines: prose, addedLines }).level, 'low');
});
