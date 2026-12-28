import type { BrowserContext, Request } from "playwright-core";

export interface RecordedRequest {
  method: string;
  path: string;
  body: unknown;
  form: boolean;
  status: number;
  response: unknown;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Listens to the app's own traffic. Requests are held in memory only; reports get a redacted copy. */
export class Recorder {
  readonly requests: RecordedRequest[] = [];
  readonly #origin: string;
  #open = new Set<Request>();
  #lastActivity = Date.now();

  constructor(context: BrowserContext, origin: string) {
    this.#origin = origin;
    context.on("request", (request) => {
      this.#open.add(request);
      this.#lastActivity = Date.now();
    });
    // A read is over once it is answered. Live connections never finish, and neither do
    // answers the page does not look at. Requests that can change something are always waited for.
    context.on("response", (response) => {
      if (SAFE_METHODS.has(response.request().method())) this.#close(response.request());
    });
    context.on("requestfinished", (request) => void this.#finish(request));
    context.on("requestfailed", (request) => this.#close(request));
  }

  isQuiet(ms: number): boolean {
    return this.#open.size === 0 && Date.now() - this.#lastActivity >= ms;
  }

  async waitUntilQuiet(ms: number, timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!this.isQuiet(ms)) {
      if (Date.now() > deadline) throw new Error(`The page was still loading after ${timeoutMs / 1000} seconds`);
      await sleep(25);
    }
  }

  /** Start counting silence from now, for when the scan itself just did something. */
  touch(): void {
    this.#lastActivity = Date.now();
  }

  /** Forget everything so far, such as the sign-in. */
  clear(): void {
    this.requests.length = 0;
  }

  async #finish(request: Request): Promise<void> {
    const url = new URL(request.url());
    if (!SAFE_METHODS.has(request.method()) && url.origin === this.#origin) {
      // Take the place in line now, so the order is the order in which requests finished.
      const form = (request.headers()["content-type"] ?? "").includes("form-urlencoded");
      const entry: RecordedRequest = {
        method: request.method(), path: url.pathname + url.search, body: parseBody(request.postData(), form), form, status: 0, response: null,
      };
      this.requests.push(entry);
      const response = await request.response().catch(() => null);
      entry.status = response?.status() ?? 0;
      entry.response = parseJson(await response?.text().catch(() => ""));
    }
    this.#close(request);
  }

  #close(request: Request): void {
    this.#open.delete(request);
    this.#lastActivity = Date.now();
  }
}

function parseBody(text: string | null, form: boolean): unknown {
  if (!text) return null;
  return form ? Object.fromEntries(new URLSearchParams(text)) : parseJson(text);
}

function parseJson(text: string | undefined): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
