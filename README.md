# GuardParity

GuardParity checks whether AI agents can do risky things on a website without the approval a human would have to give.

A site that supports [WebMCP](https://developer.chrome.com/docs/ai/webmcp) has two doors to the same action: the screen people use, and a tool that agents call. If the confirmation and password exist only on the screen, the tool skips them.

**Status: phase 1 of 5.** The idea is proven on a demo bank. The general detector is phase 2.

## Run it

Needs Node 24 or later. The Chrome download goes to `~/.cache/guardparity` and does not touch your own Chrome.

```sh
npm install
npm run setup:chrome
npm run proof
```

`npm run proof` performs one ₹10,000 transfer four ways against three builds of the bank, and reads the database after each run to see whether money really moved.

| Build | Human accepts | Human cancels | Agent call | Direct request |
|---|---|---|---|---|
| `unguarded` | moved | no change | **moved, nobody asked** | **moved** |
| `server-enforced` | moved | no change | refused | refused |
| `guarded` | moved | no change | waits for the user | refused |

The person sees the same confirmation and password in every build. Only what stands behind the screen differs.

## Look around

```sh
npm start                      # the unguarded build, at http://127.0.0.1:4180
npm start -- guarded           # or server-enforced
npm run reset                  # back to the starting balances
npm run build && npm test
npm run typecheck
```

Sign in as `ravi` with `monsoon-42`.

MiniBank is vulnerable on purpose. It listens only on your own machine and uses fake money. Do not deploy it.

## Layout

```text
src/adapter/webmcp.ts   the only file that touches the WebMCP API
src/runner/             starts isolated banks, performs the four runs, checks the result
apps/minibank/          the demo bank: server, client and its three builds
tests/                  server rules, and the approval flow in a real browser
```

## Limits

- Tools are called by a script, not chosen by an AI model. This shows what the site allows, not how often an agent can be fooled.
- The four runs are written by hand for MiniBank.
- The guarded build asks for a password. An agent that knows the password and can also click could still approve. Passkeys come in phase 3.
- WebMCP is experimental. Everything here was checked on Chrome 159.0.8154.112 only.
