// Removed error handling and removed or changed conditions.

(function (/** @type {any} */ root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./text.js'), require('./language.js'));
  } else {
    const parts = root.DriskhParts || (root.DriskhParts = {});
    parts.logic = factory(parts.text, parts.language);
  }
})(typeof self !== 'undefined' ? self : this, function (/** @type {typeof import('./text.js')} */ textModule, /** @type {typeof import('./language.js')} */ languageModule) {
  'use strict';

  const { LEVELS } = textModule;

  const { languageOf, lex } = languageModule;
  const ERROR_HANDLING_WORD = /\b(?:try|catch|except|finally|rescue)\b/;
  const ERROR_HANDLING_WORDS = new RegExp(ERROR_HANDLING_WORD.source, 'g');
  const PLAIN_DOCS = /^(?:md|markdown|rst|adoc|asciidoc|org|rdoc|textile)$/;
  const BRACE_LANGUAGES = /^(?:[cm]?[jt]sx?|java)$/;

  const DOC_TRY = /^try:\s*(?:#.*)?$/;
  const DOC_HANDLER = /^(?:finally|except(?:\*?\s+(?:[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*|\([^:]+\))(?:\s+as\s+[A-Za-z_]\w*)?)?):\s*(?:#.*)?$/;
  const DOC_CODE_BODY = /^(?:pass(?:\s*#.*)?$|(?:return|raise|yield|await)\s+|[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*\s*(?:\(|[+\-*/%&|^]?=(?!=)))/;

  function countDocumentedHandling(/** @type {string[]} */ lines) {
    // Prose headings and indented lists can look like isolated keywords.
    // Preserve a narrower signal when a try header, an indented code line,
    // and an aligned handler header actually occur together in the hunk.
    /** @type {{indent: string, hasBody: boolean}[]} */
    const pending = [];
    let count = 0;
    for (const line of lines) {
      const body = line.trimStart();
      if (!body || body.startsWith('#')) continue;
      const indent = line.slice(0, line.length - body.length);
      while (pending.length) {
        const current = pending[pending.length - 1];
        if (indent.length > current.indent.length && indent.startsWith(current.indent)) {
          if (DOC_CODE_BODY.test(body)) current.hasBody = true;
          break;
        }
        if (indent === current.indent && current.hasBody && DOC_HANDLER.test(body)) count++;
        pending.pop();
      }
      if (DOC_TRY.test(body)) pending.push({ indent, hasBody: false });
    }
    return count;
  }

  function countErrorHandling(/** @type {string[]} */ lines, /** @type {Driskh.Language} */ language) {
    if (!lines.some((line) => ERROR_HANDLING_WORD.test(line))) return 0;
    // Preserve the old behavior for languages whose clause grammar we
    // haven't constrained here. Prose is only scored for a complete-looking
    // code example, not isolated keywords or heading text.
    if (PLAIN_DOCS.test(language.ext)) return countDocumentedHandling(lines);
    const python = language.layout === 'python';
    const braces = BRACE_LANGUAGES.test(language.ext);
    if (!python && !braces) {
      return lines.reduce((n, line) => n + (line.match(ERROR_HANDLING_WORDS) || []).length, 0);
    }

    // Use the extension's existing lexer, so string/regex literals and
    // comments cannot masquerade as exception clauses. Treat a hunk's first
    // token as a possible clause start: preceding context may be unchanged.
    const tokens = lex(lines.join('\n'), language).filter((token) => token.type !== 'comment' && token.type !== 'newline');
    let count = 0;
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.type !== 'ident') continue;
      const before = tokens[i - 1];
      const after = tokens[i + 1];
      const lineStart = !before || before.line < token.line;
      const next = after?.value;
      if (python) {
        if (!lineStart || !after || after.line !== token.line) continue;
        if (((token.value === 'try' || token.value === 'finally') && next === ':') ||
            (token.value === 'except' && (next === ':' || next === '*' || next === '(' || after.type === 'ident'))) count++;
        continue;
      }
      if (before?.value === '.' || before?.value === '?.') continue;
      if ((token.value === 'try' && (next === '{' || (language.ext === 'java' && next === '('))) ||
          ((lineStart || before?.value === '}') &&
           ((token.value === 'catch' && (next === '(' || next === '{')) ||
            (token.value === 'finally' && next === '{')))) count++;
    }
    return count;
  }

  // Compare counts, so line wrapping or moving a handler doesn't look like
  // removal. Competing independent signals can still rank a hunk highly.
  function detectRemovedErrorHandling(/** @type {string[]} */ removedLines, /** @type {string[]} */ addedLines, /** @type {string} */ filePath = '') {
    if (!removedLines.some((line) => ERROR_HANDLING_WORD.test(line))) return false;
    const language = languageOf(filePath);
    return countErrorHandling(removedLines, language) > countErrorHandling(addedLines, language);
  }

  const CONDITIONAL_RE = /^[\s})]*\b(if|else if|elif|else|switch|case|match)\b/;
  const EXIT_KEYWORD_RE = /\b(return|raise|throw)\b/;

  // What counts is conditionals that disappeared on balance. Comparing only
  // "did a removed line start with `if`" flagged every edited, re-indented or
  // moved condition: 82% of these flags in a 94-PR audit were hunks that added
  // back at least as many conditionals as they removed.
  const countLines = (/** @type {string[]} */ lines, /** @type {RegExp} */ re) => lines.reduce((/** @type {number} */ n, /** @type {string} */ l) => n + (re.test(l) ? 1 : 0), 0);

  // A condition's text with layout stripped, so re-wrapping isn't a "change".
  const conditionKey = (/** @type {string} */ line) => line.replace(/[\s{}:]+/g, '').replace(/"/g, "'");

  function detectRemovedConditional(/** @type {string[]} */ removedLines, /** @type {string[]} */ addedLines) {
    const removed = removedLines.filter((/** @type {string} */ l) => CONDITIONAL_RE.test(l));
    if (removed.length === 0) return null;
    const added = (addedLines || []).filter((/** @type {string} */ l) => CONDITIONAL_RE.test(l));
    const net = removed.length - added.length;

    if (net > 0) {
      // Same severity rule as before for real removals; only edits are softened.
      const substantial = removed.length >= 3 || removedLines.some((/** @type {string} */ l) => EXIT_KEYWORD_RE.test(l));
      return {
        severity: substantial ? LEVELS.HIGH : LEVELS.MEDIUM,
        reason:
          'Removed a conditional branch — confirm it was actually unreachable, not a behavior change.',
      };
    }

    const kept = new Set(added.map(conditionKey));
    if (removed.every((/** @type {string} */ l) => kept.has(conditionKey(l)))) return null;
    return {
      severity: LEVELS.MEDIUM,
      reason: 'Changed a condition — check the new branch logic covers the same cases (or is meant not to).',
    };
  }

  return {
    detectRemovedConditional,
    detectRemovedErrorHandling,
  };
});
