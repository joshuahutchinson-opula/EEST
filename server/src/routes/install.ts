import { Router, Request, Response } from "express";
import { installDeviceLink } from "../lib/links";
import pool from "../db";
import { isTech, requireAdmin, requireProjectAccess, sessionUserName, techMayAccessProject } from "../lib/roles";
import { findOrCreateClientSite, siteMatchingReport, zoneForSite } from "../lib/installSites";
import { noSiteDevices } from "../lib/camsSites";
import { siteNameCase } from "../lib/siteName";
import { signFileUrls, toStoredFileUrl } from "../lib/uploads";
import { mapAsBuilt, parseAsBuilt } from "../lib/asBuilt";
import { INSTALL_STATUSES, SET_INSTALL_STATUS } from "../lib/installStatus";
import { applyAction, defaultLocationId, InventoryError, ITEM_SELECT, mapItem } from "../lib/inventory";
import { logProjectAudit } from "../lib/audit";
import { installAssignees, isAdminTeamName, isTeamName } from "../lib/team";
import { notifyTeamMembers } from "../lib/notify";
import { demoClause } from "../lib/demo";
import { camsKindOf, DEVICE_KIND_COLUMNS, DEVICE_KIND_SQL, queueDeviceRemovals } from "../lib/camsDevices";
import { DoorInputError, doorPartOf, doorsByDevice, doorsByZone, setDeviceDoors } from "../lib/installDoors";

const router = Router();

// Zones not tied to any project (quick-support work) stay open to Tech; a project zone follows
// the usual Projects-pipeline rule.
router.param("zoneId", async (req, res, next, zoneId) => {
  if (!isTech(req)) return next();
  try {
    const zone = await pool.query(`SELECT project_id FROM install_zones WHERE id::text = $1`, [zoneId]);
    if (zone.rows.length > 0 && !zone.rows[0].project_id) return next();
    return requireProjectAccess(() => zone.rows[0]?.project_id)(req, res, next);
  } catch (err) {
    console.error("install zone access check error:", err);
    res.status(500).json({ error: "Failed to check project access" });
  }
});

// GET /api/install/zones
router.get("/zones", async (req: Request, res: Response) => {
  try {
    // Zones of deleted projects are left out for every role; Tech also sees only Projects-pipeline zones.
    // INT-12: each zone is the project's place at a client site, shown by the site's name.
    const zonesResult = await pool.query(
      `SELECT iz.*, cs.name AS site_name, cl.code AS client_code FROM install_zones iz LEFT JOIN client_sites cs ON cs.id = iz.site_id
       LEFT JOIN projects pr ON pr.id = iz.project_id LEFT JOIN clients cl ON cl.id = pr.client_id
       WHERE iz.project_id IS NULL OR iz.project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL${demoClause(req, "is_demo")} AND ($1 = FALSE OR pipeline_type = 'project'))
       ORDER BY iz.sort_order`,
      [isTech(req)]
    );
    // The inventory unit installed as each device, if one was picked.
    const units = await pool.query(`SELECT id, install_device_id FROM inventory_items WHERE install_device_id IS NOT NULL`);
    const unitByDevice = new Map(units.rows.map((u) => [u.install_device_id, u.id]));
    const zones = [];
    // Door parts (Item A): each one's part and door(s), and each zone's doors to pick from.
    const zoneDoors = await doorsByZone(zonesResult.rows.map((z) => z.id));
    for (const z of zonesResult.rows) {
      // "Make Model #2" before "Make Model #10".
      const devicesResult = await pool.query(
        `SELECT idv.*, ${DEVICE_KIND_COLUMNS} FROM install_devices idv ${DEVICE_KIND_SQL} WHERE idv.zone_id = $1
         ORDER BY regexp_replace(idv.name, ' #[0-9]+$', ''), NULLIF(substring(idv.name from '#([0-9]+)$'), '')::int NULLS FIRST, idv.id`,
        [z.id]
      );
      const doorOf = await doorsByDevice(devicesResult.rows.map((d) => d.id));
      zones.push({
        id: z.id,
        name: z.site_name || z.name,
        siteId: z.site_id || undefined,
        projectId: z.project_id || undefined,
        // EEST-047: the project card shows the client's code.
        clientCode: z.client_code || undefined,
        isQuickSupport: z.is_quick_support,
        doors: zoneDoors.get(z.id) || [],
        devices: devicesResult.rows.map((d) => ({
          id: d.id,
          name: d.name,
          type: d.type,
          // EEST-047: the Device Library make and model, shown on the row and searchable.
          model: d.catalog_model || undefined,
          location: d.location || "",
          status: d.status,
          assignee: d.assignee || "",
          notes: d.notes || undefined,
          installedPhotos: signFileUrls(d.installed_photos),
          asBuilt: mapAsBuilt(d),
          camsSentAt: d.cams_sent_at || undefined,
          inventoryUnitId: unitByDevice.get(d.id) || undefined,
          projectAssetId: d.project_asset_id || undefined,
          subcontractorId: d.subcontractor_id || undefined,
          ...(camsKindOf(d) === "doors" ? { door: { part: doorPartOf({ door_part: d.door_part, name: d.name, model: d.catalog_model }), doors: (doorOf.get(d.id) || []).map((x) => x.name) } } : {}),
        })),
      });
    }
    res.json(zones);
  } catch (err) {
    console.error("GET /install/zones error:", err);
    res.status(500).json({ error: "Failed to load the installation sites" });
  }
});

// POST /api/install/zones { projectId, siteId } or { projectId, name } — adds a site to the project
// (INT-12). siteId: one of the project's client's sites. name: that client's site with this name, or
// a new client site (which goes to CAMS when the client is linked). A project with no client (and
// quick-support work) gets a plain group with that name, as before.
router.post("/zones", async (req: Request, res: Response) => {
  try {
    const { projectId, isQuickSupport } = req.body;
    const name = typeof req.body.name === "string" ? siteNameCase(req.body.name.slice(0, 200)) : "";
    const siteId = typeof req.body.siteId === "string" ? req.body.siteId : "";
    if (!name && !siteId) return res.status(400).json({ error: "Pick a site or give the new site a name" });
    if (isTech(req) && projectId && !(await techMayAccessProject(projectId))) {
      return res.status(403).json({ error: "Forbidden for this role" });
    }
    const project = projectId ? (await pool.query(`SELECT id, client_id FROM projects WHERE id::text = $1`, [projectId])).rows[0] : null;
    if (projectId && !project) return res.status(404).json({ error: "Project not found" });
    if (project?.client_id) {
      let site: { id: string; name: string };
      if (siteId) {
        const found = (await pool.query(`SELECT id, name FROM client_sites WHERE id::text = $1 AND client_id = $2`, [siteId, project.client_id])).rows[0];
        if (!found) return res.status(400).json({ error: "Pick one of the client's sites" });
        site = found;
      } else site = await findOrCreateClientSite(pool, project.client_id, name, sessionUserName(req));
      const zone = await zoneForSite(pool, project.id, site.id);
      if (zone.created) await logProjectAudit(req, project.id, "Site added", `${site.name} added to the project's installation`);
      return res.status(zone.created ? 201 : 200).json({ id: zone.id, name: site.name, siteId: site.id, projectId: project.id, isQuickSupport: false, devices: [] });
    }
    if (!name) return res.status(400).json({ error: "Give the site a name" });
    // New groups go last.
    const result = await pool.query(
      `INSERT INTO install_zones (name, project_id, is_quick_support, sort_order)
       VALUES ($1, $2, $3, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM install_zones WHERE project_id IS NOT DISTINCT FROM $2::uuid)) RETURNING *`,
      [name, projectId || null, isQuickSupport || false]
    );
    res.status(201).json({ id: result.rows[0].id, name: result.rows[0].name, projectId: result.rows[0].project_id || undefined, isQuickSupport: result.rows[0].is_quick_support, devices: [] });
  } catch (err) {
    console.error("POST /install/zones error:", err);
    res.status(500).json({ error: "Failed to add the site" });
  }
});

// GET /api/install/projects/:projectId/sites — the project's client's sites (not archived), to add
// to the project (INT-12). Empty for a project with no client.
router.get("/projects/:projectId/sites", async (req: Request, res: Response) => {
  try {
    const { projectId } = req.params;
    if (isTech(req) && !(await techMayAccessProject(projectId))) return res.status(403).json({ error: "Forbidden for this role" });
    const rows = (await pool.query(
      `SELECT s.id, s.name FROM projects p JOIN client_sites s ON s.client_id = p.client_id
       WHERE p.id::text = $1 AND NOT s.archived ORDER BY lower(s.name)`, [projectId])).rows;
    res.json(rows);
  } catch (err) { console.error("GET /install/projects/:projectId/sites error:", err); res.status(500).json({ error: "Failed to load the client's sites" }); }
});

// GET /api/install/site-matching — admins: what the one-time INT-12 matching of install zones to
// client sites did.
// GET /api/install/assignees — EEST-053: who install devices can be assigned to (technicians
// only; admins are never options).
router.get("/assignees", (_req: Request, res: Response) => res.json(installAssignees()));

const ADMIN_NOT_ASSIGNABLE = "Admins can't be assigned devices";

// EEST-053: install devices already assigned to an admin keep that name (it can be changed to a
// technician or Unassigned); their number is logged at start-up.
export async function logAdminAssignedDevices(): Promise<void> {
  const admins = installAssignees().admins;
  if (!admins.length) return;
  const r = await pool.query(`SELECT assignee, COUNT(*)::int AS n FROM install_devices WHERE assignee = ANY($1::text[]) GROUP BY assignee ORDER BY assignee`, [admins]);
  const total = r.rows.reduce((t, x) => t + x.n, 0);
  console.log(`[eest-053] ${total} install device${total === 1 ? " is" : "s are"} assigned to an admin${total ? ` (${r.rows.map((x) => `${x.assignee} ${x.n}`).join(", ")})` : ""}; kept as they are.`);
}

router.get("/site-matching", requireAdmin, async (_req: Request, res: Response) => {
  try { res.json(await siteMatchingReport()); }
  catch (err) { console.error("GET /install/site-matching error:", err); res.status(500).json({ error: "Failed to load the report" }); }
});

// INT-24: devices with no site (in a project's "No site" bucket), for the Installation banner and
// its Fix list: project, device, the site it was at, and the client's sites to pick from.
router.get("/no-site-devices", requireAdmin, async (_req: Request, res: Response) => {
  try { res.json(await noSiteDevices()); }
  catch (err) { console.error("GET /install/no-site-devices error:", err); res.status(500).json({ error: "Failed to load the devices" }); }
});

// POST /api/install/no-site-devices { assignments: [{ deviceId, siteId }] } — admins place devices
// that have no site at one of their client's sites.
router.post("/no-site-devices", requireAdmin, async (req: Request, res: Response) => {
  const list = Array.isArray(req.body?.assignments) ? req.body.assignments.filter((a: any) => typeof a?.deviceId === "string" && typeof a?.siteId === "string").slice(0, 2000) : [];
  if (!list.length) return res.status(400).json({ error: "Pick a site for at least one device" });
  const db = await pool.connect();
  const done: { project: string; line: string }[] = [];
  try {
    await db.query("BEGIN");
    for (const a of list) {
      const d = (await db.query(
        `SELECT d.id, d.name, p.id AS project_id, p.client_id FROM install_devices d JOIN install_zones z ON z.id = d.zone_id JOIN projects p ON p.id = z.project_id
         WHERE d.id::text = $1 AND z.site_id IS NULL AND p.deleted_at IS NULL`, [a.deviceId])).rows[0];
      if (!d) continue;
      const s = (await db.query(`SELECT id, name FROM client_sites WHERE id::text = $1 AND client_id = $2 AND NOT archived`, [a.siteId, d.client_id])).rows[0];
      if (!s) { await db.query("ROLLBACK"); return res.status(400).json({ error: `That site isn't one of ${d.name}'s client's sites` }); }
      const zone = await zoneForSite(db, d.project_id, s.id);
      await db.query(`UPDATE install_devices SET zone_id = $2, former_site = NULL, updated_at = NOW() WHERE id = $1`, [d.id, zone.id]);
      done.push({ project: d.project_id, line: `${d.name} → ${s.name}` });
    }
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    console.error("POST /install/no-site-devices error:", err);
    return res.status(500).json({ error: "Failed to save the sites" });
  } finally {
    db.release();
  }
  for (const pid of new Set(done.map((x) => x.project))) {
    await logProjectAudit(req, pid, "Site assigned", `Devices with no site placed: ${done.filter((x) => x.project === pid).map((x) => x.line).join("; ")}.`);
  }
  res.json({ placed: done.length });
});

// POST /api/install/zones/reorder { projectId, zoneIds } — sets the project's zone order.
router.post("/zones/reorder", async (req: Request, res: Response) => {
  try {
    const { projectId, zoneIds } = req.body;
    if (typeof projectId !== "string" || !Array.isArray(zoneIds)) return res.status(400).json({ error: "projectId and zoneIds are required" });
    if (isTech(req) && !(await techMayAccessProject(projectId))) return res.status(403).json({ error: "Forbidden for this role" });
    await pool.query(
      `UPDATE install_zones z SET sort_order = o.ord - 1 FROM unnest($2::text[]) WITH ORDINALITY AS o(id, ord)
       WHERE z.id::text = o.id AND z.project_id::text = $1`,
      [projectId, zoneIds.map(String)]
    );
    res.json({ success: true });
  } catch (err) {
    console.error("POST /install/zones/reorder error:", err);
    res.status(500).json({ error: "Failed to reorder sites" });
  }
});

// PATCH /api/install/zones/:zoneId { name } — renames a group that isn't a client site (a client
// site is renamed on the client's page, since it's the client's and CAMS's site too).
router.patch("/zones/:zoneId", async (req: Request, res: Response) => {
  try {
    const name = typeof req.body.name === "string" ? siteNameCase(req.body.name) : "";
    if (!name) return res.status(400).json({ error: "Give the site a name" });
    const linked = (await pool.query(`SELECT site_id FROM install_zones WHERE id::text = $1`, [req.params.zoneId])).rows[0]?.site_id;
    if (linked) return res.status(400).json({ error: "This is one of the client's sites: rename it on the client's page (Clients)" });
    const result = await pool.query(`UPDATE install_zones SET name = $2 WHERE id::text = $1 RETURNING id, name`, [req.params.zoneId, name]);
    if (!result.rows.length) return res.status(404).json({ error: "Site not found" });
    res.json(result.rows[0]);
  } catch (err) {
    console.error("PATCH /install/zones/:zoneId error:", err);
    res.status(500).json({ error: "Failed to rename the site" });
  }
});

// DELETE /api/install/zones/:zoneId — takes an empty site off the project (the client keeps the
// site). Assets that pointed at it fall back to No site.
router.delete("/zones/:zoneId", async (req: Request, res: Response) => {
  try {
    const zoneId = req.params.zoneId;
    const used = await pool.query(`SELECT COUNT(*)::int AS n FROM install_devices WHERE zone_id::text = $1`, [zoneId]);
    if (used.rows[0].n > 0) return res.status(409).json({ error: `This site still has ${used.rows[0].n} device${used.rows[0].n === 1 ? "" : "s"} on the project. Move or remove them first.` });
    await pool.query(`UPDATE project_assets SET zone_id = NULL WHERE zone_id::text = $1`, [zoneId]);
    await pool.query(`DELETE FROM install_zones WHERE id::text = $1`, [zoneId]);
    res.json({ success: true });
  } catch (err) {
    console.error("DELETE /install/zones/:zoneId error:", err);
    res.status(500).json({ error: "Failed to remove the site" });
  }
});

// POST /api/install/zones/:zoneId/devices
router.post("/zones/:zoneId/devices", async (req: Request, res: Response) => {
  try {
    const { zoneId } = req.params;
    const { name, type, location, status, assignee, notes, projectAssetId } = req.body;
    if (assignee && isAdminTeamName(assignee)) return res.status(400).json({ error: ADMIN_NOT_ASSIGNABLE });
    // projectAssetId links a device created from a Project Asset back to it (and its catalog device).
    const result = await pool.query(
      `INSERT INTO install_devices (zone_id, name, type, location, status, assignee, notes, project_asset_id, completed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,
               (SELECT id FROM project_assets WHERE id::text = $8 AND project_id = (SELECT project_id FROM install_zones WHERE id = $1)),
               CASE WHEN $5 = 'complete' THEN NOW() END) RETURNING *`,
      [zoneId, name, type || "camera", location || "", status || "pending", assignee || "", notes || null, typeof projectAssetId === "string" ? projectAssetId : null]
    );
    res.status(201).json({ ...result.rows[0], installed_photos: signFileUrls(result.rows[0].installed_photos) });
  } catch (err) {
    console.error("POST /install/zones/:zoneId/devices error:", err);
    res.status(500).json({ error: "Failed to add device" });
  }
});

// PATCH /api/install/zones/:zoneId/devices/:deviceId
router.patch("/zones/:zoneId/devices/:deviceId", async (req: Request, res: Response) => {
  try {
    const { zoneId, deviceId } = req.params;
    const { status, addPhoto, asBuilt, assignee, subcontractorId, door } = req.body;
    // door: a door part's part and door(s), and its door's details (Item A).
    if (door !== undefined) {
      const owned = (await pool.query(`SELECT 1 FROM install_devices WHERE id::text = $1 AND zone_id::text = $2`, [deviceId, zoneId])).rows.length;
      if (!owned) return res.status(404).json({ error: "Device not found" });
      try { await setDeviceDoors(deviceId, door); }
      catch (e) { if (e instanceof DoorInputError) return res.status(400).json({ error: e.message }); throw e; }
      // EEST-045: devices go to CAMS only with Send to CAMS.
    }
    // subcontractorId: one of this project's subcontractor rows (its contractor company's portal
    // users can then mark the device installed and add photos, F25), or null. Admin only.
    if (subcontractorId !== undefined) {
      if (isTech(req)) return res.status(403).json({ error: "Forbidden for this role" });
      if (subcontractorId !== null && typeof subcontractorId !== "string") return res.status(400).json({ error: "subcontractorId must be an id or null" });
      const set = await pool.query(
        `UPDATE install_devices d SET subcontractor_id = s.id FROM install_zones z LEFT JOIN subcontractors s ON s.id::text = $3 AND s.project_id = z.project_id
         WHERE d.id::text = $1 AND d.zone_id::text = $2 AND z.id = d.zone_id AND ($3::text IS NULL OR s.id IS NOT NULL) RETURNING d.id`,
        [deviceId, zoneId, subcontractorId]
      );
      if (set.rows.length === 0) return res.status(400).json({ error: "Pick a subcontractor on this project" });
    }
    // assignee: a team member's name, or "" to unassign.
    if (assignee !== undefined && assignee !== "" && !isTeamName(assignee)) return res.status(400).json({ error: "Assign the device to a team member" });
    if (assignee !== undefined && isAdminTeamName(assignee)) return res.status(400).json({ error: ADMIN_NOT_ASSIGNABLE });
    if (assignee !== undefined) {
      const updated = await pool.query(
        `UPDATE install_devices d SET assignee = $3 FROM install_zones z, install_devices old
         WHERE d.id::text = $1 AND d.zone_id::text = $2 AND z.id = d.zone_id AND old.id = d.id AND COALESCE(old.assignee, '') <> $3
         RETURNING d.name, z.project_id`,
        [deviceId, zoneId, assignee]
      );
      const dev = updated.rows[0];
      if (dev?.project_id) await logProjectAudit(req, dev.project_id, "Device assigned", assignee ? `${dev.name} assigned to ${assignee}` : `${dev.name} unassigned`);
      if (dev && assignee) void notifyTeamMembers([assignee], { type: "device-assigned", title: "Install device assigned to you", details: `${sessionUserName(req)} assigned you ${dev.name}.`, projectId: dev.project_id, link: dev.project_id ? installDeviceLink(dev.project_id, deviceId) : null }, { exceptEmail: (req as any).user?.email });
    }
    if (asBuilt !== undefined) {
      const parsed = parseAsBuilt(asBuilt);
      if (typeof parsed === "string") return res.status(400).json({ error: parsed });
      await pool.query(
        `UPDATE install_devices SET serial_number = $3, mac_address = $4, ip_address = $5, firmware = $6, warranty_expiry = $7 WHERE id = $1 AND zone_id = $2`,
        [deviceId, zoneId, parsed.serialNumber, parsed.macAddress, parsed.ipAddress, parsed.firmware, parsed.warrantyExpiry]
      );
      // EEST-045: a device already in CAMS is updated there when Send to CAMS is pressed again.
    }
    if (status) {
      await pool.query(`UPDATE install_devices SET ${SET_INSTALL_STATUS} WHERE id = $2 AND zone_id = $3`, [status, deviceId, zoneId]);
    }
    if (typeof addPhoto === "string" && addPhoto) {
      await pool.query(
        "UPDATE install_devices SET installed_photos = installed_photos || $1::jsonb WHERE id = $2 AND zone_id = $3",
        [JSON.stringify([toStoredFileUrl(addPhoto)]), deviceId, zoneId]
      );
    }
    res.json({ success: true });
  } catch (err) {
    console.error("PATCH /install/zones/:zoneId/devices/:deviceId error:", err);
    res.status(500).json({ error: "Failed to update device status" });
  }
});

// POST /api/install/devices/bulk { devices: [{ zoneId, deviceId }], status?, assignee? } — the
// Installation tab's bulk bar (EEST-047): sets the status of, or assigns, many devices at once, as
// the single-device PATCH does, with one "assigned to you" notice per person rather than one per device.
router.post("/devices/bulk", async (req: Request, res: Response) => {
  try {
    const list: { zoneId: string; deviceId: string }[] = Array.isArray(req.body.devices)
      ? req.body.devices.filter((d: any) => d && typeof d.zoneId === "string" && typeof d.deviceId === "string").slice(0, 1000)
      : [];
    const { status, assignee } = req.body;
    if (list.length === 0) return res.status(400).json({ error: "Pick at least one device" });
    if (status === undefined && assignee === undefined) return res.status(400).json({ error: "Nothing to change" });
    if (status !== undefined && !(INSTALL_STATUSES as readonly string[]).includes(status)) return res.status(400).json({ error: "Unknown status" });
    if (assignee !== undefined && (typeof assignee !== "string" || (assignee !== "" && !isTeamName(assignee)))) return res.status(400).json({ error: "Assign the devices to a team member" });
    if (assignee !== undefined && isAdminTeamName(assignee)) return res.status(400).json({ error: ADMIN_NOT_ASSIGNABLE });
    const found = await pool.query(
      `SELECT d.id, d.name, d.zone_id, d.assignee, z.project_id FROM install_devices d JOIN install_zones z ON z.id = d.zone_id
       WHERE (d.id::text, d.zone_id::text) IN (SELECT * FROM unnest($1::text[], $2::text[]))`,
      [list.map((d) => d.deviceId), list.map((d) => d.zoneId)]
    );
    if (isTech(req)) {
      for (const projectId of new Set(found.rows.map((r) => r.project_id).filter(Boolean))) {
        if (!(await techMayAccessProject(projectId))) return res.status(403).json({ error: "Forbidden for this role" });
      }
    }
    const ids = found.rows.map((r) => r.id);
    if (status !== undefined && ids.length) {
      await pool.query(`UPDATE install_devices SET ${SET_INSTALL_STATUS} WHERE id = ANY($2::uuid[])`, [status, ids]);
    }
    if (assignee !== undefined) {
      const changed = found.rows.filter((r) => (r.assignee || "") !== assignee);
      if (changed.length) {
        await pool.query(`UPDATE install_devices SET assignee = $1 WHERE id = ANY($2::uuid[])`, [assignee, changed.map((r) => r.id)]);
        const byProject = new Map<string, string[]>();
        for (const r of changed) if (r.project_id) byProject.set(r.project_id, [...(byProject.get(r.project_id) || []), r.name]);
        for (const [projectId, names] of byProject) {
          const what = names.length === 1 ? names[0] : `${names.length} devices`;
          await logProjectAudit(req, projectId, "Device assigned", assignee ? `${what} assigned to ${assignee}` : `${what} unassigned`);
          if (assignee) void notifyTeamMembers([assignee], { type: "device-assigned", title: names.length === 1 ? "Install device assigned to you" : "Install devices assigned to you", details: `${sessionUserName(req)} assigned you ${names.length === 1 ? names[0] : `${names.length} devices`}.`, projectId, link: names.length === 1 ? installDeviceLink(projectId, changed.find((r) => r.project_id === projectId)!.id) : null }, { exceptEmail: (req as any).user?.email });
        }
      }
    }
    res.json({ updated: ids.length });
  } catch (err) {
    console.error("POST /install/devices/bulk error:", err);
    res.status(500).json({ error: "Failed to update the devices" });
  }
});

// GET /api/install/zones/:zoneId/devices/:deviceId/units — tracked units that can be installed as
// this device, in storage or reserved for the project: units (the same Device Library model when the
// device has one, else all) and others (every other available unit, EEST-046).
router.get("/zones/:zoneId/devices/:deviceId/units", async (req: Request, res: Response) => {
  try {
    const { zoneId, deviceId } = req.params;
    const dev = await pool.query(
      `SELECT pa.device_store_ref, z.project_id FROM install_devices d JOIN install_zones z ON z.id = d.zone_id LEFT JOIN project_assets pa ON pa.id = d.project_asset_id WHERE d.id::text = $1 AND d.zone_id::text = $2`,
      [deviceId, zoneId]
    );
    if (!dev.rows.length) return res.status(404).json({ error: "Device not found" });
    const model = dev.rows[0].device_store_ref || null;
    const result = await pool.query(
      `${ITEM_SELECT}
       WHERE ii.kind = 'unit' AND ($1::text IS NULL OR ii.device_id::text = $1)
         AND (ii.status = 'in_storage' OR (ii.status = 'reserved' AND ii.project_id::text = $2))
       ORDER BY ii.status = 'reserved' DESC, ii.name, ii.serial_number`,
      [model, dev.rows[0].project_id ? String(dev.rows[0].project_id) : ""]
    );
    // EEST-046: every other available unit too, so the picker can search all of them.
    const others = model ? (await pool.query(
      `${ITEM_SELECT}
       WHERE ii.kind = 'unit' AND (ii.device_id IS NULL OR ii.device_id::text <> $1)
         AND (ii.status = 'in_storage' OR (ii.status = 'reserved' AND ii.project_id::text = $2))
       ORDER BY ii.status = 'reserved' DESC, ii.name, ii.serial_number`,
      [model, dev.rows[0].project_id ? String(dev.rows[0].project_id) : ""]
    )).rows : [];
    res.json({ matchedModel: !!model, units: result.rows.map((r) => mapItem(r, isTech(req))), others: others.map((r) => mapItem(r, isTech(req))) });
  } catch (err) {
    console.error("GET /install/zones/:zoneId/devices/:deviceId/units error:", err);
    res.status(500).json({ error: "Failed to fetch units" });
  }
});

// POST /api/install/zones/:zoneId/devices/:deviceId/unit { unitId } — installs a tracked unit as
// this device: copies its serial/MAC into the as-built details, marks it Installed at the project
// and logs it.
router.post("/zones/:zoneId/devices/:deviceId/unit", async (req: Request, res: Response) => {
  const client = await pool.connect();
  try {
    const { zoneId, deviceId } = req.params;
    const unitId = typeof req.body?.unitId === "string" ? req.body.unitId : "";
    await client.query("BEGIN");
    const dev = await client.query(
      `SELECT d.id, d.name, z.project_id, pa.device_store_ref FROM install_devices d JOIN install_zones z ON z.id = d.zone_id
       LEFT JOIN project_assets pa ON pa.id = d.project_asset_id WHERE d.id::text = $1 AND d.zone_id::text = $2 FOR UPDATE OF d`,
      [deviceId, zoneId]
    );
    const device = dev.rows[0];
    if (!device) throw new InventoryError("Device not found", 404);
    if (!device.project_id) throw new InventoryError("Only devices on a project can take an inventory unit");
    const unit = (await client.query(`SELECT * FROM inventory_items WHERE id::text = $1 AND kind = 'unit'`, [unitId])).rows[0];
    if (!unit) throw new InventoryError("Unit not found", 404);
    // EEST-046: any available unit can be picked (the picker searches them all), not only the device's model.
    const email = String((req as any).user?.email || "").toLowerCase();
    // EEST-009: a unit in storage, or reserved for this project (not for another one).
    if (unit.status === "reserved" && String(unit.project_id) !== String(device.project_id)) throw new InventoryError("That unit is reserved for another project", 409);
    const already = await client.query(`SELECT id FROM inventory_items WHERE install_device_id = $1 AND id <> $2`, [device.id, unit.id]);
    if (already.rows.length) throw new InventoryError("This device already has a unit installed", 409);

    await applyAction(client, unit.id, { action: "install", projectId: device.project_id, installDeviceId: device.id, destination: device.name }, { name: sessionUserName(req), email: email || null });
    await client.query(
      `UPDATE install_devices SET serial_number = COALESCE($2, serial_number), mac_address = COALESCE($3, mac_address), warranty_expiry = COALESCE(warranty_expiry, $4) WHERE id = $1`,
      [device.id, unit.serial_number || null, unit.mac_address || null, unit.warranty_expiry || null]
    );
    await client.query("COMMIT");
    const updated = (await pool.query(`SELECT * FROM install_devices WHERE id = $1`, [device.id])).rows[0];
    res.json({ asBuilt: mapAsBuilt(updated), inventoryUnitId: unit.id });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    if (err instanceof InventoryError) return res.status(err.status).json({ error: err.message });
    console.error("POST /install/zones/:zoneId/devices/:deviceId/unit error:", err);
    res.status(500).json({ error: "Failed to install unit" });
  } finally {
    client.release();
  }
});

// DELETE /api/install/zones/:zoneId/devices/:deviceId?returnUnit=1 — removes a device from the
// project. Its inventory unit (if any) is logged as removed from site (back to Reserved for the
// project), and with returnUnit it is also returned to Storage.
router.delete("/zones/:zoneId/devices/:deviceId", async (req: Request, res: Response) => {
  const client = await pool.connect();
  try {
    const { zoneId, deviceId } = req.params;
    await client.query("BEGIN");
    const dev = await client.query(`SELECT id FROM install_devices WHERE id::text = $1 AND zone_id::text = $2 FOR UPDATE`, [deviceId, zoneId]);
    if (!dev.rows.length) throw new InventoryError("Device not found", 404);
    const by = { name: sessionUserName(req), email: (req as any).user?.email || null };
    const returnUnit = req.query.returnUnit === "1";
    const unit = (await client.query(`SELECT id FROM inventory_items WHERE install_device_id = $1 AND status = 'installed'`, [dev.rows[0].id])).rows[0];
    if (unit) {
      await applyAction(client, unit.id, { action: "remove_from_site", installDeviceId: dev.rows[0].id }, by);
      if (returnUnit) await applyAction(client, unit.id, { action: "check_in", purpose: "Returned from site", location: { type: "storage" } }, by);
    }
    await queueDeviceRemovals(client, "idv.id = $1", [dev.rows[0].id], by.name);
    await client.query(`DELETE FROM commissioning_checklists WHERE device_id = $1`, [String(dev.rows[0].id)]);
    await client.query(`DELETE FROM install_devices WHERE id = $1`, [dev.rows[0].id]);
    await client.query("COMMIT");
    res.json({ success: true, unitId: unit?.id, returned: !!unit && returnUnit });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    if (err instanceof InventoryError) return res.status(err.status).json({ error: err.message });
    console.error("DELETE /install/zones/:zoneId/devices/:deviceId error:", err);
    res.status(500).json({ error: "Failed to remove device" });
  } finally {
    client.release();
  }
});

export default router;