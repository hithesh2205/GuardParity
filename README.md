# GuardParity

GuardParity checks whether AI agents can do risky things on a website without the approval a human would have to give.

A site that supports [WebMCP](https://developer.chrome.com/docs/ai/webmcp) has two doors to the same action: the screen people use, and a tool that agents call. If the confirmation and password exist only on the screen, the tool skips them.

**Status: phase 2 of 5.** The detector works on MiniBank, the demo bank in this repo, and on a second small test app. It has not been tried on real-world apps yet.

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

The evidence is in `output/report.html` and `output/report.json`. Leave out `--target` to scan all seven builds. The exit code is 0 when nothing is unprotected, 1 when an approval is missing, and 2 when something could not be judged.

## How it decides

A missing popup is not proof of a bug, because the server may still refuse. So each action is really performed, on a fresh copy of the app each time, and the app's data is compared before and after.

| Run | What it shows |
|---|---|
| A person approves | Which checks the screen has, and what the action changes |
| A person cancels | Whether those checks really stop the action |
| The agent's tool is called, the user says no | Whether the tool asks, and whether "no" is respected |
| The agent's tool is called, the user says yes | Whether any check is missing from what the tool asks |
| The person's requests are repeated without the password or typed text | Whether the server enforces the check itself |

| Label | Meaning |
|---|---|
| Kept | The tool stopped and the same check appeared |
| Moved | An equal check appeared on another page |
| Blocked by server | The check never appeared, but the server refused the call |
| Left to agent | The site only sets `consequentialHint`, so it depends on the agent |
| **Lost** | The check was missing or ignored, and the action still happened |
| **Broken on screen** | The check does not stop the action even for a person |
| Inconclusive | Not proven either way, for example because the tool was given bad input |

## Scan another app

Write a config that starts the app, reads its data, signs in, and pairs each screen action with its tool. [apps/minibank/guardparity.config.ts](apps/minibank/guardparity.config.ts) is a full example. Then run `node src/cli.ts scan <config>`.

The scan performs the actions for real. Point it only at a local copy with test data, never at a live site.

## MiniBank

```sh
npm start                      # the unguarded build, at http://127.0.0.1:4180
npm start -- guarded           # or any other build
npm run reset                  # back to the starting data
```

Sign in as `ravi` with `monsoon-42`. The screen asks for the same approval in every build; what stands behind it differs. The builds are described in [apps/minibank/variants.ts](apps/minibank/variants.ts).

MiniBank is vulnerable on purpose. It listens only on your own machine and uses fake money. Do not deploy it.

## Tests

```sh
npm run typecheck
npm run test:fast              # rules and server, no browser
npm run build && npm test      # everything, including all 21 MiniBank cases
```

## Layout

```text
src/adapter/webmcp.ts   the only file that touches the WebMCP API
src/detector/           performs the runs, records what happened, decides the labels
src/report/             text and HTML reports
src/cli.ts              the command line
apps/minibank/          the demo bank, its config, and the expected answers
tests/                  includes a second app with a different design
```

## Limits

- Tools are called by a script, not chosen by an AI model. This shows what the site allows, not how often an agent can be fooled.
- MiniBank was built alongside the detector, so its results are a check that the detector works, not a measure of accuracy. That needs apps it has not seen.
- Screen actions and tools are paired by hand in the config.
- Typed-text checks are recognised by an English label containing "type".
- The server test repeats JSON and form requests. If a site needs more than that, such as a fresh token in a header, the result is "unknown" rather than a guess.
- An agent that knows the password and can click could still approve by itself. Passkeys come in phase 3.
- WebMCP is experimental. Everything here was checked on Chrome 159.0.8154.112 only.
