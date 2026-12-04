import { Router, Request, Response } from "express";
import pool from "../db";

// The bell: the signed-in person's own notifications (lib/notify.ts creates them), with per-person
// read state. Every query is scoped to the session's email, so nobody can read or mark anyone
// else's rows.
const router = Router();

const me = (req: Request) => String((req as any).user?.email || "").toLowerCase();

router.get("/", async (req: Request, res: Response) => {
  try {
    const result = await pool.query(
      `SELECT id, type AS "notificationType", title AS event, details, project_id AS "projectId", link AS "actionUrl",
              read_at IS NOT NULL AS "isRead", created_at AS "timestamp"
       FROM notifications WHERE recipient_email = $1
       ORDER BY created_at DESC LIMIT 200`,
      [me(req)]
    );
    res.json(result.rows);
  } catch (err) {
    console.error("GET /notifications error:", err);
    res.status(500).json({ error: "Failed to fetch notifications" });
  }
});

router.patch("/read-all", async (req: Request, res: Response) => {
  try {
    await pool.query(`UPDATE notifications SET read_at = NOW() WHERE recipient_email = $1 AND read_at IS NULL`, [me(req)]);
    res.json({ success: true });
  } catch (err) {
    console.error("PATCH /notifications/read-all error:", err);
    res.status(500).json({ error: "Failed to mark all as read" });
  }
});

router.patch("/:id/read", async (req: Request, res: Response) => {
  try {
    await pool.query(`UPDATE notifications SET read_at = COALESCE(read_at, NOW()) WHERE id::text = $1 AND recipient_email = $2`, [req.params.id, me(req)]);
    res.json({ success: true });
  } catch (err) {
    console.error("PATCH /notifications/:id/read error:", err);
    res.status(500).json({ error: "Failed to mark notification as read" });
  }
});

export default router;
