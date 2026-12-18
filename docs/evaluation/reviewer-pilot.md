# Reviewer pilot: does the Review plan help?

**Protocol only. No human sessions or productivity results yet.** Compare plain GitHub with GitHub plus the local Review plan. This measures triage, not full review or bug-detection accuracy.

## Before the sessions

- Recruit 4–8 volunteers who regularly review PRs. Get consent for coded timing and notes, explain that they may stop, and keep names and contact details out of the results. The extension adds no study tracking. Do not publish individual notes without permission.
- Use a separate practice PR. Select two unfamiliar, merged public PRs (A/B) in the same language, with similar size and difficulty. Use ordinary behavior fixes mixed with other changes; exclude security fixes, prior benchmark PRs, and PRs familiar to participants. Pick without looking at the tool's recommendations. Record PR links, exact base/head SHAs, and diff hashes. Verify the displayed diffs against those snapshots. Keep A/B assignments and answer keys out of the public study packet.
- Before testing, have two people independently list important checks, then agree on a locked answer key with hunk locations, why each check matters, and acceptable equivalent observations. Give participants Files changed links and equally brief neutral context, not the answer key or PR discussion. Ask them not to consult the conversation or descriptions while timing.

## Run

1. Give everyone the same short practice and instructions: “Review what might affect behavior. For each useful finding, record the file or line, what you noticed, and what you would verify.” Use the same browsers and layout. Disable the extension in baseline; enable the local Review plan in treatment, with AI off. Start after Files changed is ready, log note timestamps, and stop at **8 minutes per PR**. No comments, outside tools, code execution, or extra browsing.
2. Rotate four sequences across participants: A baseline → B plan; A plan → B baseline; B baseline → A plan; B plan → A baseline. Each person sees each PR once. In plan mode tally unique recommendations opened and marked not useful. Record loaded scope at the start and end and note technical failures rather than counting them as reviewer misses.
3. Remove participant names, condition, timing, and flag IDs from notes shown to graders. Two graders map notes to the locked checks, resolve disagreements, and count each check once before revealing conditions. Keep other legitimate findings separately. Exclude technical failures from paired results and report them separately; do not drop completed sessions for poor results.

## Report

Use the [session sheet](reviewer-pilot-sessions.csv) and [notes sheet](reviewer-pilot-notes.csv). Keep completed sheets private. Leave first-finding time blank when no scored note matched a locked check. Enter condition as `baseline` or `plan`; record technical interruptions in `technical_issue`. Use participant codes only.

```sh
python3 eval/reviewer-pilot-summary.py path/to/private-sessions.csv
```

- **First useful finding:** show per-person paired differences and the median, capping no match at 480 seconds and reporting the capped counts separately.
- **Important misses:** show missed/eligible checks per mode and by participant/PR. **Noise:** show dismissed/opened unique flags in plan mode. Inspect examples of misses and record visible diff coverage separately.
- Faster first findings without more missed checks would justify a larger study, not a general productivity or accuracy claim. Report the small sample, exclusions, and limitations. No names or contact details in public results.
