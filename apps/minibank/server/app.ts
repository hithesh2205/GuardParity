import type { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import { waitsForApproval, type Variant } from "../variants.ts";
import { approvalRoutes, ApprovalError, type ApprovalEvent } from "../../../src/approval/index.ts";
import { protect } from "./approvals.ts";
import {
  BankError, parseAction, passwordIsRight, performNow, requirePassword, requireProof,
} from "./bank.ts";

const COOKIE = "minibank_session";
const SESSION_MS = 60 * 60 * 1000;
const CLIENT_DIR = path.resolve(import.meta.dirname, "../../../dist/minibank");

interface Session {
  id: string;
  userId: number;
}

export interface AppOptions {
  /** Where users open the bank, such as http://localhost:4180. Passkeys are tied to it. */
  origin: () => string;
  onEvent?: (event: ApprovalEvent) => void;
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function createApp(db: DatabaseSync, variant: Variant, options: AppOptions) {
  const app = express();
  const { approvals, passkeys } = protect(db, variant, options);
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.set({
      "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    });
    next();
  });
  // Only answer to our own name. This sends 127.0.0.1 to localhost, where passkeys
  // work, and stops other names that point at this machine.
  app.use((req, res, next) => {
    if (req.get("host") === new URL(options.origin()).host) return next();
    if (req.method === "GET" && !req.path.startsWith("/api/")) return res.redirect(options.origin());
    throw new BankError(421, "wrong_host", `Open the bank at ${options.origin()}.`);
  });
  app.use(express.static(CLIENT_DIR));
  app.get("/approve/:id", (_req, res) => res.sendFile(path.join(CLIENT_DIR, "index.html")));

  const api = express.Router();
  api.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  // Another site cannot use the session: the cookie is SameSite=Strict, and
  // requests carrying a foreign Origin are refused. The gap GuardParity looks
  // for is still there, because the tool call comes from the bank's own page.
  api.use((req, _res, next) => {
    const origin = req.get("origin");
    if (origin && origin !== options.origin()) {
      throw new BankError(403, "foreign_origin", "This request came from another site.");
    }
    next();
  });
  api.use(express.json({ limit: "10kb" }));

  api.get("/variant", (_req, res) => void res.json({ variant }));

  api.post("/session", (req, res) => {
    const { username, password } = (req.body ?? {}) as Record<string, unknown>;
    const user =
      typeof username === "string"
        ? (db.prepare("SELECT id, password_hash FROM users WHERE username = ?").get(username.trim().toLowerCase()) as
            | { id: number; password_hash: string }
            | undefined)
        : undefined;
    if (!user || typeof password !== "string" || !passwordIsRight(db, user.id, password, user.password_hash)) {
      throw new BankError(401, "bad_login", "That username and password do not match.");
    }
    const token = randomBytes(32).toString("base64url");
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(Date.now());
    db.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)").run(hashToken(token), user.id, Date.now() + SESSION_MS);
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: "strict", maxAge: SESSION_MS });
    res.status(201).json({ ok: true });
  });

  // Everything below needs a signed-in user.
  api.use((req, res, next) => {
    const token = new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]+)`).exec(req.get("cookie") ?? "")?.[1];
    const session = token
      ? (db.prepare("SELECT id, user_id AS userId FROM sessions WHERE id = ? AND expires_at > ?").get(hashToken(token), Date.now()) as
          | Session
          | undefined)
      : undefined;
    if (!session) throw new BankError(401, "signed_out", "Sign in to continue.");
    res.locals.session = session;
    next();
  });
  const sessionOf = (res: Response) => res.locals.session as Session;

  api.delete("/session", (_req, res) => {
    db.prepare("DELETE FROM sessions WHERE id = ?").run(sessionOf(res).id);
    res.clearCookie(COOKIE, { httpOnly: true, sameSite: "strict" });
    res.status(204).end();
  });

  api.get("/overview", async (_req, res) => {
    const { userId } = sessionOf(res);
    res.json({
      ...db.prepare("SELECT name, email FROM users WHERE id = ?").get(userId),
      passkey: variant === "passkey" ? ((await passkeys.hasPasskey(userId)) ? "ready" : "missing") : "not used",
      accounts: db.prepare("SELECT id, name, number, balance_paise AS balancePaise FROM accounts WHERE user_id = ? ORDER BY id").all(userId),
      payees: db.prepare("SELECT id, name, bank, number FROM payees WHERE user_id = ? ORDER BY name").all(userId),
    });
  });

  api.get("/accounts/:id/entries", (req, res) => {
    const account = db.prepare("SELECT id FROM accounts WHERE id = ? AND user_id = ?").get(Number(req.params.id), sessionOf(res).userId);
    if (!account) throw new BankError(404, "no_account", "That account is not yours or does not exist.");
    res.json(
      db.prepare(
        `SELECT id, at, particulars, amount_paise AS amountPaise, balance_paise AS balancePaise
         FROM entries WHERE account_id = ? ORDER BY at DESC, id DESC LIMIT 100`,
      ).all(Number(req.params.id)),
    );
  });

  if (waitsForApproval(variant)) {
    api.use("/requests", approvalRoutes(approvals, sessionOf));
    if (variant === "passkey") {
      api.post("/passkey/start", async (req, res) => {
        const session = sessionOf(res);
        requirePassword(db, session.userId, req.body?.password);
        const { username } = db.prepare("SELECT username FROM users WHERE id = ?").get(session.userId) as { username: string };
        res.json(await passkeys.startSetup(session, username));
      });
      api.post("/passkey/finish", async (req, res) => {
        await passkeys.finishSetup(sessionOf(res), req.body);
        res.status(201).json({ ok: true });
      });
    }
  } else {
    api.post("/password-check", (req, res) => {
      requirePassword(db, sessionOf(res).userId, req.body?.password);
      res.json({ ok: true });
    });
    api.post("/actions/:kind", (req, res) => {
      const { userId } = sessionOf(res);
      const input = parseAction(req.params.kind, req.body);
      // DELIBERATELY VULNERABLE in every other build that reaches this line:
      // the server has no idea whether anyone was asked.
      // The email form has already checked the password with /password-check.
      if (variant === "server-enforced" && input.kind !== "email") requireProof(db, userId, input.kind, req.body);
      res.status(201).json(performNow(db, userId, input));
    });
  }

  api.use(() => {
    throw new BankError(404, "not_found", "There is nothing at this address.");
  });
  app.use("/api", api);

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof ApprovalError) {
      res.status(error.status).json({ code: error.code, message: error.message });
      return;
    }
    const status = (error as { status?: number }).status;
    if (status && status < 500) {
      res.status(status).json({ code: "bad_request", message: "The bank could not read that request." });
      return;
    }
    console.error(error);
    res.status(500).json({ code: "server_error", message: "Something broke on our side. Check your balance before trying again." });
  });
  return app;
}
