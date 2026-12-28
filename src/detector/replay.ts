import type { APIRequestContext } from "playwright-core";
import type { RecordedRequest } from "./recorder.ts";

export interface ReplayResult {
  /** False when the value was never sent, so the server cannot be checking it. */
  omitted: boolean;
  statuses: number[];
}

/**
 * Repeats a person's requests without the page, leaving out one value if asked.
 * Ids that the server made up in the first run are swapped for the new ones.
 */
export async function replay(api: APIRequestContext, origin: string, requests: RecordedRequest[], omit?: string): Promise<ReplayResult> {
  const renamed = new Map<string, string>();
  const result: ReplayResult = { omitted: false, statuses: [] };
  for (const request of requests) {
    const swapped = mapStrings(request.body, (text) => renamed.get(text) ?? text);
    const body = omit === undefined ? swapped : without(swapped, omit, () => (result.omitted = true));
    const path = request.path.split(/([/?&=])/).map((part) => renamed.get(part) ?? part).join("");
    const response = await api.fetch(origin + path, {
      method: request.method,
      ...(body === null ? {} : request.form ? { form: body as Record<string, string> } : { data: body }),
    });
    result.statuses.push(response.status());
    learnNames(request.response, await response.json().catch(() => null), renamed);
  }
  return result;
}

function mapStrings(value: unknown, change: (text: string) => string): unknown {
  if (typeof value === "string") return change(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, change));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapStrings(item, change)]));
  return value;
}

function without(value: unknown, secret: string, onFound: () => void): unknown {
  if (Array.isArray(value)) return value.map((item) => without(item, secret, onFound));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) => {
      if (item === secret) {
        onFound();
        return [];
      }
      return [[key, without(item, secret, onFound)]];
    }),
  );
}

/** Pairs up strings at the same place in the old and new response. Short ones are too likely to be ordinary words. */
function learnNames(before: unknown, after: unknown, renamed: Map<string, string>): void {
  if (typeof before === "string" && typeof after === "string") {
    if (before.length >= 8 && before !== after) renamed.set(before, after);
  } else if (before && after && typeof before === "object" && typeof after === "object") {
    for (const [key, value] of Object.entries(before)) learnNames(value, (after as Record<string, unknown>)[key], renamed);
  }
}
