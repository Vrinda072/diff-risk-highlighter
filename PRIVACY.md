# Diff Risk Highlighter privacy policy

Diff Risk Highlighter has no account system, publisher server, analytics or tracking. It reads and scores GitHub pull request diffs in your browser. You can use the risk highlights and rule explanations without configuring a model.

## What the extension reads and stores

- The extension reads changed lines, file paths, hunk positions and relevant GitHub page structure on `https://github.com/*/*/pull/*` to find, score and highlight changes. It does not normally retain the full diff.
- In `chrome.storage.local` on this browser, it stores the on/off preference, Explain settings and API keys you enter.
- Only if you mark a flag **Useful** or **Not useful**, it saves the verdict, PR path, file and hunk reference, risk level, reason, timestamp, and up to 60 added and 60 removed lines (up to 300 characters per line). It keeps at most 500 entries and doesn't send them to the publisher or model providers. An export creates a JSON file on your device; it can contain PR code.

## Optional provider requests

- **Gemini (Google) and Claude (Anthropic):** Only after you explicitly confirm sharing that particular hunk with the named provider, the extension sends its file path, flag reason and up to 6,000 characters of added and removed code to that provider. Your API key authenticates the request. Cancel sends nothing. Chrome's optional host permission does not substitute for this per-hunk confirmation. The provider handles requests under its own terms. Do not share code unless you are authorized to do so.
- **Ollama:** If selected, clicking **Explain** sends the same kind of prompt to the configured local Ollama at `http://localhost` or `http://127.0.0.1`. The extension does not follow redirects. The extension options may ask that local service for its installed model names; the extension contacts only the local address in this mode. Choose a local Ollama model; any onward processing by the service depends on its own configuration.
- **Save and test** sends only an example built into the extension to the selected provider, never the open pull request.
- [Google Gemini API terms](https://ai.google.dev/gemini-api/terms) · [Anthropic privacy policy](https://www.anthropic.com/legal/privacy)

## Why permissions are requested

- **Storage** keeps the preferences, credentials and voluntarily marked feedback described above.
- **GitHub PR pages** are the only site where diff content is read and highlighted.
- **Optional provider hosts** are limited to Google's Gemini API, Anthropic's API and the two listed loopback hostnames. Optional hosts aren't granted at installation; Chrome asks when you save a provider that needs one. There is no all-sites permission.

Use **Clear** in the extension's feedback settings to erase feedback. Uninstalling removes the extension's browser storage; it does not erase a JSON file you downloaded or records an external provider already received.
