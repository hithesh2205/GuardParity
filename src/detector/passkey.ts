import type { BrowserContext, Page } from "playwright-core";

const BINDING = "__guardparityPasskey";

/**
 * A stand-in for the user's fingerprint reader, using Chrome's virtual
 * authenticator, and a watch on when the site asks for it.
 */
export class PasskeyDevice {
  /** Ids of passkeys that were used, to recognise them in requests later. */
  readonly used = new Set<string>();
  /** Called when the site asks for a passkey, before the device answers. */
  onAsked: () => Promise<void> = async () => {};
  #setUserPresent: (present: boolean) => Promise<void> = async () => {};

  static async attach(context: BrowserContext): Promise<PasskeyDevice> {
    const device = new PasskeyDevice();
    await context.exposeBinding(BINDING, async (_source, usedId?: string) => {
      if (usedId) device.used.add(usedId);
      else await device.onAsked();
    });
    await context.addInitScript((binding) => {
      if (!navigator.credentials) return;
      const tell = (window as unknown as Record<string, (id?: string) => Promise<void>>)[binding]!;
      const original = navigator.credentials.get.bind(navigator.credentials);
      navigator.credentials.get = async (options) => {
        if (!options?.publicKey) return original(options);
        await tell();
        const credential = await original(options);
        if (credential) await tell(credential.id);
        return credential;
      };
    }, BINDING);
    return device;
  }

  async addTo(page: Page): Promise<void> {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    });
    this.#setUserPresent = async (present) => void (await cdp.send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified: present }));
  }

  /** From now on the fingerprint check fails, as it does when the user is not the one asking. */
  refuse = () => this.#setUserPresent(false);
}
