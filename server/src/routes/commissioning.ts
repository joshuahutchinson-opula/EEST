import { contentDisposition } from "../lib/contentDisposition";
import { Router, Request, Response } from "express";
import pool from "../db";
import { buildCommissioningReportDocx } from "../lib/docxDocuments";
import { projectClientLogo } from "../lib/clientLogos";
import { isExternal, requireProjectAccess } from "../lib/roles";
import { signFileUrls, toStoredFileUrl, toStoredFileUrls } from "../lib/uploads";
import { mapAsBuilt, parseAsBuilt } from "../lib/asBuilt";
import { camsDetailSets, camsKindOf, DEVICE_KIND_COLUMNS, DEVICE_KIND_SQL, mapCamsDetails, queueDeviceToCams, queueReadyDevices, queueSentDevices } from "../lib/camsDevices";
import { DoorInputError, devicesOnDoors, doorPartOf, doorsByDevice, doorsByZone, setDeviceDoors } from "../lib/installDoors";
import { sessionUserName } from "../lib/roles";

const withSignedPhotos = (row: any) => ({ ...row, photos: signFileUrls(row.photos) });

// Commissioning is separate from installation: a checklist row starts "pending" whatever the
// device's install status, and pass/fail never changes the install status or completed_at.
const router = Router();
router.param("projectId", requireProjectAccess());

router.get("/:projectId", async (req: Request, res: Response) => {
  try {
    const { projectId } = req.params;
    const result = await pool.query(
      `SELECT cc.id, cc.project_id AS "projectId", cc.device_id AS "deviceId",
              cc.device_name AS "deviceName", cc.location, cc.status, cc.notes, cc.photos,
              cc.created_at AS "createdAt", cc.updated_at AS "updatedAt",
              idv.id AS install_device_id, idv.serial_number, idv.mac_address, idv.ip_address, idv.firmware, idv.warranty_expiry,
              idv.type AS idv_type, idv.name AS idv_name, idv.zone_id AS idv_zone_id, idv.door_part, idv.cams_sent_at, idv.door_reader, idv.door_lock_type,
              idv.door_controller_type, idv.camera_username, idv.camera_password, ${DEVICE_KIND_COLUMNS}
       FROM commissioning_checklists cc
       LEFT JOIN install_devices idv ON idv.id::text = cc.device_id
       ${DEVICE_KIND_SQL}
       WHERE cc.project_id = $1
       ORDER BY cc.created_at`,
      [projectId]
    );
    // As-built details live on the install device; items added by hand have none. Door parts and
    // cameras also carry what CAMS needs (INT-2): the part, its door(s) and its details, or the
    // camera login. A door part lists its zone's doors to pick from.
    const deviceIds = result.rows.map((r) => r.install_device_id).filter(Boolean);
    const [doorsOf, zoneDoors] = await Promise.all([doorsByDevice(deviceIds), doorsByZone([...new Set(result.rows.map((r) => r.idv_zone_id).filter(Boolean))])]);
    res.json(result.rows.map(({ install_device_id, serial_number, mac_address, ip_address, firmware, warranty_expiry, idv_type, idv_name, idv_zone_id, door_part, cams_sent_at, asset_category, catalog_category, catalog_model,
      door_reader, door_lock_type, door_controller_type, camera_username, camera_password, ...row }) => {
      const kind = install_device_id ? camsKindOf({ type: idv_type, name: idv_name, asset_category, catalog_category, catalog_model }) : null;
      return withSignedPhotos({
        ...row,
        asBuilt: install_device_id ? mapAsBuilt({ serial_number, mac_address, ip_address, firmware, warranty_expiry }) : undefined,
        camsKind: kind === "doors" ? "door" : kind === "cameras" ? "camera" : kind ? "other" : undefined,
        // Camera login: E-Tech staff (admins, techs) only. Portal accounts never reach this route
        // (authMiddleware), and it is left out for them here too.
        camsDetails: kind === "doors" || kind === "cameras" ? mapCamsDetails({ door_reader, door_lock_type, door_controller_type, ...(isExternal(req) ? {} : { camera_username, camera_password }) }) : undefined,
        door: kind === "doors" ? { part: doorPartOf({ door_part, name: idv_name, model: catalog_model }), doors: (doorsOf.get(install_device_id) || []).map((x) => x.name) } : undefined,
        zoneDoors: kind === "doors" ? zoneDoors.get(idv_zone_id) || [] : undefined,
        camsSentAt: cams_sent_at || undefined,
      });
    }));
  } catch (err) {
    console.error("GET /commissioning/:projectId error:", err);
    res.status(500).json({ error: "Failed to fetch commissioning data" });
  }
});

router.post("/:projectId/sync", async (req: Request, res: Response) => {
  try {
    const { projectId } = req.params;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const installResult = await client.query(
        `SELECT id, name, location FROM install_devices WHERE zone_id IN (SELECT id FROM install_zones WHERE project_id = $1)`,
        [projectId]
      );

      for (const row of installResult.rows) {
        await client.query(
          `INSERT INTO commissioning_checklists (project_id, device_id, device_name, location, status)
           VALUES ($1, $2, $3, $4, 'pending')
           ON CONFLICT (project_id, device_id) DO NOTHING`,
          [projectId, row.id, row.name, row.location || null]
        );
      }

      await client.query("COMMIT");
      res.json({ success: true });
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error("POST /commissioning/:projectId/sync error:", err);
    res.status(500).json({ error: "Failed to sync commissioning data" });
  }
});

router.post("/:projectId", async (req: Request, res: Response) => {
  try {
    const { projectId } = req.params;
    const { deviceId, deviceName, location } = req.body;
    const result = await pool.query(
      `INSERT INTO commissioning_checklists (project_id, device_id, device_name, location)
       VALUES ($1, $2, $3, $4)
       RETURNING id, project_id AS "projectId", device_id AS "deviceId", device_name AS "deviceName", location, status, notes, photos`,
      [projectId, deviceId || null, deviceName, location || null]
    );
    res.status(201).json(withSignedPhotos(result.rows[0]));
  } catch (err: any) {
    if (err?.code === "23505") return res.status(409).json({ error: "That device is already on this project's checklist" });
    console.error("POST /commissioning/:projectId error:", err);
    res.status(500).json({ error: "Failed to add commissioning item" });
  }
});

router.patch("/:projectId/:deviceId", async (req: Request, res: Response) => {
  try {
    const { projectId, deviceId } = req.params;
    const { status, notes, photos, addPhoto, asBuilt, camsDetails, door } = req.body;
    // A door part's part and door(s), and its door's details (Item A).
    let doorDevices: string[] = [];
    if (door !== undefined) {
      const owned = (await pool.query(`SELECT 1 FROM install_devices WHERE id::text = $2 AND zone_id IN (SELECT id FROM install_zones WHERE project_id = $1)`, [projectId, deviceId])).rows.length;
      if (!owned) return res.status(400).json({ error: "Doors can only be set for devices from the install tracker" });
      try { doorDevices = await devicesOnDoors(await setDeviceDoors(deviceId, door)); }
      catch (e) { if (e instanceof DoorInputError) return res.status(400).json({ error: e.message }); throw e; }
    }
    // Door details and the camera login, with CAMS's own values (INT-2).
    if (camsDetails !== undefined) {
      const built = camsDetailSets(camsDetails, 3);
      if (typeof built === "string") return res.status(400).json({ error: built });
      if (built.sets.length) {
        const updated = await pool.query(
          `UPDATE install_devices SET ${built.sets.join(", ")} WHERE id::text = $2 AND zone_id IN (SELECT id FROM install_zones WHERE project_id = $1)`,
          [projectId, deviceId, ...built.values]
        );
        if (updated.rowCount === 0) return res.status(400).json({ error: "These details can only be recorded for devices from the install tracker" });
      }
    }
    const before = status !== undefined ? (await pool.query(`SELECT status FROM commissioning_checklists WHERE project_id = $1 AND device_id = $2`, [projectId, deviceId])).rows[0] : null;
    if (asBuilt !== undefined) {
      const parsed = parseAsBuilt(asBuilt);
      if (typeof parsed === "string") return res.status(400).json({ error: parsed });
      const updated = await pool.query(
        `UPDATE install_devices SET serial_number = $3, mac_address = $4, ip_address = $5, firmware = $6, warranty_expiry = $7
         WHERE id::text = $2 AND zone_id IN (SELECT id FROM install_zones WHERE project_id = $1)`,
        [projectId, deviceId, parsed.serialNumber, parsed.macAddress, parsed.ipAddress, parsed.firmware, parsed.warrantyExpiry]
      );
      if (updated.rowCount === 0) return res.status(400).json({ error: "As-built details can only be recorded for devices from the install tracker" });
    }
    // addPhoto appends one photo atomically (used by offline replays, which can't know the current list).
    const appended = typeof addPhoto === "string" && addPhoto ? JSON.stringify([toStoredFileUrl(addPhoto)]) : null;
    const result = await pool.query(
      `UPDATE commissioning_checklists
       SET status = COALESCE($3, status), notes = COALESCE($4, notes),
           photos = CASE WHEN $6::jsonb IS NOT NULL THEN COALESCE(photos, '[]'::jsonb) || $6::jsonb ELSE COALESCE($5, photos) END, updated_at = NOW()
       WHERE project_id = $1 AND device_id = $2
       RETURNING id, project_id AS "projectId", device_id AS "deviceId", device_name AS "deviceName", location, status, notes, photos`,
      [projectId, deviceId, status, notes, photos !== undefined ? JSON.stringify(toStoredFileUrls(photos) ?? []) : undefined, appended]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: "Device not found" });
    // Passing commissioning sends the device to CAMS; a later change to its details updates it there.
    if (status === "pass" && before?.status !== "pass") queueDeviceToCams(deviceId, sessionUserName(req));
    else if (asBuilt !== undefined || camsDetails !== undefined) await queueSentDevices([deviceId], sessionUserName(req));
    // A door change: this device once it's ready, and every device already sent on its door(s).
    if (door !== undefined) {
      if (!(status === "pass" && before?.status !== "pass")) await queueReadyDevices([deviceId], sessionUserName(req));
      await queueSentDevices(doorDevices.filter((id) => id !== deviceId), sessionUserName(req));
    }
    res.json(withSignedPhotos(result.rows[0]));
  } catch (err) {
    console.error("PATCH /commissioning/:projectId/:deviceId error:", err);
    res.status(500).json({ error: "Failed to update commissioning status" });
  }
});

router.post("/:projectId/bulk", async (req: Request, res: Response) => {
  try {
    const { projectId } = req.params;
    const { deviceIds, status } = req.body;
    if (!Array.isArray(deviceIds) || !status) return res.status(400).json({ error: "deviceIds array and status required" });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (const deviceId of deviceIds) {
        await client.query(
          `UPDATE commissioning_checklists SET status = $1, updated_at = NOW() WHERE project_id = $2 AND device_id = $3`,
          [status, projectId, deviceId]
        );
      }
      await client.query("COMMIT");
      if (status === "pass") for (const id of deviceIds) queueDeviceToCams(String(id), sessionUserName(req));
      res.json({ success: true });
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error("POST /commissioning/:projectId/bulk error:", err);
    res.status(500).json({ error: "Failed to bulk update" });
  }
});

router.post("/:projectId/report", async (req: Request, res: Response) => {
  try {
    const { projectId } = req.params;
    // installed_photos ("as-installed", Phase 7.2) lives on install_devices, a different table
    // from the generic commissioning-item photos field — joined here by device_id, which is
    // populated from install_devices.id at /sync time (see the sync route above). Items added
    // by hand have no install_devices row and so no as-installed photos.
    const result = await pool.query(
      `SELECT cc.device_name AS "deviceName", cc.location, cc.status, cc.notes,
              idv.installed_photos AS "installedPhotos"
       FROM commissioning_checklists cc
       LEFT JOIN install_devices idv ON idv.id::text = cc.device_id
       WHERE cc.project_id = $1
       ORDER BY cc.created_at`,
      [projectId]
    );
    const passed = result.rows.filter(r => r.status === "pass").length;
    const failed = result.rows.filter(r => r.status === "fail").length;
    const pending = result.rows.filter(r => r.status !== "pass" && r.status !== "fail").length;
    const projectResult = await pool.query(`SELECT name, client FROM projects WHERE id = $1`, [projectId]);
    const reportData = {
      project: projectResult.rows[0] || null,
      clientLogo: await projectClientLogo(projectId),
      summary: { total: result.rows.length, passed, failed, pending },
      devices: result.rows,
      generatedAt: new Date().toISOString(),
    };
    const buffer = await buildCommissioningReportDocx(reportData);
    const filename = `${(reportData.project?.name || "project").replace(/\s+/g, "-")}-commissioning-report.docx`;
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    res.setHeader("Content-Disposition", contentDisposition(filename));
    res.send(buffer);
  } catch (err) {
    console.error("POST /commissioning/:projectId/report error:", err);
    res.status(500).json({ error: "Failed to generate report" });
  }
});

export default router;