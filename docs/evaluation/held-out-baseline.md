# Unmodified Diff Risk Highlighter: review-order benchmark

This is a **baseline**, not a result for the release candidate. It measures review prioritization on ordinary code changes, not vulnerability detection or general accuracy.

## What was tested

- Code: Diff Risk Highlighter 1.2.0, public commit `c61418f`. Engine code was unchanged by that documentation/CI commit.
- Screened all **100** presealed entries. Scored **33** eligible and hash-matched pull requests (25 fixes, 8 ordinary changes, 556 hunks). The other 67 were excluded for scope, hash mismatch, retrieval failure or inability to judge; this is not a random subsample.
- Model annotators labelled each PR without seeing rankings. No human second labels. Diff bytes and parser hunk counts were checked against the manifest. Historical engine results are kept in the machine-readable score file.
- Top-k success means **at least one** labeled fix hunk is in the first k positions. A fix can span multiple hunks.

| Review order | First hunk | First three hunks |
| --- | ---: | ---: |
| Extension | 16/25 (64%) | 23/25 (92%) |
| GitHub display order | 6/25 (24%) | 20/25 (80%) |
| Largest hunk first | 5/25 (20%) | 20/25 (80%) |
| Uniform random, expected | 30% | 61% |

The paired top-three difference against display order was 4 wins, 1 loss and 20 ties (95% bootstrap interval -4 to +28 percentage points). The interval includes zero, so this does **not** establish that the tool beats default order in general.

## What it missed

The extension flagged 31% of **all** labeled fix hunks at medium or high severity. That is separate from putting one fix hunk near the top, and it is the main limitation. It highlighted 17% of all hunks. In the 8 ordinary PRs, it highlighted 23 of 161 hunks, 6 of which weren't labelled as needing close review.

These figures are exploratory. Do not say “92% accurate,” “tested on 100 PRs,” or that unflagged code is safe. Use a separate blind set to validate a frozen change; add independent human annotations before turning a result into a public accuracy claim.
