import { Router, type Response } from "express";
import type { Approvals } from "./approvals.ts";
import type { Session } from "./types.ts";

/**
 * The approval steps as routes. Mount them behind your own sign-in check and
 * protection against requests from other sites.
 */
export function approvalRoutes(approvals: Approvals, sessionOf: (res: Response) => Session): Router {
  const router = Router();
  router.post("/", async (req, res) => {
    const { kind, ...input } = (req.body ?? {}) as Record<string, unknown>;
    res.status(201).json(await approvals.request(sessionOf(res), kind, input));
  });
  router.get("/:id", async (req, res) => void res.json(await approvals.read(sessionOf(res), req.params.id)));
  router.post("/:id/approve", async (req, res) => void res.json(await approvals.approve(sessionOf(res), req.params.id, req.body)));
  router.post("/:id/decline", async (req, res) => {
    await approvals.decline(sessionOf(res), req.params.id);
    res.status(204).end();
  });
  return router;
}
