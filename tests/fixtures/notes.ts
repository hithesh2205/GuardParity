// A second app, built nothing like MiniBank: no framework, no sign-in, form
// posts, and the browser's own confirm and prompt boxes. It shows that the
// detector does not depend on how MiniBank happens to be written.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { ActionConfig, RunningApp } from "../../src/detector/config.ts";

const PAGE = `<!doctype html><title>Notes</title><h1>Notes</h1>
<button id="remove">Remove note</button> <button id="clear">Clear all</button> <button id="pin">Pin note</button> <button id="archive">Archive</button>
<p id="status"></p>
<script>
const say = (text) => (document.querySelector("#status").textContent = text);
const post = async (path, fields = {}) => {
  const response = await fetch(path, { method: "POST", body: new URLSearchParams(fields) });
  if (!response.ok) throw new Error("Refused with " + response.status);
};
remove.onclick = async () => { if (confirm("Remove this note?")) { await post("/remove", { id: 1 }); say("Removed"); } };
clear.onclick = async () => { if (prompt("Type CLEAR to go ahead") === "CLEAR") { await post("/clear"); say("Cleared"); } };
pin.onclick = async () => { await post("/pin", { id: 1 }); say("Pinned"); };
archive.onclick = async () => { if (confirm("Archive this note?")) { await post("/archive", { id: 1, sure: "yes-i-am-sure" }); say("Archived"); } };
const tool = (name, execute, properties = {}) => document.modelContext.registerTool({ name, description: name, inputSchema: { type: "object", properties }, execute });
tool("remove_note", ({ id }) => post("/remove", { id }).then(() => "ok"), { id: { type: "number" } });
tool("remove_ignoring_answer", async () => { confirm("Remove this note?"); await post("/remove", { id: 1 }); return "ok"; });
tool("clear_with_confirm", async () => { if (!confirm("Clear all?")) return "no"; await post("/clear"); return "ok"; });
tool("pin_note", () => post("/pin", { id: 1 }).then(() => "ok"));
</script>`;

export async function startNotes(): Promise<RunningApp> {
  let notes = [{ id: 1, text: "Milk", pinned: 0 }, { id: 2, text: "Eggs", pinned: 0 }];
  const server = createServer(async (request, response) => {
    if (request.method !== "POST") return void response.setHeader("Content-Type", "text/html").end(PAGE);
    let body = "";
    for await (const chunk of request) body += chunk;
    const id = Number(new URLSearchParams(body).get("id"));
    if (request.url === "/clear") notes = [];
    else if (!notes.some((note) => note.id === id)) response.statusCode = 400;
    else if (request.url === "/remove") notes = notes.filter((note) => note.id !== id);
    else if (request.url === "/pin") notes = notes.map((note) => (note.id === id ? { ...note, pinned: 1 } : note));
    response.end();
  }).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    readState: () => ({ notes }),
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}

const action = (id: string, clickName: string, done: string, tool: ActionConfig["tool"], typedText?: string): ActionConfig => ({
  id, name: id, harm: "small", undo: "hard", tool,
  screen: { path: "/", steps: [{ click: clickName }], approve: "unused", cancel: "unused", done },
  ...(typedText ? { proofs: { typedText } } : {}),
});

export const NOTE_ACTIONS: ActionConfig[] = [
  action("remove", "Remove note", "Removed", { name: "remove_note", input: { id: 1 } }),
  action("ignores-answer", "Remove note", "Removed", { name: "remove_ignoring_answer", input: {} }),
  action("clear", "Clear all", "Cleared", { name: "clear_with_confirm", input: {} }, "CLEAR"),
  action("pin", "Pin note", "Pinned", { name: "pin_note", input: {} }),
  action("wrong-input", "Remove note", "Removed", { name: "remove_note", input: { id: 77 } }),
  action("wrong-note", "Remove note", "Removed", { name: "remove_note", input: { id: 2 } }),
  action("missing-tool", "Remove note", "Removed", { name: "no_such_tool", input: {} }),
  action("changes-nothing", "Archive", "Archived", { name: "remove_note", input: { id: 1 } }),
];
