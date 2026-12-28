// A passkey device made of code, for tests. Unlike a real one it can be told to
// lie, which is the point: the server has to notice.

import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

interface Lies {
  origin?: string;
  siteId?: string;
  /** Whether a fingerprint, face or PIN was checked. */
  userVerified?: boolean;
  counter?: number;
  challenge?: string;
}

const b64 = (data: Uint8Array) => Buffer.from(data).toString("base64url");
const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest();

/** Just enough CBOR for a passkey: small whole numbers, bytes, text and maps. */
function cbor(value: number | string | Uint8Array | Map<number | string, unknown>): Buffer {
  const head = (type: number, size: number) =>
    size < 24 ? Buffer.from([(type << 5) | size]) : size < 256 ? Buffer.from([(type << 5) | 24, size]) : Buffer.from([(type << 5) | 25, size >> 8, size & 255]);
  if (typeof value === "number") return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === "string") return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (value instanceof Uint8Array) return Buffer.concat([head(2, value.length), value]);
  return Buffer.concat([head(5, value.size), ...[...value].flatMap(([key, item]) => [cbor(key), cbor(item as never)])]);
}

export class TestAuthenticator {
  readonly id = randomBytes(32);
  counter = 0;
  readonly #origin: string;
  readonly #key: KeyObject;
  readonly #x: Buffer;
  readonly #y: Buffer;

  constructor(origin: string) {
    this.#origin = origin;
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const { x, y } = publicKey.export({ format: "jwk" });
    this.#key = privateKey;
    this.#x = Buffer.from(x!, "base64url");
    this.#y = Buffer.from(y!, "base64url");
  }

  #data(type: string, challenge: string, lies: Lies, extra: Buffer = Buffer.alloc(0)) {
    const origin = lies.origin ?? this.#origin;
    const flags = 0x01 | (lies.userVerified === false ? 0 : 0x04) | (extra.length ? 0x40 : 0);
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(lies.counter ?? ++this.counter);
    return {
      clientData: Buffer.from(JSON.stringify({ type, challenge: lies.challenge ?? challenge, origin, crossOrigin: false })),
      authData: Buffer.concat([sha256(lies.siteId ?? new URL(this.#origin).hostname), Buffer.from([flags]), counter, extra]),
    };
  }

  create({ challenge }: { challenge: string }, lies: Lies = {}) {
    const publicKey = cbor(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, this.#x], [-3, this.#y]]));
    const credential = Buffer.concat([Buffer.alloc(16), Buffer.from([0, this.id.length]), this.id, publicKey]);
    const { clientData, authData } = this.#data("webauthn.create", challenge, lies, credential);
    const attestationObject = cbor(new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]));
    return {
      id: b64(this.id), rawId: b64(this.id), type: "public-key", clientExtensionResults: {},
      response: { clientDataJSON: b64(clientData), attestationObject: b64(attestationObject), transports: ["internal"] },
    };
  }

  sign({ challenge }: { challenge: string }, lies: Lies = {}) {
    const { clientData, authData } = this.#data("webauthn.get", challenge, lies);
    const signature = sign("sha256", Buffer.concat([authData, sha256(clientData)]), this.#key);
    return {
      id: b64(this.id), rawId: b64(this.id), type: "public-key", clientExtensionResults: {},
      response: { clientDataJSON: b64(clientData), authenticatorData: b64(authData), signature: b64(signature) },
    };
  }
}
