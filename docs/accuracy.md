# How accurate is the detector?

Measured on 28 December 2026 on 14 actions in 11 open-source web apps written by other people. Each app ran on a local machine with test data.

| On 9 actions the detector had never seen | Approval missing: found | Approval kept: false alarms | Not judged |
|---|---|---|---|
| GuardParity, first attempt | 6 of 6 | 0 of 3 | 2 |
| GuardParity, after correcting one setup file | 6 of 6 | 0 of 3 | 0 |
| Warn whenever `consequentialHint` is missing | 6 of 6 | 3 of 3 | 0 |
| webmcp-fuzz 0.3.0, approval rules | 3 of 6 | 1 of 3 | 1 |

| On all 14 actions | Approval missing: found | Approval kept: false alarms | Not judged |
|---|---|---|---|
| GuardParity | 8 of 8 | 0 of 6 | 0 |
| Warn whenever `consequentialHint` is missing | 8 of 8 | 5 of 6 | 0 |
| webmcp-fuzz 0.3.0, approval rules | 4 of 8 | 3 of 6 | 2 |

**Read this with care: the sample is small.** Even with every answer right, nine unseen actions only show, with 95% confidence, that the detector finds at least 54% of missing approvals and stays quiet on at least 29% of good ones. "No mistakes in 14" is a fair summary. "100% accurate" is not.

`npm run score` works these figures out again from [accuracy.json](accuracy.json), which holds one line per action.

## How it was done

1. **Choosing.** The source code of 373 public repositories, nearly all from GitHub's `webmcp` topic, was read: likely ones picked by hand first, then the rest that were small enough. 43 had both a tool with a risky name (delete, reset, order and so on) and a question to the user somewhere in the screen code. An action was kept when the tool and the question were about the same thing and the app could run locally without an account.
2. **Answers first.** For each action, the right answer was written down from the source code before the app was started or scanned. The file was sealed with a SHA-256 checksum and has not changed since.
3. **Improving.** Five actions in four apps were used while the detector was still being improved.
4. **Freezing.** The detector was then committed, and that commit was used for the other nine actions in seven apps. Nothing in the detector changed after that. Before the scan, each app was opened once to check that its setup file started it with the right test data.
5. **Repeating.** All twelve actions of the second round were scanned again. Every verdict was the same.

## What went wrong on the first attempt

Two of the nine actions, both in the same app, came back as "could not be judged". The app started too slowly, and the config waited for text that the app never shows. Both were mistakes in the setup file for that app, not in the detector. After correcting the file, both were judged correctly.

## What the comparison means

The two other rules answer a different question, so this is not a contest.

- The hint rule reads one label on the tool. Of the 14 tools, one had the label. Five others asked the user anyway, which is why the rule raises so many false alarms.
- webmcp-fuzz looks at tool names and labels in its default mode, which never calls a tool. It is built to find other problems, such as script injection and leaked tokens, and GuardParity does not look for those. In two apps the tool only appears after signing in or filling a cart, so a plain visit could not list it.

## Limits

- The answers were written by the author of the detector, not by an independent person.
- The apps are mostly small demos and personal projects, not large commercial sites.
- Every check in this set is a confirmation question. Passwords, typed text and passkeys are covered only by MiniBank, the demo app in this repo.
- The apps were chosen because they have a question on the screen, so the share with a missing approval says nothing about WebMCP sites in general.
- Each app needed a config written by hand.

The apps are not named here, because the people who maintain them should hear about a weakness first.
