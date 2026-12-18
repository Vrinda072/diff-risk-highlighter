// "Explain" providers: turns one flagged hunk into a one-sentence explanation
// using Ollama (local, free), Google Gemini (free tier) or Anthropic (paid).
//
// Pure of chrome.* and the DOM on purpose: fetch is injected, so the request
// shapes and error handling are unit-tested in Node (test/explain.test.js).
// background.js loads this with importScripts().

(function (/** @type {any} */ root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.DriskhExplain = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULTS = {
    provider: '',
    ollamaUrl: 'http://localhost:11434',
    ollamaModel: 'llama3.2',
    geminiModel: 'gemini-2.5-flash-lite',
    anthropicModel: 'claude-haiku-4-5-20251001',
  };

  const MAX_DIFF_CHARS = 6000;

  /** @typedef {{filePath?: string, reason?: string, addedLines?: string[], removedLines?: string[]}} ExplainHunk */

  function buildPrompt(/** @type {ExplainHunk} */ { filePath, reason, addedLines, removedLines }) {
    let diff = [
      ...(removedLines || []).map((/** @type {string} */ l) => `- ${l}`),
      ...(addedLines || []).map((/** @type {string} */ l) => `+ ${l}`),
    ].join('\n');
    if (diff.length > MAX_DIFF_CHARS) diff = diff.slice(0, MAX_DIFF_CHARS) + '\n... (truncated)';
    return (
      `A static heuristic flagged this diff hunk from "${filePath}" as high risk, ` +
      `because: ${reason}\n\n` +
      '```\n' + diff + '\n```\n\n' +
      'In one plain-English sentence, tell a code reviewer specifically what ' +
      'could go wrong in this hunk. Reference the actual code, not generic ' +
      'advice about the category of bug.'
    );
  }

  // Some local models ("thinking" models) emit their reasoning inline.
  function cleanText(/** @type {unknown} */ text) {
    return String(text || '')
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .trim();
  }

  async function readBody(/** @type {Response} */ response) {
    try {
      return (await response.text()).slice(0, 400);
    } catch (_) {
      return '';
    }
  }

  /**
   * @param {string} error
   * @param {string} message
   * @param {string} [detail]
   */
  function fail(error, message, detail) {
    return { error, message, detail };
  }

  async function viaAnthropic(/** @type {Driskh.ExplainSettings} */ s, /** @type {string} */ prompt, /** @type {typeof fetch} */ fetchImpl) {
    if (!s.anthropicKey) return fail('not-configured', 'Add your Anthropic API key in the extension options.');
    let res;
    try {
      res = await fetchImpl('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        redirect: 'error',
        headers: {
          'content-type': 'application/json',
          'x-api-key': s.anthropicKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: s.anthropicModel,
          max_tokens: 160,
          messages: [{ role: 'user', content: prompt }],
        }),
      });
    } catch (err) {
      return fail('network', "Couldn't reach api.anthropic.com. Check your connection.", String(err));
    }
    if (!res.ok) {
      if (res.status === 401) return fail('invalid-api-key', 'Anthropic rejected that API key.');
      if (res.status === 429) return fail('rate-limited', 'Anthropic rate limit hit. Try again in a minute.');
      return fail(`api-error-${res.status}`, `Anthropic returned an error (${res.status}).`, await readBody(res));
    }
    const data = await res.json();
    const text = cleanText(data && data.content && data.content[0] && data.content[0].text);
    return text ? { explanation: text } : fail('empty-response', 'Anthropic returned an empty answer.');
  }

  async function viaGemini(/** @type {Driskh.ExplainSettings} */ s, /** @type {string} */ prompt, /** @type {typeof fetch} */ fetchImpl) {
    if (!s.geminiKey) return fail('not-configured', 'Add your free Gemini API key in the extension options.');
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(s.geminiModel)}:generateContent`;
    let res;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': s.geminiKey },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          // Generous limit: models that "think" spend some of it before answering.
          generationConfig: { maxOutputTokens: 512, temperature: 0.2 },
        }),
      });
    } catch (err) {
      return fail('network', "Couldn't reach Google's Gemini API. Check your connection.", String(err));
    }
    if (!res.ok) {
      const body = await readBody(res);
      if (res.status === 401 || res.status === 403 || /API key not valid|API_KEY_INVALID/i.test(body)) {
        return fail('invalid-api-key', 'Gemini rejected that API key.', body);
      }
      if (res.status === 429) return fail('rate-limited', 'Gemini free-tier rate limit hit. Try again in a minute.', body);
      if (res.status === 404) {
        return fail('model-not-found', `Gemini doesn't know the model "${s.geminiModel}". Pick a current one in the options.`, body);
      }
      return fail(`api-error-${res.status}`, `Gemini returned an error (${res.status}).`, body);
    }
    const data = await res.json();
    const parts = (data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
    const text = cleanText(parts.map((/** @type {{text?: string}} */ p) => p.text || '').join(''));
    if (text) return { explanation: text };
    const why = data && data.candidates && data.candidates[0] && data.candidates[0].finishReason;
    return fail('empty-response', `Gemini returned no text${why ? ` (${why})` : ''}.`);
  }

  async function viaOllama(/** @type {Driskh.ExplainSettings} */ s, /** @type {string} */ prompt, /** @type {typeof fetch} */ fetchImpl) {
    const base = String(s.ollamaUrl || DEFAULTS.ollamaUrl).replace(/\/+$/, '');
    let res;
    try {
      res = await fetchImpl(`${base}/api/chat`, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: s.ollamaModel,
          stream: false,
          think: false,
          messages: [{ role: 'user', content: prompt }],
          options: { temperature: 0.2, num_predict: 200 },
        }),
      });
    } catch (err) {
      return fail('network', `Can't reach Ollama at ${base}. Is it running?`, String(err));
    }
    if (!res.ok) {
      const body = await readBody(res);
      if (res.status === 403) {
        return fail(
          'forbidden',
          'Ollama refused the request. Restart it with OLLAMA_ORIGINS="chrome-extension://*" (see the extension options).',
          body
        );
      }
      if (res.status === 404 || /not found/i.test(body)) {
        return fail('model-not-found', `Ollama doesn't have "${s.ollamaModel}". Run: ollama pull ${s.ollamaModel}`, body);
      }
      return fail(`api-error-${res.status}`, `Ollama returned an error (${res.status}).`, body);
    }
    const data = await res.json();
    const text = cleanText(data && data.message && data.message.content);
    return text ? { explanation: text } : fail('empty-response', 'Ollama returned an empty answer.');
  }

  // `stored` is whatever is in chrome.storage.local: the new `driskhSettings`
  // object, plus the legacy `driskhApiKey` from when Anthropic was the only
  // option (kept working so nobody has to re-enter it).
  function resolveSettings(/** @type {Record<string, any> | null=} */ stored) {
    const s = { ...DEFAULTS, ...((stored && stored.driskhSettings) || {}) };
    if (!s.provider && stored && stored.driskhApiKey) {
      s.provider = 'anthropic';
      s.anthropicKey = s.anthropicKey || stored.driskhApiKey;
    }
    return s;
  }

  // The one origin the chosen provider needs. The extension asks Chrome for it
  // only when the user picks that provider. null = nothing to ask for.
  function originFor(/** @type {Partial<Driskh.ExplainSettings>} */ settings) {
    const s = { ...DEFAULTS, ...settings };
    if (s.provider === 'anthropic') return 'https://api.anthropic.com/*';
    if (s.provider === 'gemini') return 'https://generativelanguage.googleapis.com/*';
    if (s.provider === 'ollama') {
      try {
        const url = new URL(s.ollamaUrl || DEFAULTS.ollamaUrl);
        if (url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')) {
          return `http://${url.hostname}/*`;
        }
      } catch (_) {
        return null;
      }
    }
    return null;
  }

  /**
   * @param {Partial<Driskh.ExplainSettings>} settings
   * @param {ExplainHunk} hunk
   * @param {typeof fetch} [fetchImpl] injected by the tests
   */
  async function explain(settings, hunk, fetchImpl) {
    const s = { ...DEFAULTS, ...settings };
    const doFetch = fetchImpl || ((...args) => fetch(...args));
    if (!s.provider) {
      return fail('not-configured', 'Choose how Explain should work in the extension options (Ollama and Gemini are free).');
    }
    const prompt = buildPrompt(hunk);
    if (s.provider === 'ollama') return viaOllama(s, prompt, doFetch);
    if (s.provider === 'gemini') return viaGemini(s, prompt, doFetch);
    if (s.provider === 'anthropic') return viaAnthropic(s, prompt, doFetch);
    return fail('not-configured', `Unknown provider "${s.provider}". Pick one in the extension options.`);
  }

  return { DEFAULTS, buildPrompt, cleanText, resolveSettings, originFor, explain };
});
