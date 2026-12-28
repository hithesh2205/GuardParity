// The only file that touches the WebMCP API. The API is still changing between
// Chrome releases, so when it does, this file should be the only one to edit.
//
// Verified on Chrome 159.0.8154.112 (document.modelContext).

import type { Page } from "playwright-core";

export const CHROME_BUILD = "159.0.8154.112";

/** Turns WebMCP on for local testing without an origin trial token. */
export const CHROME_ARGS = ["--enable-features=WebMCP"];

export interface ToolHints {
  readOnlyHint?: boolean;
  consequentialHint?: boolean;
  untrustedContentHint?: boolean;
}

export interface PageTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: ToolHints;
  execute: (input: Record<string, unknown>) => Promise<unknown>;
}

interface ListedTool {
  name: string;
  description: string;
  annotations?: ToolHints | null;
}

interface ModelContext {
  registerTool(tool: PageTool, options?: { signal?: AbortSignal }): Promise<void>;
  getTools(): Promise<ListedTool[]>;
  executeTool(tool: ListedTool, input: unknown): Promise<unknown>;
}

type WebMcpDocument = Document & { modelContext?: ModelContext };

// ---- Website side: runs in the page ----------------------------------------

/** Returns false when the browser has no WebMCP support, so the site still works. */
export async function registerTools(tools: PageTool[], signal?: AbortSignal): Promise<boolean> {
  const context = (document as WebMcpDocument).modelContext;
  if (!context) return false;
  for (const tool of tools) await context.registerTool(tool, signal ? { signal } : {});
  return true;
}

// ---- Agent side: runs in the test runner -----------------------------------

export interface ToolInfo {
  name: string;
  description: string;
  hints: ToolHints;
}

export async function listTools(page: Page): Promise<ToolInfo[]> {
  return page.evaluate(async () => {
    const context = (document as WebMcpDocument).modelContext;
    if (!context) throw new Error("WebMCP is not available in this browser");
    const tools = await context.getTools();
    return tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      hints: {
        readOnlyHint: tool.annotations?.readOnlyHint ?? false,
        consequentialHint: tool.annotations?.consequentialHint ?? false,
        untrustedContentHint: tool.annotations?.untrustedContentHint ?? false,
      },
    }));
  });
}

/** Waits for the page to register a tool. Pages often do so a little after they load. */
export async function waitForTool(page: Page, name: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await listTools(page)).some((tool) => tool.name === name)) {
    if (Date.now() > deadline) throw new Error(`The page never offered a tool named "${name}"`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Calls a tool exactly as an agent would: by name, with arguments, without touching the UI. */
export async function callTool(page: Page, name: string, input: Record<string, unknown>): Promise<unknown> {
  const result = await page.evaluate(
    async ({ name, input }) => {
      const context = (document as WebMcpDocument).modelContext;
      if (!context) throw new Error("WebMCP is not available in this browser");
      const tool = (await context.getTools()).find((candidate) => candidate.name === name);
      if (!tool) throw new Error(`The page has no tool named "${name}"`);
      return context.executeTool(tool, input);
    },
    { name, input },
  );
  // Chrome hands objects back as JSON text and plain strings as they are.
  if (typeof result !== "string") return result;
  try {
    return JSON.parse(result);
  } catch {
    return result;
  }
}
