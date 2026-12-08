import { Router, Request, Response } from "express";
import { checkIntegrationKey } from "../lib/integrationKey";
import { ingestCamsRequest, parseCamsRequest } from "../lib/camsRequests";

// POST /api/integrations/cams/service-requests: CAMS sends a service request here whenever one
// is created or changes (X-Integration-Key only; no acting user). Body: the CAMS service_requests
// row (id, sr_id, client_id, client, site, category, subject, body, priority, status, created_by,
// assigned_to) and optionally url, the CAMS link.
const router = Router();

router.post("/", async (req: Request, res: Response) => {
  if (!checkIntegrationKey(req, res)) return;
  const request = parseCamsRequest(req.body);
  if (!request) return res.status(400).json({ error: "A service request needs its CAMS id" });
  try {
    const result = await ingestCamsRequest(request);
    res.json("unmatched" in result ? { unmatched: true } : { taskId: result.taskId, created: result.created });
  } catch (err) {
    console.error("POST /integrations/cams/service-requests error:", err);
    res.status(500).json({ error: "Failed to record the service request" });
  }
});

export default router;
