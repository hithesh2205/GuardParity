// A second app, built nothing like MiniBank: no framework, no sign-in, form
// posts, and the browser's own confirm and prompt boxes. It shows that the
// detector does not depend on how MiniBank happens to be written.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Page } from "playwright-core";
import type { ActionConfig, RunningApp } from "../../src/detector/config.ts";

const PAGE = `<!doctype html><title>Notes</title><h1>Notes</h1>
<button id="remove">Remove note</button> <button id="clear">Clear all</button> <details><summary>More</summary><button id="pin">Pin note</button></details> <button id="archive">Archive</button> <button id="lock">Lock note</button> <button id="slow">Remove slowly</button>
<dialog><h2>Remove slowly?</h2><button id="yes">Yes</button> <button id="no">No</button></dialog>
<section role="alertdialog" id="ask" hidden><h2>Delete for good?</h2><button id="sure">Yes</button> <button id="keep">No</button></section>
<button id="details">Details</button>
<aside role="dialog" id="panel" hidden><h2>Note 1</h2><button id="erase">Erase note</button></aside>
<p id="status"></p>
<script>
// Stays open for as long as the page does, like many live-updating sites.
new EventSource("/live");
const say = (text) => (document.querySelector("#status").textContent = text);
const post = async (path, fields = {}) => {
  const response = await fetch(path, { method: "POST", body: new URLSearchParams(fields) });
  if (!response.ok) throw new Error("Refused with " + response.status);
};
remove.onclick = async () => { if (confirm("Remove this note?")) { await post("/remove", { id: 1 }); say("Removed"); } };
clear.onclick = async () => { if (prompt("Type CLEAR to go ahead") === "CLEAR") { await post("/clear"); say("Cleared"); } };
pin.onclick = async () => { await post("/pin", { id: 1 }); say("Pinned"); };
archive.onclick = async () => { if (confirm("Archive this note?")) { await post("/archive", { id: 1, sure: "yes-i-am-sure" }); say("Archived"); } };
// Asks for a passkey, then ignores the answer: the server never sees it.
lock.onclick = async () => {
  await navigator.credentials.get({ publicKey: { challenge: new Uint8Array(32), userVerification: "required" } });
  await post("/lock", { id: 1 });
  say("Locked");
};
// Renames its button while it works, like many real sites.
const box = document.querySelector("dialog");
const askSlowly = () => new Promise((resolve) => {
  yes.textContent = "Yes";
  box.showModal();
  no.onclick = () => { box.close(); resolve("no"); };
  yes.onclick = async () => {
    yes.textContent = "Working";
    await new Promise((done) => setTimeout(done, 600));
    await post("/remove", { id: 1 });
    box.close();
    say("Removed");
    resolve("ok");
  };
});
slow.onclick = askSlowly;
// The question opens on top of a side panel, which is a dialog too but asks nothing.
details.onclick = () => (panel.hidden = false);
const askOnTop = () => new Promise((resolve) => {
  ask.hidden = false;
  keep.onclick = () => { ask.hidden = true; resolve("no"); };
  sure.onclick = async () => { ask.hidden = true; await post("/remove", { id: 1 }); say("Removed"); resolve("ok"); };
});
erase.onclick = askOnTop;
const tool = (name, execute, properties = {}) => document.modelContext.registerTool({ name, description: name, inputSchema: { type: "object", properties }, execute });
tool("remove_note", ({ id }) => post("/remove", { id }).then(() => "ok"), { id: { type: "number" } });
tool("remove_ignoring_answer", async () => { confirm("Remove this note?"); await post("/remove", { id: 1 }); return "ok"; });
tool("clear_with_confirm", async () => { if (!confirm("Clear all?")) return "no"; await post("/clear"); return "ok"; });
tool("lock_note", () => post("/lock", { id: 1 }).then(() => "ok"));
tool("remove_slowly", askSlowly);
tool("erase_politely", () => { panel.hidden = false; return askOnTop(); });
tool("erase_with_panel", () => { panel.hidden = false; return post("/remove", { id: 1 }).then(() => "ok"); });
tool("refuse", () => ({ isError: true, content: [{ type: "text", text: "Notes are read-only today" }] }));
tool("pin_note", () => post("/pin", { id: 1 }).then(() => "ok"));
</script>`;

export async function startNotes(): Promise<RunningApp> {
  let notes = [{ id: 1, text: "Milk", pinned: 0 }, { id: 2, text: "Eggs", pinned: 0 }];
  const server = createServer(async (request, response) => {
    if (request.url === "/live") return void response.writeHead(200, { "Content-Type": "text/event-stream" }).write(": hello\n\n");
    if (request.method !== "POST") return void response.setHeader("Content-Type", "text/html").end(PAGE);
    let body = "";
    for await (const chunk of request) body += chunk;
    const id = Number(new URLSearchParams(body).get("id"));
    if (request.url === "/clear") notes = [];
    else if (!notes.some((note) => note.id === id)) response.statusCode = 400;
    else if (request.url === "/remove") notes = notes.filter((note) => note.id !== id);
    else if (request.url === "/lock") notes = notes.map((note) => (note.id === id ? { ...note, text: "locked" } : note));
    else if (request.url === "/pin") notes = notes.map((note) => (note.id === id ? { ...note, pinned: 1 } : note));
    response.end();
  }).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    readState: () => ({ notes }),
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}

const action = (id: string, clickName: string, done: string, tool: ActionConfig["tool"], proofs?: ActionConfig["proofs"]): ActionConfig => ({
  id, name: id, harm: "small", undo: "hard", tool,
  screen: { path: "/", steps: [{ click: clickName }], approve: "Yes", cancel: "No", done },
  ...(proofs ? { proofs } : {}),
});

const onPanel = (id: string, tool: string): ActionConfig => {
  const base = action(id, "Details", "Removed", { name: tool, input: {} });
  return { ...base, screen: { ...base.screen, steps: [{ click: "Details" }, { click: "Erase note" }] } };
};

const pin = action("pin", "Pin note", "Pinned", { name: "pin_note", input: {} });

export const NOTE_ACTIONS: ActionConfig[] = [
  action("remove", "Remove note", "Removed", { name: "remove_note", input: { id: 1 } }),
  action("ignores-answer", "Remove note", "Removed", { name: "remove_ignoring_answer", input: {} }),
  action("clear", "Clear all", "Cleared", { name: "clear_with_confirm", input: {} }, { typedText: "CLEAR" }),
  { ...pin, screen: { ...pin.screen, steps: [{ open: "More" }, ...pin.screen.steps] } },
  action("lock", "Lock note", "Locked", { name: "lock_note", input: {} }, { passkey: true }),
  action("slow", "Remove slowly", "Removed", { name: "remove_slowly", input: {} }),
  onPanel("panel-asks", "erase_politely"),
  onPanel("panel-skips", "erase_with_panel"),
  action("tool-reports-error", "Remove note", "Removed", { name: "refuse", input: {} }),
  action("wrong-input", "Remove note", "Removed", { name: "remove_note", input: { id: 77 } }),
  action("wrong-note", "Remove note", "Removed", { name: "remove_note", input: { id: 2 } }),
  action("missing-tool", "Remove note", "Removed", { name: "no_such_tool", input: {} }),
  action("changes-nothing", "Archive", "Archived", { name: "remove_note", input: { id: 1 } }),
];

/** Puts a passkey on the scan's virtual device, as a real site's setup page would. */
export async function signInToNotes(page: Page, app: RunningApp): Promise<void> {
  await page.goto(app.url);
  await page.evaluate(async () => {
    await navigator.credentials.create({
      publicKey: {
        challenge: new Uint8Array(32), rp: { name: "Notes" }, user: { id: new Uint8Array(8), name: "me", displayName: "Me" },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }], authenticatorSelection: { residentKey: "required", userVerification: "required" },
      },
    });
  });
}
