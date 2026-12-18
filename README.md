# Diff Risk Highlighter

A Chrome extension that helps you decide what to read first in GitHub’s **Files changed** tab. It flags changes with local rules, explains each flag, and lets you jump to high-priority changes.

## Install

**Free to install and use.** No subscription, API key, or build step is required.

1. Open the [latest GitHub Release](https://github.com/Vrinda072/diff-risk-highlighter/releases/latest). Under **Assets**, download and extract `diff-risk-highlighter-<version>.zip` (not **Source code**).
2. In desktop Chrome, open `chrome://extensions`, turn on **Developer mode**, and click **Load unpacked**. Select the folder containing `manifest.json`.
3. Open a pull request on GitHub.com and select **Files changed**. Click a **HIGH** or **MEDIUM** badge to see the reason. The toolbar icon turns highlighting on or off.

## Optional AI explanations

The built-in reasons work without AI. **Explain** can ask a local Ollama model or use your Gemini or Anthropic API key. Cloud providers may charge. The extension asks before sending the selected code excerpt to a cloud provider. See the [privacy policy](PRIVACY.md).

## Verification and limits

CI installs the packaged extension in Chromium and checks both GitHub PR layouts. In a targeted 19-change test, version 1.2.1 removed 11 false high-priority flags while keeping all six intentional exception-handling removals flagged. That is not an overall accuracy score. See the [evaluation results](docs/evaluation/exception-handling-v1.2.1.md).

Flags are review hints. Unflagged code can still contain bugs.

## Develop

```sh
npm ci
npm test
npx playwright install chromium
npm run test:browser
npm run package
```

[MIT License](LICENSE)
