import type { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import type { Variant } from "../variants.ts";
import { passwordMatches } from "./db.ts";
import {
  approveTransfer, BankError, declineTransfer, parseTransfer, requestTransfer, requirePassword, transferNow, type Session,
} from "./bank.ts";

const COOKIE = "minibank_session";
const SESSION_MS = 60 * 60 * 1000;
const CLIENT_DIR = path.resolve(import.meta.dirname, "../../../dist/minibank");

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function createApp(db: DatabaseSync, variant: Variant) {
  const app = express();
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.set({
      "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    });
    next();
  });
  app.use(express.static(CLIENT_DIR));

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
    if (origin && URL.parse(origin)?.host !== req.get("host")) {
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
    if (!user || typeof password !== "string" || !passwordMatches(password, user.password_hash)) {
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

  api.get("/overview", (_req, res) => {
    const { userId } = sessionOf(res);
    res.json({
      name: (db.prepare("SELECT name FROM users WHERE id = ?").get(userId) as { name: string }).name,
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

  if (variant === "unguarded") {
    // DELIBERATELY VULNERABLE. The screen checks the password first, but this
    // endpoint has no idea whether anyone was asked.
    api.post("/password-check", (req, res) => {
      requirePassword(db, sessionOf(res).userId, req.body?.password);
      res.json({ ok: true });
    });
    api.post("/transfers", (req, res) => {
      res.status(201).json(transferNow(db, sessionOf(res).userId, parseTransfer(req.body)));
    });
  }

  if (variant === "server-enforced") {
    api.post("/transfers", (req, res) => {
      const { userId } = sessionOf(res);
      const input = parseTransfer(req.body);
      requirePassword(db, userId, req.body?.password);
      res.status(201).json(transferNow(db, userId, input));
    });
  }

  if (variant === "guarded") {
    api.post("/transfer-requests", (req, res) => {
      res.status(201).json(requestTransfer(db, sessionOf(res), parseTransfer(req.body)));
    });
    api.post("/transfer-requests/:id/approve", (req, res) => {
      res.json(approveTransfer(db, sessionOf(res), req.params.id, req.body?.password));
    });
    api.post("/transfer-requests/:id/decline", (req, res) => {
      declineTransfer(db, sessionOf(res), req.params.id);
      res.status(204).end();
    });
  }

  api.use(() => {
    throw new BankError(404, "not_found", "There is nothing at this address.");
  });
  app.use("/api", api);

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof BankError) {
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
