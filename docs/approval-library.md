# The approval library

`src/approval` makes the server insist on the user's approval, whichever door a request comes through. The screen and the agent tool both call the same two steps:

1. **Ask.** The server checks the input, looks up the details, and stores them. Nothing happens yet.
2. **Approve.** The user reads the stored details and approves them. The server then runs exactly what was stored, once.

## Use it

```ts
import { approvalRoutes, createApprovals, createPasskeys, sqliteStore } from "./src/approval/index.ts";

const store = sqliteStore(db);
const passkeys = createPasskeys({ siteName: "My Bank", origin: () => "https://bank.example", store });

const approvals = createApprovals({
  store,
  passkeys,
  actions: {
    transfer: {
      approvedBy: "passkey",
      parse: (raw) => parseTransfer(raw),                                // throw if it is not valid
      describe: (session, input) => lookUpTransfer(session.userId, input), // what the user will read
      run: (session, input) => bank.transfer(session.userId, input),
    },
  },
});

app.use("/api/requests", requireSignIn, approvalRoutes(approvals, (res) => res.locals.session));
```

In the page, pass `passkey` from the reply to `startAuthentication` of `@simplewebauthn/browser`, and send the answer to `/api/requests/:id/approve` as `{ passkey }`. [apps/minibank](../apps/minibank) is a full example: [server/approvals.ts](../apps/minibank/server/approvals.ts) and [client/confirm.ts](../apps/minibank/client/confirm.ts).

To use another database, implement `ApprovalStore` and `PasskeyStore` from [types.ts](../src/approval/types.ts). Each method must be atomic.

## Which approval to use

| Approval | Stops an agent that only calls tools | Stops an agent that can also click and knows the password |
|---|---|---|
| `confirmed: true` sent by the tool | No | No |
| Confirmation box in the page, not checked by the server | No, if the tool skips it | No |
| Password or typed text, checked by the server | Yes | **No** |
| Passkey, checked by the server | Yes | Yes |

The last column is tested in [approval.test.ts](../tests/approval.test.ts): the same clicking agent gets past the password and is stopped by the passkey.

## How a passkey is tied to the action

A passkey signs a value chosen by the server. Here that value is a hash of the request's id, a random number, the session, the user, the action, its input, the details shown, and the expiry time. When the signature comes back, the hash is worked out again from what is stored. A signature for ₹100 therefore cannot approve ₹10,000, even if someone edits the stored request in between.

## Attacks that are tested

All of these are in [attacks.test.ts](../tests/attacks.test.ts) and leave the data unchanged.

| Attack | What stops it |
|---|---|
| Change the amount or payee while approving | Only the stored action runs |
| Use a signature for a small transfer on a large one | The signature covers the action |
| Edit the stored request in the database | The signature no longer matches |
| Use an approval twice, or 20 times at once | It can be claimed once |
| Use an old approval | It expires after two minutes |
| Approve from another session or as another user | Requests belong to one session |
| Approve with someone else's passkey | Only the user's own passkeys count |
| Answer without a fingerprint, face or PIN | User verification is required |
| Reuse an answer from a phishing site | The site's address is checked |
| Use a copied device | Its counter is behind |
| Send a password, `confirmed: true` or junk instead | Only a valid passkey answer is accepted |
| Know the password and add another passkey | Not possible once the user has one |
| Race to add two first passkeys | Only one is stored |
| Edit the payee after the user read the details | The approval is cancelled |
| Hide or reverse letters in a payee's name | Invisible characters are removed |
| Bury the user in requests | At most three can wait |
| Guess the password, in parallel too | Five wrong tries, then a 15-minute wait |

## What it does not do

- **It does not stop prompt injection.** The agent can still be fooled. The fooled agent just cannot finish the action alone.
- **It cannot make people read.** Someone who approves without looking is not protected. Ask only for actions that matter.
- **It does not protect a page that already runs an attacker's script.** That script can show one thing and request another. The passkey prompt itself does not show the amount.
- **The first passkey is trusted.** An agent that knows the password and gets there before the user could set up its own. Set up passkeys when the account is created.
- **There is no way to replace a lost passkey yet.** A real site needs one that is as strong as the passkey.
- **An action that is cut off halfway is not repeated.** That is the safe choice for payments, but the user has to start again.
- An agent can use up the five password tries and make the user wait 15 minutes. Passkeys do not have this problem.
- It has not been reviewed by an outside security expert.
