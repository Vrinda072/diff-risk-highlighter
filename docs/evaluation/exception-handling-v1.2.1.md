# What changed in 1.2.1, and what didn't

The exception-handling rule now looks for actual language syntax. For example, UI text that uses the word “catch” is not treated as exception handling. The goal is narrower than improving overall review accuracy.

| Check | 1.2.0 | 1.2.1 candidate |
| --- | ---: | ---: |
| Ordinary changes falsely marked HIGH by this detector, 19-hunk targeted synthetic slice | 11 | 0 |
| Real exception-handling removals marked HIGH, same synthetic slice | 6/6 | 6/6 |
| Original eligible held-out fix PRs with a fix in the first three positions | 23/25 | 23/25 |
| Fresh blind diagnostic fix PRs with a fix in the first three positions | 2/4 | 2/4 |

The original sealed set had 100 screened PRs, but only 33 were eligible and available with exact matching hashes (556 hunks). For those 25 bug-fix PRs, GitHub display order surfaced a fix in the first three positions on 20 PRs. The paired difference from default order is uncertain (95% bootstrap interval −4 to +28 percentage points). The 1.2.1 candidate flagged one fewer ordinary hunk in that set; it was a hunk the annotator thought worth reviewing. Overall flagged-hunk precision went from 71.1% to 70.8%. That is **not** evidence for a general accuracy improvement.

The fresh set had seven PRs (four bug fixes, three ordinary PRs), 92 hunks, and seven repositories outside the previous evaluation/development sets. It was independently selected and model-labelled before scoring. Both versions tied display order at 2/4. The sample is too small to establish equivalence or a win. Labels are not human adjudication. With both versions only 1/10 fix hunks in this sample received a medium/high flag. **Unflagged does not mean safe**; the extension is a review aid, not a defect detector.

The next improvement worth testing is whether stronger ranking can surface more real fixes at the same review budget. Pre-label a new set with human reviewers and compare ranking against default order before using any number as a public accuracy claim.
