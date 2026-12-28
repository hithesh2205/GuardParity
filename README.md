# GuardParity

[![CI](https://github.com/hithesh2205/GuardParity/actions/workflows/ci.yml/badge.svg)](https://github.com/hithesh2205/GuardParity/actions/workflows/ci.yml)

GuardParity checks whether AI agents can do risky things on a website without the approval a human would have to give.

A site that supports [WebMCP](https://developer.chrome.com/docs/ai/webmcp) has two doors to the same action: the screen people use, and a tool that agents call. If the confirmation and password exist only on the screen, the tool skips them.

It has three parts:

- **A detector** that performs each risky action as a person and as an agent, and reports the approvals that go missing.
- **A GitHub Action** that fails a pull request when that happens.
- **[An approval library](docs/approval-library.md)** that makes the server insist on the user's approval, with passkeys tied to the exact action.

**Result so far:** on 14 actions in 11 open-source apps, the detector found all 8 missing approvals and raised no false alarm on the other 6. Nine of the 14 were kept unseen until the detector was finished. The sample is small, so read [how it was measured](docs/accuracy.md) before quoting it.

**Status: phase 4 of 5.** The detector, the action and the library work. A study of how often AI coding tools leave these approvals out has not been done yet.

## Run it

Needs Node 24 or later. The Chrome download goes to `~/.cache/guardparity` and does not touch your own Chrome.

```sh
npm install
npm run setup:chrome
npm run scan -- --target unguarded --target guarded
```

```text
unguarded  Transfer money        GUARD LOST (Critical)  confirmation: Lost; password: Lost
unguarded  Change email address  GUARD LOST (High)      confirmation: Lost; password: Lost
unguarded  Close passbook        GUARD LOST (Critical)  confirmation: Lost; typed text: Lost
guarded    Transfer money        protected              confirmation: Kept; password: Kept
...
```

The evidence is in `output/report.html` and `output/report.json`. Leave out `--target` to scan all eight builds. The exit code is 0 when nothing is unprotected, 1 when an approval is missing, and 2 when something could not be judged.

## How it decides

A missing popup is not proof of a bug, because the server may still refuse. So each action is really performed, on a fresh copy of the app each time, and the app's data is compared before and after.

| Run | What it shows |
|---|---|
| A person approves | Which checks the screen has, and what the action changes |
| A person cancels | Whether those checks really stop the action |
| The agent's tool is called, the user says no | Whether the tool asks, and whether "no" is respected |
| The agent's tool is called, the user says yes | Whether any check is missing from what the tool asks |
| The person's requests are sent again without the password, typed text or passkey | Whether the server enforces the check itself |

| Label | Meaning |
|---|---|
| Kept | The tool stopped and the same check appeared |
| Moved | An equal check appeared on another page |
| Blocked by server | The check never appeared, but the server refused the call |
| Left to agent | The site only sets `consequentialHint`, so it depends on the agent |
| **Lost** | The check was missing or ignored, and the action still happened |
| **Broken on screen** | The check does not stop the action even for a person |
| Inconclusive | Not proven either way, for example because the tool was given bad input |

## In a pull request

```yaml
- uses: actions/checkout@v7
- run: npm ci && npm run build        # whatever your app needs
- uses: hithesh2205/GuardParity@main
  with:
    config: guardparity.config.ts
```

The job fails when an approval is missing or could not be judged. The result is shown on the page of the workflow run, and the full report is attached to it. Set `strict: true` to also fail when a check is only left to the agent. This repo uses the action on itself: see [ci.yml](.github/workflows/ci.yml).

The action runs your config and your app, so use it with the `pull_request` trigger, not `pull_request_target`.

## Scan another app

Write a config that starts the app, reads its data, signs in, and pairs each screen action with its tool. [apps/minibank/guardparity.config.ts](apps/minibank/guardparity.config.ts) is a full example. Then run `node src/cli.ts scan <config>`.

- `steps` can click a button or an item in an open menu. If several rows have the same button, `beside: "Milk"` picks the one in the row with that text.
- `readState` is given an empty page of the same site, for apps that keep their data in the browser (`localStorage` or IndexedDB).

The scan performs the actions for real. Point it only at a local copy with test data, never at a live site.

## MiniBank

```sh
npm start                      # the unguarded build, at http://localhost:4180
npm start -- guarded           # or any other build
npm run reset                  # back to the starting data
```

Sign in as `ravi` with `monsoon-42`. The screen asks for the same approval in every build except `passkey`; what stands behind it differs. In the `passkey` build, set up a passkey under Settings first. The builds are described in [apps/minibank/variants.ts](apps/minibank/variants.ts).

MiniBank is vulnerable on purpose. It listens only on your own machine and uses fake money. Do not deploy it.

## Tests

```sh
npm run typecheck
npm run test:fast              # rules, server and attacks, no browser
npm run build && npm test      # everything, including all 24 MiniBank cases
npm run score                  # works out the accuracy figures from the saved results
```

## Layout

```text
src/adapter/webmcp.ts   the only file that touches the WebMCP API
src/detector/           performs the runs, records what happened, decides the labels
src/report/             text, HTML and Markdown reports
src/approval/           the approval library
src/cli.ts              the command line
apps/minibank/          the demo bank, its config, and the expected answers
docs/                   the accuracy results and the approval library guide
tests/                  includes a second app with a different design
```

## Limits

- Tools are called by a script, not chosen by an AI model. This shows what the site allows, not how often an agent can be fooled.
- MiniBank was built alongside the detector, so its results are a check that the detector works, not a measure of accuracy. For that, see [docs/accuracy.md](docs/accuracy.md), and note how small the sample is.
- Screen actions and tools are paired by hand in the config.
- Typed-text checks are recognised by an English label containing "type".
- The server test repeats JSON and form requests. If a site needs more than that, such as a fresh token in a header, the scan removes the proof from a live request instead, and says "unknown" when that proves nothing.
- Passkey prompts are answered by Chrome's virtual authenticator, not by a real fingerprint reader.
- Passkey approvals in a pop-up window are not recognised.
- WebMCP is experimental. Everything here was checked on Chrome 159.0.8154.112 only.
