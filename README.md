<div align="center">

# Diff Risk Highlighter

**Find a starting point for reviewing a GitHub pull request.**

A free Chrome extension that highlights changes worth a closer look, explains why, and lets you jump straight to them in **Files changed**. The built-in rules run locally, without an account or API key.

<img src="docs/img/demo.gif" alt="Diff Risk Highlighter in GitHub dark mode: the review bar counts flagged changes and jumps to a highlighted hunk." width="880">

<sub>Recorded with the extension running on GitHub. <a href="docs/img/demo.webm">Watch the higher-resolution recording</a>.</sub>

</div>

## Install

1. From the [latest GitHub release](https://github.com/Vrinda072/diff-risk-highlighter/releases/latest), download and extract `diff-risk-highlighter-<version>.zip` under **Assets**, not **Source code**.
2. In desktop Chrome, open `chrome://extensions`, enable **Developer mode**, and select **Load unpacked**. Choose the extracted folder that contains `manifest.json`.
3. Open a pull request on GitHub.com and select **Files changed**. If it was already open, refresh the page.

No subscription, API key, or build step is required for the core extension.

## Use it in a review

Start with the summary bar, then jump to a flagged hunk (a block of nearby changed lines). Click its **HIGH** or **MEDIUM** badge to read the rule that triggered it. Use that reason to choose a check. For example, if error handling was removed, check what now happens when the operation fails and whether a test covers that path. Then continue the rest of your review. Unflagged does not mean safe.

Open **Review plan** for up to three unchecked changes, each with a reason and a concrete check. It shows how many loaded hunks were scanned, not full PR coverage. Open collapsed or unloaded diffs in GitHub and continue reading beyond the suggested changes.

Use **Next unchecked** to go through the remaining flagged hunks, high before medium. Open the reason and toggle **Checked** after inspecting the change. The count only covers flags the extension has loaded, not the entire PR. Checkmarks are local to the page and reset on reload. They don't post a comment or approve anything on GitHub.

<img src="docs/img/live-dark.png" alt="GitHub diff with a review summary and a high-priority badge next to a changed block." width="880">

The extension follows GitHub's theme and processes diffs as GitHub loads them. Turn it off using the toolbar icon. Mark flags **Useful** or **Not useful** to collect feedback locally; you can export it from the extension options.

### Optional AI explanations

The rule explanations work without AI. The separate **Explain** button can use Ollama on your computer or a configured Gemini or Anthropic key. Cloud providers may charge, and the extension asks before sending the selected code excerpt. See the [privacy policy](PRIVACY.md).

## What we’ve measured

In a targeted 19-hunk test, v1.2.1 cut false HIGH flags from 11 to 0 for the exception-handling rule and retained all six intended flags. That shows the effect of one fix, not overall accuracy. In a separate model-labelled benchmark, a known fix appeared in the first three positions on 23 of 25 eligible fix PRs, versus 20 of 25 in GitHub’s display order. The difference was uncertain, and a smaller follow-up tied the baseline. See the [evaluation and limitations](docs/evaluation/exception-handling-v1.2.1.md).

## Contribute

The most useful reports show a flag that distracted you, a change the tool missed, or a GitHub PR layout where it didn’t work. Include the extension version, what you expected, and a public PR link or a sanitized example. Don’t paste private code. The rule engine is separate from the GitHub page integration, so a small fixture can reproduce a scoring issue without a browser.

```sh
npm ci
npm test
npx playwright install chromium
npm run test:browser
npm run package
```

[MIT License](LICENSE)
