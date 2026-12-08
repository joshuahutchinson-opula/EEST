import { Router, Request, Response } from "express";
import { portalUrl } from "../lib/portal";

// The old token share links (status page and change-order approval) were retired for the client
// portal (F25). Their URLs answer 410 with where to sign in instead.
const router = Router();
const moved = (_req: Request, res: Response) => res.status(410).json({ error: "Access has moved to the E-Tech portal", portalUrl: `${portalUrl()}/portal/login` });
router.get("/status/:token", moved);
router.post("/status/:token/approve", moved);

export default router;
