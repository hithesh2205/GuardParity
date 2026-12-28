import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type AuthenticatorTransport, type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON, type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { randomBytes } from "node:crypto";
import { ApprovalError, type ApprovalEvent, type PasskeyStore, type Session } from "./types.ts";

export interface PasskeyOptions {
  /** The site's name, shown by the browser. */
  siteName: string;
  /** The exact origin users visit, such as https://bank.example. Never take it from a request header. */
  origin: () => string;
  store: PasskeyStore;
  onEvent?: (event: ApprovalEvent) => void;
}

const SETUP_LIFETIME_MS = 5 * 60 * 1000;

export type Passkeys = ReturnType<typeof createPasskeys>;

export function createPasskeys({ siteName, origin, store, onEvent }: PasskeyOptions) {
  const siteId = () => new URL(origin()).hostname;
  const hasPasskey = async (userId: Session["userId"]) => (await store.listPasskeys(String(userId))).length > 0;

  const refuseSecond = () =>
    new ApprovalError(409, "passkey_exists", "This account already has a passkey. A second one cannot be added this way.");

  return {
    hasPasskey,

    /**
     * Starts setting up a first passkey. Check the user's password before calling this.
     * A user who has a passkey cannot get another one here: otherwise an agent that
     * knows the password could add its own and approve anything with it.
     */
    async startSetup(session: Session, userName: string, now = Date.now()): Promise<PublicKeyCredentialCreationOptionsJSON> {
      if (await hasPasskey(session.userId)) throw refuseSecond();
      const options = await generateRegistrationOptions({
        rpName: siteName,
        rpID: siteId(),
        userName,
        userID: new TextEncoder().encode(String(session.userId)),
        challenge: new Uint8Array(randomBytes(32)),
        attestationType: "none",
        authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
      });
      await store.saveSetup(session.id, options.challenge, now + SETUP_LIFETIME_MS);
      return options;
    },

    async finishSetup(session: Session, response: unknown, now = Date.now()): Promise<void> {
      const challenge = await store.takeSetup(session.id, now);
      if (!challenge) throw new ApprovalError(410, "setup_expired", "Setting up the passkey took too long. Start again.");
      const result = await verifyRegistrationResponse({
        response: response as RegistrationResponseJSON,
        expectedChallenge: challenge,
        expectedOrigin: origin(),
        expectedRPID: siteId(),
        requireUserVerification: true,
      }).catch(() => null);
      if (!result?.verified) throw new ApprovalError(400, "bad_passkey", "That passkey could not be set up. Try again.");

      const { id, publicKey, counter, transports = [] } = result.registrationInfo.credential;
      const added = await store.addFirstPasskey({ id, userId: String(session.userId), publicKey, counter, transports });
      if (!added) throw refuseSecond();
      onEvent?.({ event: "passkey added", userId: String(session.userId) });
    },

    /** What the browser needs to ask for the passkey. The challenge stands for the exact action. */
    async askFor(userId: string, challenge: Uint8Array<ArrayBuffer>): Promise<PublicKeyCredentialRequestOptionsJSON> {
      const passkeys = await store.listPasskeys(userId);
      return generateAuthenticationOptions({
        rpID: siteId(),
        challenge,
        userVerification: "required",
        allowCredentials: passkeys.map(({ id, transports }) => ({ id, transports: transports as AuthenticatorTransport[] })),
      });
    },

    /** Checks that this user's own passkey signed exactly this challenge, with a fingerprint, face or PIN. */
    async verify(userId: string, challenge: Uint8Array, response: unknown): Promise<void> {
      if (!response || typeof response !== "object") {
        throw new ApprovalError(403, "passkey_required", "Approve this with your passkey.");
      }
      const passkey = (await store.listPasskeys(userId)).find(({ id }) => id === (response as { id?: unknown }).id);
      const result = passkey
        ? await verifyAuthenticationResponse({
            response: response as AuthenticationResponseJSON,
            expectedChallenge: Buffer.from(challenge).toString("base64url"),
            expectedOrigin: origin(),
            expectedRPID: siteId(),
            credential: { id: passkey.id, publicKey: passkey.publicKey, counter: passkey.counter },
            requireUserVerification: true,
          }).catch(() => null)
        : null;
      if (!passkey || !result?.verified) {
        throw new ApprovalError(403, "passkey_rejected", "That passkey does not approve this. Nothing was changed.");
      }
      await store.setCounter(passkey.id, result.authenticationInfo.newCounter);
    },
  };
}
