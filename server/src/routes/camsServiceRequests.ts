import { Router, Request, Response } from "express";
import { checkIntegrationKey } from "../lib/integrationKey";
import { ingestCamsRequest, parseCamsRequest, saveCamsMessage } from "../lib/camsRequests";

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

// POST /api/integrations/cams/service-requests/messages: one message from a CAMS request's chat
// (FEAT-005). Body: message_id, request_id (the CAMS service request id), side ("etech" or
// "client"), author, body, created_at. Shown on the request's support task as a comment.
router.post("/messages", async (req: Request, res: Response) => {
  if (!checkIntegrationKey(req, res)) return;
  const b = req.body || {};
  const messageId = Number(b.message_id), requestId = Number(b.request_id);
  const body = typeof b.body === "string" ? b.body.trim().slice(0, 4000) : "";
  if (!Number.isInteger(messageId) || messageId <= 0 || !Number.isInteger(requestId) || requestId <= 0 || !body || !["etech", "client"].includes(b.side)) {
    return res.status(400).json({ error: "A message needs message_id, request_id, side and body" });
  }
  try {
    await saveCamsMessage({
      messageId, requestId, side: b.side, body,
      author: typeof b.author === "string" ? b.author.trim().slice(0, 200) : null,
      sentAt: typeof b.created_at === "string" && !Number.isNaN(Date.parse(b.created_at)) ? b.created_at : null,
    });
    res.json({ ok: true });
  } catch (err) {
    console.error("POST /integrations/cams/service-requests/messages error:", err);
    res.status(500).json({ error: "Failed to record the message" });
  }
});

export default router;
