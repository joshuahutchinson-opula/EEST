import { Pool } from "pg";
import dotenv from "dotenv";
import { teamDirectory } from "./lib/team";
import { TEAM_MEMBERS } from "./lib/teamMembers";
import { backfillAssetDevices } from "./lib/installSync";
import { moveLegacyInventoryLocations } from "./lib/inventoryLocation";

dotenv.config();

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : false,
});

export async function initDB() {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS projects (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        client TEXT NOT NULL,
        value NUMERIC,
        stage TEXT DEFAULT 'lead',
        risk TEXT DEFAULT 'low',
        assignee_name TEXT,
        assignee_initials TEXT,
        assignee_color TEXT,
        due_date DATE,
        cameras INTEGER DEFAULT 0,
        devices INTEGER DEFAULT 0,
        location TEXT,
        contact_name TEXT,
        contact_title TEXT,
        contact_email TEXT,
        contact_phone TEXT,
        summary TEXT,
        notes TEXT,
        collaborators JSONB DEFAULT '[]',
        lead_source TEXT,
        stage_history JSONB DEFAULT '[]',
        pipeline_type TEXT DEFAULT 'sales',
        project_stage TEXT DEFAULT 'planning',
        support_type TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        deleted_at TIMESTAMPTZ
      );

      CREATE TABLE IF NOT EXISTS quotes (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id UUID REFERENCES projects(id),
        client_name TEXT,
        ref_number TEXT,
        date DATE DEFAULT CURRENT_DATE,
        status TEXT DEFAULT 'draft',
        quote_type TEXT DEFAULT 'Multiple',
        exchange_rate NUMERIC DEFAULT 163,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS quote_categories (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        quote_id UUID REFERENCES quotes(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        type TEXT DEFAULT 'Multiple',
        system TEXT DEFAULT 'VSS',
        section_number INTEGER DEFAULT 0,
        import_rate_percent NUMERIC DEFAULT 0,
        sort_order INTEGER DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS quote_line_items (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        category_id UUID REFERENCES quote_categories(id) ON DELETE CASCADE,
        item_number TEXT,
        description TEXT,
        unit_cost NUMERIC DEFAULT 0,
        quantity INTEGER DEFAULT 0,
        markup_percent NUMERIC DEFAULT 0,
        is_contingency BOOLEAN DEFAULT FALSE
      );

      CREATE TABLE IF NOT EXISTS devices (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        model TEXT NOT NULL,
        manufacturer TEXT,
        category TEXT DEFAULT 'camera',
        system TEXT DEFAULT 'VSS',
        resolution TEXT,
        lens TEXT,
        sensor TEXT,
        night_vision TEXT,
        weather_rating TEXT,
        power_input TEXT,
        storage TEXT,
        channels TEXT,
        readers TEXT,
        authentication TEXT,
        price NUMERIC,
        sku TEXT UNIQUE,
        image_url TEXT,
        frame_rate TEXT,
        compression TEXT,
        fov TEXT,
        operating_temp TEXT,
        tags TEXT[] DEFAULT '{}',
        discontinued BOOLEAN DEFAULT FALSE
      );

      CREATE TABLE IF NOT EXISTS install_zones (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id UUID REFERENCES projects(id),
        name TEXT NOT NULL,
        is_quick_support BOOLEAN DEFAULT FALSE,
        sort_order INTEGER DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS install_devices (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        zone_id UUID REFERENCES install_zones(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        type TEXT DEFAULT 'camera',
        location TEXT,
        status TEXT DEFAULT 'pending',
        assignee TEXT,
        notes TEXT,
        installed_photos JSONB DEFAULT '[]'
      );

      CREATE TABLE IF NOT EXISTS canvas_layouts (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id UUID REFERENCES projects(id) UNIQUE,
        layout_data JSONB DEFAULT '{}',
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS change_orders (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id UUID REFERENCES projects(id),
        title TEXT NOT NULL,
        description TEXT,
        cost_impact NUMERIC DEFAULT 0,
        status TEXT DEFAULT 'draft',
        created_by TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id UUID REFERENCES projects(id),
        event TEXT NOT NULL,
        details TEXT,
        user_name TEXT,
        notification_type TEXT,
        action_url TEXT,
        is_read BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS synthesis_overrides (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        section_number VARCHAR(20) NOT NULL,
        override_value DECIMAL(12,2),
        is_overridden BOOLEAN DEFAULT false,
        overridden_by VARCHAR(100),
        overridden_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(project_id, section_number)
      );

      CREATE TABLE IF NOT EXISTS workbook_audit (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        field_path VARCHAR(255) NOT NULL,
        old_value TEXT,
        new_value TEXT,
        changed_by VARCHAR(100),
        changed_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS device_price_history (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        device_id UUID REFERENCES devices(id) ON DELETE CASCADE,
        price DECIMAL(12,2) NOT NULL,
        recorded_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS subcontractors (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id UUID REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        trade TEXT,
        email TEXT,
        share_token TEXT UNIQUE,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS subcontractor_documents (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        subcontractor_id UUID REFERENCES subcontractors(id) ON DELETE CASCADE,
        filename TEXT NOT NULL,
        file_url TEXT NOT NULL,
        uploaded_by TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS tasks (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id UUID REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        description TEXT,
        assignee TEXT,
        subcontractor_id UUID REFERENCES subcontractors(id) ON DELETE SET NULL,
        status TEXT DEFAULT 'todo',
        priority TEXT DEFAULT 'medium',
        due_date TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS commissioning_checklists (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id UUID REFERENCES projects(id),
        device_id TEXT,
        device_name TEXT,
        location TEXT,
        status TEXT DEFAULT 'pending',
        notes TEXT,
        photos JSONB DEFAULT '[]',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS project_assets (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id UUID REFERENCES projects(id),
        category TEXT NOT NULL,
        system TEXT NOT NULL,
        device_store_ref TEXT,
        cable_spec JSONB,
        unit_cost NUMERIC,
        quantity INTEGER DEFAULT 1,
        location TEXT,
        zone_id UUID,
        purpose TEXT,
        coverage_photos JSONB DEFAULT '[]',
        notes TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS inventory_items (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        device_id UUID REFERENCES devices(id),
        name TEXT NOT NULL,
        quantity_on_hand INTEGER DEFAULT 0,
        location TEXT,
        notes TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS inventory_transactions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        item_id UUID REFERENCES inventory_items(id) ON DELETE CASCADE,
        user_name TEXT,
        action TEXT NOT NULL,
        quantity INTEGER,
        purpose TEXT,
        notes TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS documents (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id UUID REFERENCES projects(id) ON DELETE CASCADE,
        filename TEXT NOT NULL,
        file_url TEXT NOT NULL,
        file_type TEXT,
        file_size INTEGER,
        uploaded_by TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      -- Outlook event created for a task on its assignee's calendar (see lib/calendarSync.ts).
      CREATE TABLE IF NOT EXISTS task_calendar_events (
        task_id UUID PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
        user_email TEXT NOT NULL,
        event_id TEXT NOT NULL,
        synced_at TIMESTAMPTZ DEFAULT NOW()
      );

      -- Client sign-offs from the public share link: typed name + drawn signature (PNG data URL).
      CREATE TABLE IF NOT EXISTS approvals (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        target_type TEXT NOT NULL CHECK (target_type IN ('quote', 'change_order')),
        target_id UUID NOT NULL,
        signer_name TEXT NOT NULL,
        signature TEXT NOT NULL,
        ip_address TEXT,
        user_agent TEXT,
        approved_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE (target_type, target_id)
      );

      CREATE TABLE IF NOT EXISTS user_tutorial_progress (
        email TEXT NOT NULL,
        tutorial_key TEXT NOT NULL,
        seen_at TIMESTAMPTZ DEFAULT NOW(),
        PRIMARY KEY (email, tutorial_key)
      );
    `);

    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS lead_source TEXT`);
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS stage_history JSONB DEFAULT '[]'`);
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS pipeline_type TEXT DEFAULT 'sales'`);
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS project_stage TEXT DEFAULT 'planning'`);
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS support_type TEXT`);
    await client.query(`ALTER TABLE quotes ADD COLUMN IF NOT EXISTS project_id UUID`);
    await client.query(`ALTER TABLE quotes ADD COLUMN IF NOT EXISTS exchange_rate NUMERIC DEFAULT 163`);
    await client.query(`ALTER TABLE quote_categories ADD COLUMN IF NOT EXISTS system TEXT DEFAULT 'VSS'`);
    await client.query(`ALTER TABLE quote_categories ADD COLUMN IF NOT EXISTS section_number INTEGER DEFAULT 0`);
    await client.query(`ALTER TABLE quote_categories ADD COLUMN IF NOT EXISTS import_rate_percent NUMERIC DEFAULT 0`);
    await client.query(`ALTER TABLE devices ADD COLUMN IF NOT EXISTS tags TEXT[] DEFAULT '{}'`);
    await client.query(`ALTER TABLE devices ADD COLUMN IF NOT EXISTS system TEXT DEFAULT 'VSS'`);
    await client.query(`ALTER TABLE install_zones ADD COLUMN IF NOT EXISTS is_quick_support BOOLEAN DEFAULT FALSE`);
    await client.query(`ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS is_read BOOLEAN DEFAULT FALSE`);
    await client.query(`ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS notification_type TEXT`);
    await client.query(`ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS action_url TEXT`);
    await client.query(`ALTER TABLE subcontractors ADD COLUMN IF NOT EXISTS share_token TEXT UNIQUE`);
    await client.query(`ALTER TABLE project_assets ADD COLUMN IF NOT EXISTS unit_cost NUMERIC`);
    await client.query(`ALTER TABLE project_assets ADD COLUMN IF NOT EXISTS access_control_type TEXT`);
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS contacts JSONB DEFAULT '[]'`);
    await client.query(`ALTER TABLE install_devices ADD COLUMN IF NOT EXISTS installed_photos JSONB DEFAULT '[]'`);
    // As-built details for installed devices.
    await client.query(`ALTER TABLE install_devices ADD COLUMN IF NOT EXISTS serial_number TEXT`);
    await client.query(`ALTER TABLE install_devices ADD COLUMN IF NOT EXISTS mac_address TEXT`);
    await client.query(`ALTER TABLE install_devices ADD COLUMN IF NOT EXISTS ip_address TEXT`);
    await client.query(`ALTER TABLE install_devices ADD COLUMN IF NOT EXISTS firmware TEXT`);
    await client.query(`ALTER TABLE install_devices ADD COLUMN IF NOT EXISTS warranty_expiry DATE`);
    // Send to CAMS: the Project Asset an install device was created from (for its category and
    // catalog device), when it was completed, and when it was last sent to CAMS.
    await client.query(`ALTER TABLE install_devices ADD COLUMN IF NOT EXISTS project_asset_id UUID REFERENCES project_assets(id) ON DELETE SET NULL`);
    await client.query(`ALTER TABLE install_devices ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ`);
    await client.query(`ALTER TABLE install_devices ADD COLUMN IF NOT EXISTS cams_sent_at TIMESTAMPTZ`);
    // The CAMS client last chosen for each project, and the CAMS zone chosen for each EEST zone name
    // per CAMS client, so the next send (or the next project for that client) comes pre-filled.
    await client.query(`CREATE TABLE IF NOT EXISTS cams_project_clients (project_id UUID PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE, cams_client_id INTEGER NOT NULL, updated_at TIMESTAMPTZ DEFAULT NOW())`);
    await client.query(`CREATE TABLE IF NOT EXISTS cams_zone_choices (cams_client_id INTEGER NOT NULL, eest_zone_name TEXT NOT NULL, cams_zone TEXT NOT NULL, updated_at TIMESTAMPTZ DEFAULT NOW(), PRIMARY KEY (cams_client_id, eest_zone_name))`);
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS public_share_token TEXT UNIQUE`);
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS public_share_enabled BOOLEAN DEFAULT FALSE`);
    // One-time backfill from the old single-contact columns into the new array column — only
    // touches rows that still have the default empty array so it's safe to run on every boot.
    await client.query(`
      UPDATE projects SET contacts = jsonb_build_array(jsonb_build_object(
        'name', contact_name, 'title', COALESCE(contact_title, ''), 'email', COALESCE(contact_email, ''), 'phone', COALESCE(contact_phone, '')
      ))
      WHERE contacts = '[]'::jsonb AND contact_name IS NOT NULL AND contact_name != ''
    `);
    await client.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS subcontractor_id UUID REFERENCES subcontractors(id) ON DELETE SET NULL`);
    // Set once the daily check has emailed the assignee that this task is overdue.
    await client.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS overdue_notified_at TIMESTAMPTZ`);
    await client.query(`ALTER TABLE quote_line_items ADD COLUMN IF NOT EXISTS project_asset_id UUID REFERENCES project_assets(id) ON DELETE SET NULL`);
    // Set when someone edits an asset-synced line's cost by hand; the asset sync then leaves the cost alone.
    await client.query(`ALTER TABLE quote_line_items ADD COLUMN IF NOT EXISTS cost_overridden BOOLEAN DEFAULT FALSE`);
    // Quote revisions: a project can have several versions; only drafts can be edited.
    await client.query(`ALTER TABLE quotes ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 1`);
    await client.query(`ALTER TABLE quotes ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ`);
    // Number pre-existing quotes per project by creation order (only rows still at the default).
    await client.query(`
      UPDATE quotes q SET revision = r.rn
      FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY project_id ORDER BY created_at, id) AS rn FROM quotes) r
      WHERE q.id = r.id AND q.revision = 1 AND r.rn > 1
        AND NOT EXISTS (SELECT 1 FROM quotes q2 WHERE q2.project_id = q.project_id AND q2.revision > 1)
    `);
    // The one version per project the client share link shows. When the column first appears, each
    // project's newest version is shared so existing links keep showing what they showed.
    const hadSharedColumn = (await client.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'quotes' AND column_name = 'shared_with_client'`)).rows.length > 0;
    await client.query(`ALTER TABLE quotes ADD COLUMN IF NOT EXISTS shared_with_client BOOLEAN NOT NULL DEFAULT FALSE`);
    if (!hadSharedColumn) {
      await client.query(`
        UPDATE quotes q SET shared_with_client = TRUE
        FROM (SELECT DISTINCT ON (project_id) id FROM quotes WHERE project_id IS NOT NULL ORDER BY project_id, revision DESC, created_at DESC) newest
        WHERE q.id = newest.id
      `);
    }
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS quotes_one_shared_per_project ON quotes (project_id) WHERE shared_with_client`);
    // Synthesis overrides belong to a quote version, so a sent version's totals can't change.
    await client.query(`ALTER TABLE synthesis_overrides ADD COLUMN IF NOT EXISTS quote_id UUID REFERENCES quotes(id) ON DELETE CASCADE`);
    await client.query(`
      UPDATE synthesis_overrides o SET quote_id = (SELECT id FROM quotes q WHERE q.project_id = o.project_id ORDER BY q.revision DESC, q.created_at DESC LIMIT 1)
      WHERE o.quote_id IS NULL
    `);
    await client.query(`ALTER TABLE synthesis_overrides DROP CONSTRAINT IF EXISTS synthesis_overrides_project_id_section_number_key`);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS synthesis_overrides_quote_section_uniq ON synthesis_overrides (quote_id, section_number)`);
    // Lines generated by the Professional Services labour calculator: { role, hours, rate }.
    await client.query(`ALTER TABLE quote_line_items ADD COLUMN IF NOT EXISTS labour JSONB`);
    // What a Workbook history entry changed, so it can be reverted (older entries are free text only).
    await client.query(`ALTER TABLE workbook_audit ADD COLUMN IF NOT EXISTS entity_type TEXT`);
    await client.query(`ALTER TABLE workbook_audit ADD COLUMN IF NOT EXISTS entity_id TEXT`);
    await client.query(`ALTER TABLE workbook_audit ADD COLUMN IF NOT EXISTS field TEXT`);
    await client.query(`ALTER TABLE workbook_audit ADD COLUMN IF NOT EXISTS quote_id UUID`);
    // Clients as records. projects.client stays as the display name; client_id links the record.
    await client.query(`
      CREATE TABLE IF NOT EXISTS clients (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        contacts JSONB DEFAULT '[]',
        sites JSONB DEFAULT '[]',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS clients_name_uniq ON clients (lower(trim(name)))`);
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS client_id UUID REFERENCES clients(id) ON DELETE SET NULL`);
    // Projects are linked to the client record of the same name. A name with no record is a lead
    // (only CAMS-linked businesses are clients), so no record is made for it.
    await client.query(`
      UPDATE projects p SET client_id = c.id FROM clients c
      WHERE p.client_id IS NULL AND lower(trim(p.client)) = lower(trim(c.name))
    `);
    // Bumped on every write; per-line-item saves send the version they saw and get 409 if it moved.
    await client.query(`ALTER TABLE quote_line_items ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1`);
    await client.query(`ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS field_path TEXT`);
    await client.query(`ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS old_value TEXT`);
    await client.query(`ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS new_value TEXT`);
    await client.query(`ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS user_email TEXT`);
    await client.query(`ALTER TABLE subcontractors DROP COLUMN IF EXISTS rating`);

    try {
      await client.query(`ALTER TABLE devices ADD CONSTRAINT devices_sku_unique UNIQUE (sku)`);
    } catch {}

    // The commissioning sync upserts on (project_id, device_id). Collapse any duplicates first,
    // keeping the row that has progressed furthest (non-pending, then most recently updated).
    await client.query(`
      DELETE FROM commissioning_checklists a USING commissioning_checklists b
      WHERE a.project_id = b.project_id AND a.device_id = b.device_id
        AND ROW(COALESCE(a.status, 'pending') <> 'pending', a.updated_at, a.id)
          < ROW(COALESCE(b.status, 'pending') <> 'pending', b.updated_at, b.id)
    `);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS commissioning_project_device_uniq ON commissioning_checklists (project_id, device_id)`);

    // The Axis Q1700-LE LPV Kit catalog entry points at a dead manufacturer image (404s) —
    // clear it so DeviceImage falls back to the placeholder icon instead of a broken image.
    // No current/working replacement URL was available to substitute in its place.
    await client.query(`UPDATE devices SET image_url = NULL WHERE image_url ILIKE '%q1700le_lpv_kit%'`);

    // Team-wide settings shared by every user (e.g. the Workbook's minimum margin).
    await client.query(`
      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value JSONB NOT NULL,
        updated_by TEXT,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    // Inventory (F19): tracked units (one row per serial-numbered unit) and bulk stock (counted by
    // quantity) share inventory_items, so existing items and their transactions keep their ids.
    await client.query(`
      CREATE TABLE IF NOT EXISTS inventory_locations (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        archived BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS inventory_locations_name_uniq ON inventory_locations (lower(trim(name)))`);
    // The default location (where new stock and returned units go) is flagged rather than found by
    // name, so admins can rename it. First seeded as "Storage"; now "Storage Unit".
    await client.query(`ALTER TABLE inventory_locations ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT FALSE`);
    await client.query(`
      UPDATE inventory_locations SET is_default = TRUE
      WHERE id = (SELECT id FROM inventory_locations WHERE lower(trim(name)) IN ('storage unit', 'storage') ORDER BY lower(trim(name)) = 'storage unit' DESC LIMIT 1)
        AND NOT EXISTS (SELECT 1 FROM inventory_locations WHERE is_default)
    `);
    await client.query(`
      UPDATE inventory_locations SET name = 'Storage Unit'
      WHERE is_default AND lower(trim(name)) = 'storage' AND NOT EXISTS (SELECT 1 FROM inventory_locations WHERE lower(trim(name)) = 'storage unit')
    `);
    await client.query(`INSERT INTO inventory_locations (name, is_default) SELECT 'Storage Unit', TRUE WHERE NOT EXISTS (SELECT 1 FROM inventory_locations WHERE is_default) ON CONFLICT DO NOTHING`);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS inventory_locations_one_default ON inventory_locations (is_default) WHERE is_default`);
    // Item categories: a managed list (admins add, rename, archive), seeded once.
    await client.query(`
      CREATE TABLE IF NOT EXISTS inventory_categories (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        archived BOOLEAN NOT NULL DEFAULT FALSE,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS inventory_categories_name_uniq ON inventory_categories (lower(trim(name)))`);
    await client.query(`
      INSERT INTO inventory_categories (name, sort_order)
      SELECT v.name, v.ord FROM (VALUES ('Cameras', 1), ('Access Control', 2), ('Network', 3), ('Servers & Recorders', 4), ('Intercom', 5),
        ('Cable & Wire', 6), ('Mounts & Brackets', 7), ('Power (PSU/UPS)', 8), ('Tools', 9), ('Other', 10)) AS v(name, ord)
      WHERE NOT EXISTS (SELECT 1 FROM inventory_categories)
    `);
    for (const col of [
      "kind TEXT", "status TEXT", "category TEXT", "part_number TEXT", "size_spec TEXT", "compatible_with TEXT",
      "supplier TEXT", "photos JSONB DEFAULT '[]'", "low_stock_level INTEGER", "serial_number TEXT", "mac_address TEXT",
      "purchase_date DATE", "warranty_expiry DATE", "purchase_cost NUMERIC",
      "location_id UUID REFERENCES inventory_locations(id) ON DELETE SET NULL", "storage_spot TEXT",
      "holder_name TEXT", "holder_email TEXT", "project_id UUID REFERENCES projects(id) ON DELETE SET NULL",
      "install_device_id UUID REFERENCES install_devices(id) ON DELETE SET NULL",
      "category_id UUID REFERENCES inventory_categories(id) ON DELETE SET NULL",
    ]) {
      await client.query(`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS ${col}`);
    }
    // Free-text categories from before the managed list keep their name as a category.
    await client.query(`
      INSERT INTO inventory_categories (name, sort_order)
      SELECT DISTINCT ON (lower(trim(category))) trim(category), 100 FROM inventory_items WHERE category_id IS NULL AND trim(COALESCE(category, '')) <> ''
      ORDER BY lower(trim(category)), created_at, id
      ON CONFLICT DO NOTHING
    `);
    await client.query(`
      UPDATE inventory_items i SET category_id = c.id FROM inventory_categories c
      WHERE i.category_id IS NULL AND trim(COALESCE(i.category, '')) <> '' AND lower(trim(c.name)) = lower(trim(i.category))
    `);
    // Pre-F19 items become bulk stock unless they have a serial; their free-text location becomes a
    // location record (Storage when blank). Only touches rows not yet migrated.
    await client.query(`
      UPDATE inventory_items SET kind = CASE WHEN trim(COALESCE(serial_number, '')) <> '' THEN 'unit' ELSE 'bulk' END
      WHERE kind IS NULL
    `);
    await client.query(`UPDATE inventory_items SET status = 'in_storage', quantity_on_hand = 1 WHERE kind = 'unit' AND status IS NULL`);
    await client.query(`
      INSERT INTO inventory_locations (name)
      SELECT DISTINCT ON (lower(trim(location))) trim(location) FROM inventory_items WHERE location_id IS NULL AND trim(COALESCE(location, '')) <> ''
      ORDER BY lower(trim(location)), created_at, id
      ON CONFLICT DO NOTHING
    `);
    await client.query(`
      UPDATE inventory_items i SET location_id = l.id FROM inventory_locations l
      WHERE i.location_id IS NULL AND trim(COALESCE(i.location, '')) <> '' AND lower(trim(l.name)) = lower(trim(i.location))
    `);
    await client.query(`UPDATE inventory_items SET location_id = (SELECT id FROM inventory_locations WHERE is_default) WHERE location_id IS NULL AND trim(COALESCE(location, '')) = ''`);
    await client.query(`UPDATE inventory_items SET photos = '[]'::jsonb WHERE photos IS NULL`);
    await client.query(`ALTER TABLE inventory_items ALTER COLUMN kind SET DEFAULT 'bulk'`);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS inventory_items_serial_uniq ON inventory_items (lower(trim(serial_number))) WHERE kind = 'unit' AND trim(COALESCE(serial_number, '')) <> ''`);
    // Transactions are written by the server from an action (pre-F19 rows keep their old free-text
    // action, e.g. "Sold"). quantity is the signed change to stock for bulk items.
    for (const col of [
      "user_email TEXT", "project_id UUID REFERENCES projects(id) ON DELETE SET NULL",
      "location_id UUID REFERENCES inventory_locations(id) ON DELETE SET NULL", "destination TEXT",
      "install_device_id UUID", "status_after TEXT", "quantity_after INTEGER",
    ]) {
      await client.query(`ALTER TABLE inventory_transactions ADD COLUMN IF NOT EXISTS ${col}`);
    }
    await client.query(`CREATE INDEX IF NOT EXISTS inventory_transactions_item_idx ON inventory_transactions (item_id, created_at)`);
    // F21: batch check-out/check-in share a batch id; check-outs and check-ins record who holds (or
    // returned) the stock, which can differ from who logged it. Older rows: the user is the holder.
    for (const col of ["batch_id UUID", "holder_name TEXT", "holder_email TEXT"]) {
      await client.query(`ALTER TABLE inventory_transactions ADD COLUMN IF NOT EXISTS ${col}`);
    }
    await client.query(`CREATE INDEX IF NOT EXISTS inventory_transactions_batch_idx ON inventory_transactions (batch_id) WHERE batch_id IS NOT NULL`);

    // EEST-009: inventory is materials for projects, so nothing is checked out to a person any more.
    // Once: checked-out units on a project become Reserved for it, the rest go back to storage, and
    // counted stock checked out with no project goes back on the shelf. Each gets a history line.
    // (Counted stock checked out for a project already counts as assigned to it.) Holder columns stay.
    const converted = await client.query(`SELECT 1 FROM app_settings WHERE key = 'eest009_checked_out_converted'`);
    if (!converted.rows.length) {
      await client.query(`
        WITH conv AS (
          UPDATE inventory_items SET status = 'reserved', holder_name = NULL, holder_email = NULL, updated_at = NOW()
          WHERE kind = 'unit' AND status = 'checked_out' AND project_id IS NOT NULL RETURNING id, project_id
        )
        INSERT INTO inventory_transactions (item_id, user_name, action, quantity, project_id, status_after, quantity_after, notes, created_at)
        SELECT id, 'Operations Center', 'reserve', 1, project_id, 'reserved', 1, 'Converted from checked out to reserved for the project', clock_timestamp() FROM conv`);
      await client.query(`
        WITH conv AS (
          UPDATE inventory_items SET status = 'in_storage', holder_name = NULL, holder_email = NULL, project_id = NULL,
            location_id = COALESCE(location_id, (SELECT id FROM inventory_locations WHERE is_default LIMIT 1)), updated_at = NOW()
          WHERE kind = 'unit' AND status = 'checked_out' RETURNING id, location_id
        )
        INSERT INTO inventory_transactions (item_id, user_name, action, quantity, location_id, status_after, quantity_after, notes, created_at)
        SELECT id, 'Operations Center', 'check_in', 1, location_id, 'in_storage', 1, 'Converted from checked out to in storage', clock_timestamp() FROM conv`);
      const loose = await client.query(`
        SELECT ii.id, ii.quantity_on_hand, ii.location_id,
               -(COALESCE(SUM(it.quantity) FILTER (WHERE it.action = 'check_out'), 0) + COALESCE(SUM(it.quantity) FILTER (WHERE it.action = 'check_in'), 0))::int AS outstanding
        FROM inventory_items ii JOIN inventory_transactions it ON it.item_id = ii.id AND it.project_id IS NULL AND it.action IN ('check_out', 'check_in')
        WHERE ii.kind = 'bulk' GROUP BY ii.id`);
      for (const r of loose.rows) {
        if (r.outstanding <= 0) continue;
        const after = (Number(r.quantity_on_hand) || 0) + r.outstanding;
        await client.query(`UPDATE inventory_items SET quantity_on_hand = $2, updated_at = NOW() WHERE id = $1`, [r.id, after]);
        await client.query(
          `INSERT INTO inventory_transactions (item_id, user_name, action, quantity, location_id, quantity_after, notes, created_at)
           VALUES ($1, 'Operations Center', 'check_in', $2, $3, $4, 'Converted from checked out to in storage', clock_timestamp())`,
          [r.id, r.outstanding, r.location_id, after]
        );
      }
      await client.query(`
        INSERT INTO inventory_transactions (item_id, user_name, action, quantity, project_id, quantity_after, notes, created_at)
        SELECT DISTINCT ON (it.item_id, it.project_id) it.item_id, 'Operations Center', 'reserve', 0, it.project_id, ii.quantity_on_hand, 'Converted from checked out to reserved for the project', clock_timestamp()
        FROM inventory_transactions it JOIN inventory_items ii ON ii.id = it.item_id
        WHERE ii.kind = 'bulk' AND it.action = 'check_out' AND it.project_id IS NOT NULL`);
      await client.query(`INSERT INTO app_settings (key, value, updated_by) VALUES ('eest009_checked_out_converted', 'true', 'System') ON CONFLICT (key) DO NOTHING`);
    }

    // Rows imported from Microsoft Planner (scripts/seedPlanner.ts) keep their Planner id so a re-run
    // skips them.
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS planner_task_id TEXT`);
    await client.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS planner_task_id TEXT`);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS projects_planner_task_id_uniq ON projects (planner_task_id) WHERE planner_task_id IS NOT NULL`);
    // False for tasks that must never get an Outlook event (Planner imports); EEST's own calendar
    // shows them from the database instead.
    await client.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS outlook_sync BOOLEAN NOT NULL DEFAULT TRUE`);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS tasks_planner_task_id_uniq ON tasks (planner_task_id) WHERE planner_task_id IS NOT NULL`);

    // Some databases already have an older, unrelated `notifications` table. Keep it (never drop
    // it) under another name so the bell's table can be created.
    await moveLegacyNotificationsTable(client);
    // In-app notifications (the bell): one row per recipient. See lib/notify.ts.
    await client.query(`
      CREATE TABLE IF NOT EXISTS notifications (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        recipient_email TEXT NOT NULL,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        details TEXT,
        project_id UUID REFERENCES projects(id) ON DELETE CASCADE,
        link TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        read_at TIMESTAMPTZ
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS notifications_recipient_idx ON notifications (recipient_email, created_at DESC)`);

    // Dashboard activity (R15). Install devices record when they last changed (a trigger keeps it
    // current on every update; rows from before this start at their completion time, if any).
    await client.query(`ALTER TABLE install_devices ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ`);
    await client.query(`ALTER TABLE install_devices ALTER COLUMN updated_at SET DEFAULT NOW()`);
    await client.query(`UPDATE install_devices SET updated_at = completed_at WHERE updated_at IS NULL AND completed_at IS NOT NULL`);
    await client.query(`
      CREATE OR REPLACE FUNCTION touch_updated_at() RETURNS trigger AS $$
      BEGIN
        IF NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at THEN NEW.updated_at := NOW(); END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql
    `);
    await client.query(`DROP TRIGGER IF EXISTS install_devices_touch ON install_devices`);
    await client.query(`CREATE TRIGGER install_devices_touch BEFORE UPDATE ON install_devices FOR EACH ROW EXECUTE FUNCTION touch_updated_at()`);
    // When a task was completed. Tasks completed before this start at their last update (for
    // Planner imports, the Planner completion time).
    const hadCompletedAt = (await client.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'tasks' AND column_name = 'completed_at'`)).rows.length > 0;
    await client.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ`);
    if (!hadCompletedAt) await client.query(`UPDATE tasks SET completed_at = updated_at WHERE status = 'complete'`);

    // Photos (as-installed, coverage, commissioning) are stored as documents too, but kept out of the
    // Files tab by kind = 'photo'. Documents a photo list already points at are marked as photos.
    await client.query(`ALTER TABLE documents ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'file'`);
    await client.query(`
      UPDATE documents d SET kind = 'photo'
      WHERE d.kind <> 'photo' AND (
        EXISTS (SELECT 1 FROM install_devices x WHERE COALESCE(x.installed_photos, '[]'::jsonb) ? d.file_url)
        OR EXISTS (SELECT 1 FROM project_assets x WHERE COALESCE(x.coverage_photos, '[]'::jsonb) ? d.file_url)
        OR EXISTS (SELECT 1 FROM commissioning_checklists x WHERE COALESCE(x.photos, '[]'::jsonb) ? d.file_url))
    `);

    // Clients (F22): a short code (e.g. KWL) and archiving.
    await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS code TEXT`);
    await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT FALSE`);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS clients_code_uniq ON clients (lower(trim(code))) WHERE trim(COALESCE(code, '')) <> ''`);
    // INT-9: a client created in CAMS arrives with its CAMS name (a code) as its name too, until an
    // admin adds the full name.
    await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS full_name_needed BOOLEAN NOT NULL DEFAULT FALSE`);
    // Sites as records. The first time the table appears, each client's old clients.sites strings
    // become site records, in one transaction (clients.sites is left as it was, but no longer read).
    const hadSitesTable = (await client.query(`SELECT to_regclass('public.client_sites') AS oid`)).rows[0].oid !== null;
    await client.query("BEGIN");
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS client_sites (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          address TEXT,
          notes TEXT,
          contacts JSONB NOT NULL DEFAULT '[]',
          archived BOOLEAN NOT NULL DEFAULT FALSE,
          created_at TIMESTAMPTZ DEFAULT NOW(),
          updated_at TIMESTAMPTZ DEFAULT NOW()
        )
      `);
      await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS client_sites_name_uniq ON client_sites (client_id, lower(trim(name)))`);
      if (!hadSitesTable) {
        await client.query(`
          INSERT INTO client_sites (client_id, name)
          SELECT c.id, trim(s.value) FROM clients c, jsonb_array_elements_text(CASE WHEN jsonb_typeof(c.sites) = 'array' THEN c.sites ELSE '[]'::jsonb END) s
          WHERE trim(s.value) <> ''
          ON CONFLICT DO NOTHING
        `);
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    }
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS site_id UUID REFERENCES client_sites(id) ON DELETE SET NULL`);
    // Projects without a site are linked to their client's site whose name matches the location.
    await client.query(`
      UPDATE projects p SET site_id = s.id FROM client_sites s
      WHERE p.site_id IS NULL AND s.client_id = p.client_id AND lower(trim(s.name)) = lower(trim(p.location))
    `);

    // Demo data (F24, scripts/seedDemo.ts): demo rows are flagged here; every other demo row hangs off
    // one of these (project, item, zone...), so `npm run seed:demo -- --remove` can find them all.
    for (const table of ["clients", "client_sites", "projects", "inventory_items", "inventory_locations", "subcontractors"]) {
      await client.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE`);
    }

    // Sales forecast (F30): the Lead Data sheet's own fields on each sales deal. Admin only.
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS system_type TEXT`);
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS chance_of_sale NUMERIC`);
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS forecast_close_month INT`);
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS forecast_close_year INT`);
    // EEST-023: a sales deal at Win is at 100% chance of sale. Its earlier chance is kept here and
    // put back if the deal moves out of Win. Deals already at Win get 100% (once; safe to rerun).
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS chance_before_win NUMERIC`);
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS chance_saved_at_win BOOLEAN NOT NULL DEFAULT FALSE`);
    // A client's Client SLA item ("<code> – SLA", made from its maintenance SLA), as opposed to a real
    // project dragged into the Client SLA column. The ones made so far carry this summary.
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS is_sla_item BOOLEAN NOT NULL DEFAULT FALSE`);
    await client.query(`UPDATE projects SET is_sla_item = TRUE WHERE NOT is_sla_item AND summary = 'Maintenance visits under the client''s SLA.'`);
    await client.query(
      `UPDATE projects SET chance_before_win = chance_of_sale, chance_saved_at_win = TRUE, chance_of_sale = 1
       WHERE stage = 'win' AND COALESCE(pipeline_type, 'sales') = 'sales' AND chance_of_sale IS DISTINCT FROM 1 AND NOT chance_saved_at_win`
    );
    for (const [name, check] of [
      ["projects_chance_of_sale_range", "chance_of_sale IS NULL OR (chance_of_sale >= 0 AND chance_of_sale <= 1)"],
      ["projects_forecast_close_month_range", "forecast_close_month IS NULL OR (forecast_close_month BETWEEN 1 AND 12)"],
    ]) {
      const exists = (await client.query(`SELECT 1 FROM pg_constraint WHERE conname = $1`, [name])).rows.length > 0;
      if (!exists) await client.query(`ALTER TABLE projects ADD CONSTRAINT ${name} CHECK (${check})`);
    }

    // No value is not $0 (F32): a deal's value is NULL until someone enters one. The first time this
    // runs (the column still has its old DEFAULT 0), existing sales deals at 0 become NULL; after
    // that the default is gone, so a 0 typed in later is kept.
    const valueDefault = (await client.query(`SELECT column_default FROM information_schema.columns WHERE table_name = 'projects' AND column_name = 'value'`)).rows[0]?.column_default;
    if (valueDefault != null) {
      await client.query("BEGIN");
      try {
        await client.query(`ALTER TABLE projects ALTER COLUMN value DROP DEFAULT`);
        await client.query(`UPDATE projects SET value = NULL WHERE COALESCE(pipeline_type, 'sales') = 'sales' AND value = 0`);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }

    // Procurement tracking (F27). Stages, in order: ordered, shipped, arrived_jamaica, received, on_site.
    // Costs (unit_cost, shipping_cost, other_costs) are admin only. received_at on an item means its
    // stock has gone into inventory, so receiving twice never adds it twice.
    await client.query(`
      CREATE TABLE IF NOT EXISTS purchase_orders (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        supplier TEXT,
        po_number TEXT,
        carrier TEXT,
        carrier_url TEXT,
        tracking_number TEXT,
        ordered_date DATE,
        expected_arrival DATE,
        stage TEXT NOT NULL DEFAULT 'ordered' CHECK (stage IN ('ordered', 'shipped', 'arrived_jamaica', 'received', 'on_site')),
        notes TEXT,
        shipping_cost NUMERIC,
        other_costs NUMERIC,
        received_at TIMESTAMPTZ,
        late_notified_at TIMESTAMPTZ,
        legacy_id UUID UNIQUE,
        created_by TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS purchase_orders_project_idx ON purchase_orders(project_id);
      CREATE TABLE IF NOT EXISTS purchase_order_items (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        order_id UUID NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
        description TEXT NOT NULL,
        quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
        unit_cost NUMERIC,
        device_id UUID REFERENCES devices(id) ON DELETE SET NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        received_at TIMESTAMPTZ,
        legacy_id UUID UNIQUE
      );
      CREATE INDEX IF NOT EXISTS purchase_order_items_order_idx ON purchase_order_items(order_id);
      CREATE TABLE IF NOT EXISTS purchase_order_events (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        order_id UUID NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
        stage TEXT NOT NULL,
        occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        location TEXT,
        note TEXT,
        logged_by TEXT,
        logged_by_email TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
      );
      CREATE INDEX IF NOT EXISTS purchase_order_events_order_idx ON purchase_order_events(order_id);
    `);
    // The inventory log links stock received from an order to the order and its line.
    await client.query(`ALTER TABLE inventory_transactions ADD COLUMN IF NOT EXISTS purchase_order_id UUID REFERENCES purchase_orders(id) ON DELETE SET NULL`);
    await client.query(`ALTER TABLE inventory_transactions ADD COLUMN IF NOT EXISTS purchase_order_item_id UUID REFERENCES purchase_order_items(id) ON DELETE SET NULL`);
    await moveLegacyProcurementTables(client);
    // EEST-003: assets added from Inventory are linked to the stock they reserved; manual assets have a description.
    await client.query(`ALTER TABLE project_assets ADD COLUMN IF NOT EXISTS description TEXT`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS project_asset_inventory (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        asset_id UUID NOT NULL REFERENCES project_assets(id) ON DELETE CASCADE,
        item_id UUID NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
        quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
      );
      CREATE INDEX IF NOT EXISTS project_asset_inventory_asset_idx ON project_asset_inventory(asset_id);
      CREATE INDEX IF NOT EXISTS project_asset_inventory_item_idx ON project_asset_inventory(item_id);
    `);
    // EEST-001: stock orders have no project; order documents (PO, invoice, shipping papers).
    await client.query(`ALTER TABLE purchase_orders ALTER COLUMN project_id DROP NOT NULL`);
    await client.query(`ALTER TABLE documents ADD COLUMN IF NOT EXISTS purchase_order_id UUID REFERENCES purchase_orders(id) ON DELETE CASCADE`);
    // EEST-017: what an order file is (QuickBooks PO, invoice, packing list…), and order lines' part numbers read from files.
    await client.query(`ALTER TABLE documents ADD COLUMN IF NOT EXISTS doc_type TEXT`);
    await client.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS part_number TEXT`);
    // EEST-040: an order line placed from a project's Equipment list remembers the asset it's for.
    await client.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS project_asset_id UUID REFERENCES project_assets(id) ON DELETE SET NULL`);

    // Client and contractor portal (F25). External accounts sign in with an emailed code; each
    // belongs to one client or one contractor company, and only an address at one of that company's
    // email domains can be invited or sign in.
    await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS email_domains TEXT[] NOT NULL DEFAULT '{}'`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS contractor_companies (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        email_domains TEXT[] NOT NULL DEFAULT '{}',
        archived BOOLEAN NOT NULL DEFAULT FALSE,
        is_demo BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS external_users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        email TEXT NOT NULL,
        name TEXT,
        role TEXT NOT NULL CHECK (role IN ('client', 'contractor')),
        client_id UUID REFERENCES clients(id) ON DELETE CASCADE,
        contractor_company_id UUID REFERENCES contractor_companies(id) ON DELETE CASCADE,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        show_demo BOOLEAN NOT NULL DEFAULT FALSE,
        invited_by TEXT,
        invited_at TIMESTAMPTZ,
        last_login TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CHECK ((role = 'client' AND client_id IS NOT NULL AND contractor_company_id IS NULL)
            OR (role = 'contractor' AND contractor_company_id IS NOT NULL AND client_id IS NULL))
      );
      CREATE UNIQUE INDEX IF NOT EXISTS external_users_email_idx ON external_users (lower(email));
      -- Every code request, including for unknown addresses (rate limits count those too). code_hash
      -- is NULL when no code was sent.
      CREATE TABLE IF NOT EXISTS portal_login_codes (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        email TEXT NOT NULL,
        ip TEXT,
        external_user_id UUID REFERENCES external_users(id) ON DELETE CASCADE,
        code_hash TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        expires_at TIMESTAMPTZ NOT NULL,
        used_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS portal_login_codes_email_idx ON portal_login_codes (lower(email), created_at);
      CREATE INDEX IF NOT EXISTS portal_login_codes_ip_idx ON portal_login_codes (ip, created_at);
    `);
    // Clients use CAMS as their portal (EEST-010): client portal accounts are kept but switched off.
    await client.query(`UPDATE external_users SET active = FALSE WHERE role = 'client' AND active`);
    // A project's subcontractor row is how a contractor company is assigned to it; install devices
    // can be assigned to that row; documents can be shared with the client, and remember the
    // contractor company that uploaded them.
    await client.query(`ALTER TABLE subcontractors ADD COLUMN IF NOT EXISTS contractor_company_id UUID REFERENCES contractor_companies(id) ON DELETE SET NULL`);
    await client.query(`ALTER TABLE install_devices ADD COLUMN IF NOT EXISTS subcontractor_id UUID REFERENCES subcontractors(id) ON DELETE SET NULL`);
    // INT-24: the site a device was at before it was left on "No site" (its site wasn't in CAMS).
    await client.query(`ALTER TABLE install_devices ADD COLUMN IF NOT EXISTS former_site TEXT`);
    // EEST-028: when the company is on site for the project (optional), shown in its portal.
    await client.query(`ALTER TABLE subcontractors ADD COLUMN IF NOT EXISTS on_site_start DATE`);
    await client.query(`ALTER TABLE subcontractors ADD COLUMN IF NOT EXISTS on_site_finish DATE`);
    await client.query(`ALTER TABLE documents ADD COLUMN IF NOT EXISTS shared_with_client BOOLEAN NOT NULL DEFAULT FALSE`);
    await client.query(`ALTER TABLE documents ADD COLUMN IF NOT EXISTS contractor_company_id UUID REFERENCES contractor_companies(id) ON DELETE SET NULL`);
    await client.query(`ALTER TABLE change_orders ADD COLUMN IF NOT EXISTS client_decision_note TEXT`);
    // Paperwork E-Tech asks a contractor company for on a project (Item C): shown under "Needs you"
    // in the portal until the contractor uploads against it (document_id) or E-Tech cancels it.
    await client.query(`
      CREATE TABLE IF NOT EXISTS contractor_paperwork_requests (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        subcontractor_id UUID NOT NULL REFERENCES subcontractors(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        note TEXT,
        requested_by TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        fulfilled_at TIMESTAMPTZ,
        document_id UUID REFERENCES documents(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS contractor_paperwork_requests_sub_idx ON contractor_paperwork_requests (subcontractor_id);
    `);
    // Contractor onboarding (Item D): the company's trade, main contact, other contacts (records,
    // not portal access), insurance certificate expiry (admins are reminded 30 days before, once per
    // expiry date) and notes. Portal access is for named people only: each person is invited by an
    // E-Tech admin or the company's main contact. People who had access through the old domain rule
    // are flagged once (NULL -> TRUE on the first boot only) for an admin to review.
    for (const col of ["trade TEXT", "contact_name TEXT", "contact_email TEXT", "contact_phone TEXT", "other_contacts JSONB NOT NULL DEFAULT '[]'", "insurance_expiry DATE", "insurance_reminded_for DATE", "notes TEXT"]) {
      await client.query(`ALTER TABLE contractor_companies ADD COLUMN IF NOT EXISTS ${col}`);
    }
    await client.query(`ALTER TABLE external_users ADD COLUMN IF NOT EXISTS is_main_contact BOOLEAN NOT NULL DEFAULT FALSE`);
    await client.query(`ALTER TABLE external_users ADD COLUMN IF NOT EXISTS needs_access_review BOOLEAN`);
    await client.query(`UPDATE external_users SET needs_access_review = (role = 'contractor') WHERE needs_access_review IS NULL`);
    await client.query(`ALTER TABLE external_users ALTER COLUMN needs_access_review SET DEFAULT FALSE`);
    await client.query(`ALTER TABLE external_users ALTER COLUMN needs_access_review SET NOT NULL`);
    // Contractor onboarding (EEST-025): a mobile number the person adds on their first visit (shown to
    // E-Tech admins only), when they finished that first-visit screen, and who approved an address
    // outside the company's email domains (that one address only; cleared when the person is turned
    // off). People who had already signed in before this arrived don't get the first-visit screen.
    const hadWelcome = (await client.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'external_users' AND column_name = 'welcomed_at'`)).rows.length > 0;
    for (const col of ["phone TEXT", "welcomed_at TIMESTAMPTZ", "outside_approved_by TEXT", "outside_approved_at TIMESTAMPTZ"]) {
      await client.query(`ALTER TABLE external_users ADD COLUMN IF NOT EXISTS ${col}`);
    }
    if (!hadWelcome) await client.query(`UPDATE external_users SET welcomed_at = last_login WHERE welcomed_at IS NULL AND last_login IS NOT NULL`);
    // "You've been added to <project>": sent once per project and contractor company.
    await client.query(`
      CREATE TABLE IF NOT EXISTS contractor_project_notices (
        project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        contractor_company_id UUID NOT NULL REFERENCES contractor_companies(id) ON DELETE CASCADE,
        sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (project_id, contractor_company_id)
      )
    `);
    // Waiting on the client (EEST-007): when a change order was sent to the client, the 3- and 7-day
    // reminders sent for it (each once), and a per-project switch to stop client reminders. Change
    // orders already waiting when this arrived count as reminded, so the first run doesn't email
    // clients about old items all at once.
    await client.query(`ALTER TABLE change_orders ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ`);
    await client.query(`ALTER TABLE change_orders ADD COLUMN IF NOT EXISTS reminder_3_sent_at TIMESTAMPTZ`);
    await client.query(`ALTER TABLE change_orders ADD COLUMN IF NOT EXISTS reminder_7_sent_at TIMESTAMPTZ`);
    // EEST-020: the cost shows in CAMS only when an admin switches it on for that change order; what the
    // client saw when deciding is kept (client_cost_shown false = not shown). Documents on a change order,
    // each shared with the client or not, and hidden from techs when they carry prices. Orders made from one.
    await client.query(`ALTER TABLE change_orders ADD COLUMN IF NOT EXISTS show_cost_to_client BOOLEAN NOT NULL DEFAULT FALSE`);
    await client.query(`ALTER TABLE change_orders ADD COLUMN IF NOT EXISTS client_cost_shown BOOLEAN`);
    await client.query(`ALTER TABLE change_orders ADD COLUMN IF NOT EXISTS client_cost_seen NUMERIC`);
    await client.query(`ALTER TABLE approvals ADD COLUMN IF NOT EXISTS cost_shown_to_client BOOLEAN`);
    await client.query(`ALTER TABLE approvals ADD COLUMN IF NOT EXISTS cost_shown NUMERIC`);
    await client.query(`ALTER TABLE documents ADD COLUMN IF NOT EXISTS change_order_id UUID REFERENCES change_orders(id) ON DELETE CASCADE`);
    await client.query(`ALTER TABLE documents ADD COLUMN IF NOT EXISTS has_prices BOOLEAN NOT NULL DEFAULT FALSE`);
    await client.query(`ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS change_order_id UUID REFERENCES change_orders(id) ON DELETE SET NULL`);
    await client.query(`UPDATE change_orders SET submitted_at = updated_at, reminder_3_sent_at = NOW(), reminder_7_sent_at = NOW() WHERE status = 'submitted' AND submitted_at IS NULL`);
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS client_reminders_off BOOLEAN NOT NULL DEFAULT FALSE`);

    // One client list with CAMS (INT-0, INT-1). Each site stores the CAMS zone it is; cams_outbox
    // queues EEST's calls to CAMS (new or renamed clients and sites), retried until CAMS takes them.
    await client.query(`ALTER TABLE client_sites ADD COLUMN IF NOT EXISTS cams_zone_id INTEGER`);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS client_sites_cams_zone_id_key ON client_sites (cams_zone_id) WHERE cams_zone_id IS NOT NULL`);
    // INT-12: an install zone is the project's place at one client site (lib/installSites.ts).
    await client.query(`ALTER TABLE install_zones ADD COLUMN IF NOT EXISTS site_id UUID REFERENCES client_sites(id) ON DELETE SET NULL`);
    await client.query(`CREATE INDEX IF NOT EXISTS install_zones_site_id_idx ON install_zones (site_id)`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS cams_outbox (
        id SERIAL PRIMARY KEY,
        kind TEXT NOT NULL,
        ref TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        last_error_at TIMESTAMPTZ,
        actor TEXT,
        next_try_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        sent_at TIMESTAMPTZ
      )
    `);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS cams_outbox_pending_key ON cams_outbox (kind, ref) WHERE status = 'pending'`);
    await client.query(`ALTER TABLE cams_outbox ADD COLUMN IF NOT EXISTS payload JSONB`);

    // Commissioning fills CAMS directly (INT-2): the door details and camera login CAMS needs, with
    // CAMS's own dropdown values, and the CAMS asset each device became.
    await client.query(`ALTER TABLE install_devices ADD COLUMN IF NOT EXISTS door_reader TEXT`);
    await client.query(`ALTER TABLE install_devices ADD COLUMN IF NOT EXISTS door_lock_type TEXT`);
    await client.query(`ALTER TABLE install_devices ADD COLUMN IF NOT EXISTS door_swing TEXT`);
    await client.query(`ALTER TABLE install_devices ADD COLUMN IF NOT EXISTS door_access_type TEXT`);
    await client.query(`ALTER TABLE install_devices ADD COLUMN IF NOT EXISTS door_anti_passback TEXT`);
    await client.query(`ALTER TABLE install_devices ADD COLUMN IF NOT EXISTS door_controller_type TEXT`);
    await client.query(`ALTER TABLE install_devices ADD COLUMN IF NOT EXISTS camera_username TEXT`);
    await client.query(`ALTER TABLE install_devices ADD COLUMN IF NOT EXISTS camera_password TEXT`);
    await client.query(`ALTER TABLE install_devices ADD COLUMN IF NOT EXISTS cams_asset_type TEXT`);
    await client.query(`ALTER TABLE install_devices ADD COLUMN IF NOT EXISTS cams_asset_id INTEGER`);
    // INT-27: the device's status in CAMS (Online/Offline), as last read from CAMS.
    await client.query(`ALTER TABLE install_devices ADD COLUMN IF NOT EXISTS cams_status TEXT`);
    // Inventory follows installation (lib/installStock.ts): a Complete device with no reserved stock
    // to take; where a unit was before it was installed (to undo); counted stock moved from reserved
    // to installed (and back) without touching what's on the shelf.
    await client.query(`ALTER TABLE install_devices ADD COLUMN IF NOT EXISTS no_stock_reserved BOOLEAN NOT NULL DEFAULT FALSE`);
    await client.query(`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS install_undo JSONB`);
    await client.query(`ALTER TABLE inventory_transactions ADD COLUMN IF NOT EXISTS from_reserved BOOLEAN NOT NULL DEFAULT FALSE`);

    // Doors (Item A): a door isn't a device. Readers, locks, controllers and other door hardware are,
    // and each belongs to a door by name in its zone (a controller to one or more). The door keeps
    // its swing, access type and anti-passback. install_devices.door_part is reader, lock,
    // controller or other (NULL: guessed from the name until someone picks).
    await client.query(`ALTER TABLE install_devices ADD COLUMN IF NOT EXISTS door_part TEXT`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS install_doors (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        zone_id UUID NOT NULL REFERENCES install_zones(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        door_swing TEXT,
        door_access_type TEXT,
        door_anti_passback TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS install_doors_zone_name_key ON install_doors (zone_id, (lower(name)));
      CREATE TABLE IF NOT EXISTS install_device_doors (
        device_id UUID NOT NULL REFERENCES install_devices(id) ON DELETE CASCADE,
        door_id UUID NOT NULL REFERENCES install_doors(id) ON DELETE CASCADE,
        PRIMARY KEY (device_id, door_id)
      );
      CREATE INDEX IF NOT EXISTS install_device_doors_door_idx ON install_device_doors (door_id);
    `);
    // Devices sent to CAMS as whole doors before this: each becomes the "other" hardware of a door
    // of its own name, with the door details it had, so CAMS goes on updating the same door. Once.
    await client.query(`
      INSERT INTO install_doors (zone_id, name, door_swing, door_access_type, door_anti_passback)
      SELECT DISTINCT ON (zone_id, lower(name)) zone_id, name, door_swing, door_access_type, door_anti_passback
      FROM install_devices WHERE cams_asset_type = 'doors' AND door_part IS NULL AND COALESCE(name, '') <> ''
      ORDER BY zone_id, lower(name), cams_sent_at DESC NULLS LAST
      ON CONFLICT (zone_id, (lower(name))) DO NOTHING`);
    await client.query(`
      INSERT INTO install_device_doors (device_id, door_id)
      SELECT d.id, x.id FROM install_devices d JOIN install_doors x ON x.zone_id = d.zone_id AND lower(x.name) = lower(d.name)
      WHERE d.cams_asset_type = 'doors' AND d.door_part IS NULL
      ON CONFLICT DO NOTHING`);
    await client.query(`UPDATE install_devices SET door_part = 'other' WHERE cams_asset_type = 'doors' AND door_part IS NULL`);

    // Service Due becomes booked maintenance visits (INT-3). Clients on a maintenance SLA get one
    // maintenance task per site (tasks.maintenance_key) listing the CAMS assets due; ticking one off
    // resets its Next Service Due in CAMS. Clients without an SLA get one SLA sales lead a quarter.
    await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS maintenance_sla BOOLEAN NOT NULL DEFAULT FALSE`);
    await client.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS maintenance_key TEXT`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS maintenance_items (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        cams_asset_type TEXT NOT NULL,
        cams_asset_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        zone TEXT,
        due_date DATE,
        eest_device_id TEXT,
        serviced_at TIMESTAMPTZ,
        serviced_by TEXT,
        cams_synced_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (task_id, cams_asset_type, cams_asset_id)
      )
    `);
    await client.query(`CREATE TABLE IF NOT EXISTS cams_sla_leads (client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE, quarter TEXT NOT NULL, project_id UUID REFERENCES projects(id) ON DELETE SET NULL, devices INTEGER, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (client_id, quarter))`);

    // The maintenance SLA's details (EEST-015): start, optional end, visits per year (sets the
    // maintenance interval in CAMS), whether anyone has answered the SLA question for the client
    // (existing clients start unanswered), and the end date already reminded about / turned into a
    // lead, so each happens once per end date.
    await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS sla_start DATE`);
    await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS sla_end DATE`);
    await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS sla_visits_per_year INTEGER NOT NULL DEFAULT 4`);
    await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS sla_answered BOOLEAN NOT NULL DEFAULT FALSE`);
    await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS sla_end_reminded_for DATE`);
    await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS sla_end_lead_for DATE`);

    // Renewal leads (INT-4): CAMS's daily list of warranties and MSAs expiring in the next 90 days
    // becomes one sales lead per client per quarter. Each expiring item is on at most one lead
    // (keyed by CAMS item and its expiry date, so a renewed warranty can come round again).
    await client.query(`CREATE TABLE IF NOT EXISTS cams_renewal_leads (client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE, quarter TEXT NOT NULL, project_id UUID REFERENCES projects(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (client_id, quarter))`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS cams_renewal_items (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
        item_key TEXT NOT NULL,
        expiry_date DATE NOT NULL,
        name TEXT NOT NULL,
        item_type TEXT,
        label TEXT,
        site TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (client_id, item_key, expiry_date)
      )
    `);

    // Monthly client reports (INT-6). When a task was first started (moved off To do), for SR
    // response times, and when a project was completed; triggers keep both on every update path.
    // Earlier rows have neither (unknown), so they're left out of those figures.
    await client.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ`);
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ`);
    await client.query(`
      CREATE OR REPLACE FUNCTION tasks_mark_started() RETURNS trigger AS $$
      BEGIN
        IF NEW.started_at IS NULL AND COALESCE(NEW.status, 'todo') <> 'todo' AND (TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status) THEN NEW.started_at := NOW(); END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql
    `);
    await client.query(`DROP TRIGGER IF EXISTS tasks_started ON tasks`);
    await client.query(`CREATE TRIGGER tasks_started BEFORE INSERT OR UPDATE ON tasks FOR EACH ROW EXECUTE FUNCTION tasks_mark_started()`);
    await client.query(`
      CREATE OR REPLACE FUNCTION projects_mark_completed() RETURNS trigger AS $$
      BEGIN
        IF NEW.project_stage = 'complete' AND OLD.project_stage IS DISTINCT FROM 'complete' THEN NEW.completed_at := NOW();
        ELSIF NEW.project_stage IS DISTINCT FROM 'complete' THEN NEW.completed_at := NULL; END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql
    `);
    await client.query(`DROP TRIGGER IF EXISTS projects_completed ON projects`);
    await client.query(`CREATE TRIGGER projects_completed BEFORE UPDATE ON projects FOR EACH ROW EXECUTE FUNCTION projects_mark_completed()`);

    // CAMS service requests (F26). A client's CAMS client id routes its requests to its Support
    // item; it's filled once from the per-project CAMS picks where that's unambiguous (one CAMS
    // client for the client, and no other client using it). Each request is one task.
    const hadCamsClientId = (await client.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'clients' AND column_name = 'cams_client_id'`)).rows.length > 0;
    await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS cams_client_id INTEGER`);
    // INT-7: client logos (PNG data URLs), how each shows per theme, and when they last changed
    // (the sync with CAMS: latest change wins).
    for (const col of ["logo_full", "logo_full_dark", "logo_icon", "logo_icon_dark"]) await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS ${col} TEXT`);
    await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS logo_display JSONB`);
    await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS logos_updated_at TIMESTAMPTZ`);
    // INT-15: the file as uploaded, kept beside a logo whose background was removed, so an admin
    // can switch back to it. EEST only (not sent to CAMS).
    for (const col of ["logo_full_original", "logo_full_dark_original", "logo_icon_original", "logo_icon_dark_original"]) await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS ${col} TEXT`);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS clients_cams_client_id_key ON clients (cams_client_id) WHERE cams_client_id IS NOT NULL`);
    if (!hadCamsClientId) {
      await client.query(`
        WITH picks AS (
          SELECT p.client_id, MIN(cpc.cams_client_id) AS cams_client_id
          FROM cams_project_clients cpc JOIN projects p ON p.id = cpc.project_id
          WHERE p.client_id IS NOT NULL
          GROUP BY p.client_id HAVING COUNT(DISTINCT cpc.cams_client_id) = 1
        ), unique_picks AS (
          SELECT * FROM picks WHERE cams_client_id IN (SELECT cams_client_id FROM picks GROUP BY cams_client_id HAVING COUNT(*) = 1)
        )
        UPDATE clients c SET cams_client_id = u.cams_client_id FROM unique_picks u WHERE c.id = u.client_id
      `);
    }
    for (const col of [
      "cams_request_id INTEGER", "cams_sr_code TEXT", "cams_url TEXT", "cams_requester TEXT", "cams_status TEXT",
      // Closing the CAMS request when the task is completed here: pending, failed, done, or
      // closed_in_cams (CAMS closed it first, nothing to send).
      "cams_sync_status TEXT", "cams_sync_error TEXT", "cams_sync_attempts INT NOT NULL DEFAULT 0", "cams_sync_at TIMESTAMPTZ",
      "cams_close_by TEXT", "cams_close_notes TEXT",
    ]) await client.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS ${col}`);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS tasks_cams_request_id_key ON tasks (cams_request_id) WHERE cams_request_id IS NOT NULL`);
    // The client's answers from CAMS "Needs your attention" (CAMS FEAT-006): a maintenance visit
    // confirmed or moved, site access for an installation starting soon (Installation starts, or
    // the earliest open "install" task), and renewal quotes requested.
    await client.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS client_visit_answer JSONB`);
    // Tasks like Microsoft Planner (EEST-019). Each project's tasks are a plan with buckets (ordered
    // columns), labels (up to 25 per project), several assignees (assignee stays the first of them, so
    // everything that reads it keeps working), start dates, repeats, a checklist, attachments,
    // comments and an activity log. Status and priority keep their stored values (todo, in-progress,
    // complete; low, medium, high) shown as Planner's names, plus a new "urgent" priority. Private
    // tasks (a technician's own to-dos, no project) have their own table. Outlook events are kept per
    // assignee in task_assignee_events (task_calendar_events is kept as it was).
    const hadPlanner = (await client.query(`SELECT 1 FROM information_schema.tables WHERE table_name = 'task_buckets'`)).rows.length > 0;
    await client.query(`
      CREATE TABLE IF NOT EXISTS task_buckets (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS task_buckets_project_idx ON task_buckets (project_id, sort_order);
      CREATE TABLE IF NOT EXISTS task_labels (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        color TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS task_labels_project_idx ON task_labels (project_id);
      CREATE TABLE IF NOT EXISTS task_checklist_items (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        done BOOLEAN NOT NULL DEFAULT FALSE,
        sort_order DOUBLE PRECISION NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS task_checklist_items_task_idx ON task_checklist_items (task_id);
      CREATE TABLE IF NOT EXISTS task_attachments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('file', 'link')),
        name TEXT NOT NULL,
        url TEXT NOT NULL,
        file_type TEXT,
        file_size INTEGER,
        added_by TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS task_attachments_task_idx ON task_attachments (task_id);
      CREATE TABLE IF NOT EXISTS task_comments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        author_name TEXT,
        author_email TEXT,
        body TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS task_comments_task_idx ON task_comments (task_id, created_at);
      CREATE TABLE IF NOT EXISTS task_activity (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        user_name TEXT,
        action TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS task_activity_task_idx ON task_activity (task_id, created_at);
      CREATE TABLE IF NOT EXISTS private_tasks (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_email TEXT NOT NULL,
        title TEXT NOT NULL,
        notes TEXT,
        priority TEXT NOT NULL DEFAULT 'medium',
        status TEXT NOT NULL DEFAULT 'todo',
        due_date DATE,
        completed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS private_tasks_owner_idx ON private_tasks (lower(owner_email));
      CREATE TABLE IF NOT EXISTS task_assignee_events (
        task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        user_email TEXT NOT NULL,
        event_id TEXT NOT NULL,
        synced_at TIMESTAMPTZ,
        PRIMARY KEY (task_id, user_email)
      );
      CREATE TABLE IF NOT EXISTS task_email_digest (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        recipient_email TEXT NOT NULL,
        line TEXT NOT NULL,
        link TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        sent_at TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS task_email_digest_pending_idx ON task_email_digest (recipient_email) WHERE sent_at IS NULL;
    `);
    for (const col of [
      "bucket_id UUID REFERENCES task_buckets(id) ON DELETE SET NULL", "sort_order DOUBLE PRECISION", "start_date TIMESTAMPTZ", "repeat JSONB",
      "label_ids UUID[] NOT NULL DEFAULT '{}'", "assignees TEXT[] NOT NULL DEFAULT '{}'", "show_checklist BOOLEAN NOT NULL DEFAULT FALSE",
      "preview_attachment_id UUID REFERENCES task_attachments(id) ON DELETE SET NULL", "notes_internal BOOLEAN NOT NULL DEFAULT FALSE", "created_by TEXT", "repeated_from UUID",
    ]) await client.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS ${col}`);
    if (!hadPlanner) {
      // Existing tasks, once: the single assignee becomes the first assignee; every project gets one
      // "Tasks" bucket holding its tasks in their current order (newest first); Outlook events move over.
      await client.query(`UPDATE tasks SET assignees = ARRAY[assignee] WHERE COALESCE(assignee, '') <> '' AND assignees = '{}'`);
      await client.query(`INSERT INTO task_buckets (project_id, name, sort_order) SELECT p.id, 'Tasks', 0 FROM projects p WHERE NOT EXISTS (SELECT 1 FROM task_buckets b WHERE b.project_id = p.id)`);
      await client.query(`
        UPDATE tasks t SET bucket_id = b.id, sort_order = o.n
        FROM (SELECT id, project_id, ROW_NUMBER() OVER (PARTITION BY project_id ORDER BY created_at DESC) AS n FROM tasks) o, task_buckets b
        WHERE o.id = t.id AND b.project_id = o.project_id AND t.bucket_id IS NULL`);
      await client.query(`INSERT INTO task_assignee_events (task_id, user_email, event_id, synced_at) SELECT task_id, user_email, event_id, synced_at FROM task_calendar_events ON CONFLICT DO NOTHING`);
    }

    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS install_start DATE`);
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS client_access_answer JSONB`);
    await client.query(`ALTER TABLE cams_renewal_items ADD COLUMN IF NOT EXISTS quote_requested_at TIMESTAMPTZ`);
    await client.query(`ALTER TABLE cams_renewal_items ADD COLUMN IF NOT EXISTS quote_requested_by TEXT`);
    // CAMS service request chat (CAMS FEAT-005): each message, shown on the request's support task.
    // Keyed by the CAMS request, so a message that arrives before its task still shows once it exists.
    await client.query(`
      CREATE TABLE IF NOT EXISTS cams_request_messages (
        cams_message_id INTEGER PRIMARY KEY,
        cams_request_id INTEGER NOT NULL,
        side TEXT NOT NULL,
        author TEXT,
        body TEXT NOT NULL,
        sent_at TIMESTAMPTZ,
        received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS cams_request_messages_request_idx ON cams_request_messages (cams_request_id, cams_message_id)`);
    // Requests whose CAMS client isn't linked to an EEST client yet, until an admin assigns it.
    await client.query(`
      CREATE TABLE IF NOT EXISTS cams_unmatched_requests (
        cams_request_id INTEGER PRIMARY KEY,
        cams_client_id INTEGER,
        cams_client_name TEXT,
        payload JSONB NOT NULL,
        received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    // SharePoint storage (F28): which stored "/uploads/<rel>" files live in the document library.
    await client.query(`
      CREATE TABLE IF NOT EXISTS stored_files (
        rel TEXT PRIMARY KEY,
        drive_id TEXT NOT NULL,
        item_id TEXT NOT NULL,
        web_url TEXT,
        size BIGINT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    // INT-13: constraints ("Needs from client") on a project; a file the client sent when arranging one
    // is kept with the project's documents (internal), tied to it.
    await client.query(`
      CREATE TABLE IF NOT EXISTS project_constraints (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        details TEXT,
        needed_from TEXT NOT NULL DEFAULT 'client' CHECK (needed_from IN ('client', 'etech', 'contractor')),
        site_id UUID REFERENCES client_sites(id) ON DELETE SET NULL,
        needed_by DATE,
        blocks_site BOOLEAN NOT NULL DEFAULT FALSE,
        blocked_device_ids UUID[] NOT NULL DEFAULT '{}',
        show_to_client BOOLEAN NOT NULL DEFAULT FALSE,
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'arranged', 'resolved')),
        arranged_note TEXT,
        arranged_date DATE,
        arranged_by TEXT,
        arranged_by_email TEXT,
        arranged_at TIMESTAMPTZ,
        resolved_by TEXT,
        resolved_at TIMESTAMPTZ,
        client_notified_at TIMESTAMPTZ,
        reminder_sent_at TIMESTAMPTZ,
        created_by TEXT,
        created_by_email TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS project_constraints_project ON project_constraints (project_id)`);
    await client.query(`ALTER TABLE documents ADD COLUMN IF NOT EXISTS constraint_id UUID`);
    // INT-14: the Handover Pack for a completed project (its PDF and ZIP, rebuilt when its contents
    // change), and the files staff mark "Include in handover".
    await client.query(`ALTER TABLE documents ADD COLUMN IF NOT EXISTS include_in_handover BOOLEAN NOT NULL DEFAULT FALSE`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS handover_packs (
        project_id UUID PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        fingerprint TEXT,
        pdf_url TEXT,
        zip_url TEXT,
        pdf_bytes INTEGER,
        zip_bytes INTEGER,
        pages INTEGER,
        photos INTEGER,
        released BOOLEAN NOT NULL DEFAULT TRUE,
        built_at TIMESTAMPTZ,
        first_built_at TIMESTAMPTZ,
        built_by TEXT,
        build_error TEXT,
        emailed_at TIMESTAMPTZ
      )
    `);

    // INT-19: the pack's PDFs (Project overview and one per system): [{ key, title, filename, url, bytes, pages }].
    await client.query(`ALTER TABLE handover_packs ADD COLUMN IF NOT EXISTS files JSONB`);

    // EEST-057: an item's location is one of four types (Storage unit, Technician vehicle + who,
    // With client + which client and optional site, Other + note). History rows keep the label.
    for (const col of ["location_type TEXT", "location_technician TEXT", "location_client_id UUID REFERENCES clients(id) ON DELETE SET NULL",
      "location_site_id UUID REFERENCES client_sites(id) ON DELETE SET NULL", "location_note TEXT"]) {
      await client.query(`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS ${col}`);
    }
    await client.query(`ALTER TABLE inventory_transactions ADD COLUMN IF NOT EXISTS location_label TEXT`);
    await moveLegacyInventoryLocations(client);

    // EEST-058: the Device Library fills itself from suppliers' websites. A supplier is read every 30
    // days (method 'sync': its pages and categories) or not at all ('off').
    await client.query(`
      CREATE TABLE IF NOT EXISTS device_suppliers (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL UNIQUE,
        website TEXT,
        method TEXT NOT NULL DEFAULT 'off',
        reader TEXT NOT NULL DEFAULT 'generic',
        pages TEXT[] NOT NULL DEFAULT '{}',
        categories TEXT[] NOT NULL DEFAULT '{}',
        sort_order INTEGER NOT NULL DEFAULT 0,
        sync_count INTEGER NOT NULL DEFAULT 0,
        last_sync_at TIMESTAMPTZ,
        last_sync_ok BOOLEAN,
        last_sync_error TEXT,
        last_sync_summary JSONB,
        sync_started_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT now()
      )
    `);
    // What each supplier's site lists. status 'new' rows are the "New from suppliers" list; 'added'
    // and 'linked' rows point at their library device; 'ignored' rows stay hidden.
    await client.query(`
      CREATE TABLE IF NOT EXISTS supplier_products (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        supplier_id UUID NOT NULL REFERENCES device_suppliers(id) ON DELETE CASCADE,
        model_key TEXT NOT NULL,
        model TEXT NOT NULL,
        name TEXT,
        manufacturer TEXT,
        category TEXT,
        supplier_category TEXT,
        description TEXT,
        part_number TEXT,
        fields JSONB NOT NULL DEFAULT '{}',
        specs JSONB NOT NULL DEFAULT '[]',
        image_url TEXT,
        source_image_url TEXT,
        datasheet_url TEXT,
        source_url TEXT,
        end_of_sale BOOLEAN NOT NULL DEFAULT FALSE,
        status TEXT NOT NULL DEFAULT 'new',
        device_id UUID REFERENCES devices(id) ON DELETE SET NULL,
        missing_syncs INTEGER NOT NULL DEFAULT 0,
        first_seen_at TIMESTAMPTZ DEFAULT now(),
        last_seen_at TIMESTAMPTZ DEFAULT now(),
        UNIQUE (supplier_id, model_key)
      )
    `);
    // Pages already read: what was taken from each, and its validators for the next visit.
    await client.query(`
      CREATE TABLE IF NOT EXISTS supplier_page_cache (
        url TEXT PRIMARY KEY,
        etag TEXT,
        last_modified TEXT,
        fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        result JSONB NOT NULL
      )
    `);
    for (const col of ["description TEXT", "specs JSONB NOT NULL DEFAULT '[]'", "datasheet_url TEXT", "source_url TEXT",
      "source_image_url TEXT", "source_supplier_id UUID REFERENCES device_suppliers(id) ON DELETE SET NULL", "source_updated_at TIMESTAMPTZ",
      "supplier_change_note TEXT", "possibly_discontinued BOOLEAN NOT NULL DEFAULT FALSE", "possibly_discontinued_reason TEXT",
      // Columns an admin typed (form, CSV, or already filled before the supplier link): a sync never changes them.
      "admin_fields TEXT[] NOT NULL DEFAULT '{}'"]) {
      await client.query(`ALTER TABLE devices ADD COLUMN IF NOT EXISTS ${col}`);
    }
    await client.query(`ALTER TABLE device_suppliers ALTER COLUMN method SET DEFAULT 'off'`);
    // A site built by JavaScript is rendered in headless Chromium.
    await client.query(`ALTER TABLE device_suppliers ADD COLUMN IF NOT EXISTS needs_browser BOOLEAN NOT NULL DEFAULT FALSE`);
    // Sync all: waiting in the queue, progress while running, and how long the last sync took.
    await client.query(`ALTER TABLE device_suppliers ADD COLUMN IF NOT EXISTS sync_queued_at TIMESTAMPTZ`);
    await client.query(`ALTER TABLE device_suppliers ADD COLUMN IF NOT EXISTS sync_progress JSONB`);
    await client.query(`ALTER TABLE device_suppliers ADD COLUMN IF NOT EXISTS last_sync_ms INTEGER`);
    // Where a model's photo came from: its page, or its datasheet PDF.
    await client.query(`ALTER TABLE supplier_products ADD COLUMN IF NOT EXISTS photo_source TEXT`);
    await client.query(`ALTER TABLE devices ADD COLUMN IF NOT EXISTS photo_source TEXT`);
    // EEST-067: an admin chose the photo as stored over its cut-out (kept through syncs).
    await client.query(`ALTER TABLE devices ADD COLUMN IF NOT EXISTS photo_original BOOLEAN NOT NULL DEFAULT FALSE`);
    // EEST-068: each stored photo's cut-out result, and whether an admin checked a device's cut-out.
    // Unused since EEST-069 (photos are shown as stored); kept so existing data isn't dropped.
    await client.query(`CREATE TABLE IF NOT EXISTS photo_cutouts (name TEXT PRIMARY KEY, status TEXT NOT NULL, reason TEXT, removed_share REAL, algo INTEGER NOT NULL, checked_at TIMESTAMPTZ DEFAULT NOW())`);
    await client.query(`ALTER TABLE devices ADD COLUMN IF NOT EXISTS photo_reviewed BOOLEAN NOT NULL DEFAULT FALSE`);
    // Models imported once from the web rather than read by a sync (lib/hidImport.ts): import_source 'web',
    // the maker's own page, the page the photo came from, and "Specs not found" where none were confirmed.
    for (const col of ["import_source TEXT", "official_url TEXT", "photo_page_url TEXT", "specs_note TEXT"]) {
      await client.query(`ALTER TABLE supplier_products ADD COLUMN IF NOT EXISTS ${col}`);
    }
    await seedDeviceSuppliers(client);
    await retirePasteALink(client);
    await removeAxisTestCamera(client);

    await backfillTeamNames(client);
    await backfillAssetDevices(client);

    console.log("Database tables initialized");
  } finally {
    client.release();
  }
}

export default pool;

// EEST-058: the suppliers the Device Library starts with. Added once each by name; an admin's later
// changes (and deletions) are never undone. reader picks how a supplier's site is read
// (server/src/lib/supplierSync.ts); categories say which parts of the pages to keep.
type DefaultSupplier = { name: string; website: string; method: "sync" | "off"; reader: string; pages: string[]; categories: string[]; needsBrowser?: boolean };
// Once "Paste a link" suppliers, now read monthly; and the suppliers added with them.
const SWITCHED_TO_SYNC: DefaultSupplier[] = [
  { name: "INEX Technologies", website: "https://inextechnologies.com", method: "sync", reader: "inex",
    pages: ["https://inextechnologies.com/parking-access-and-security-alpr-cameras/", "https://inextechnologies.com/toll-road-cameras/",
      "https://inextechnologies.com/specialized-cameras/", "https://inextechnologies.com/vehicle-analytics-engine/"],
    categories: ["Parking and access control LPR cameras", "Toll road ALPR cameras", "Specialized cameras", "ALPR engine (processing units)"] },
  { name: "BST Security", website: "https://en.bstsecurity.com", method: "sync", reader: "bst", needsBrowser: true,
    pages: ["https://en.bstsecurity.com/products_1"], categories: ["AI analytics", "Standard IP cameras", "Thermal cameras", "VMS"] },
  { name: "Janus Fire Systems", website: "https://www.janusfiresystems.com", method: "sync", reader: "janus",
    pages: ["https://www.janusfiresystems.com/products"], categories: ["Fire suppression"] },
];
const ADDED_SUPPLIERS: DefaultSupplier[] = [
  { name: "BioConnect", website: "https://bioconnect.com", method: "sync", reader: "bioconnect",
    pages: ["https://bioconnect.com/products/biometric-readers", "https://bioconnect.com/supported-suprema-biometric-readers-bioconnect"],
    categories: ["Arc readers", "Suprema readers", "EyeLock"] },
  { name: "NASCENT Technology", website: "https://nascent.com", method: "sync", reader: "nascent", pages: ["https://nascent.com/products/"], categories: ["Products"] },
  { name: "SDC Security", website: "https://www.sdcsecurity.com", method: "sync", reader: "sdc", pages: ["https://www.sdcsecurity.com/products/"],
    categories: ["electric-strikes", "electromagnetic-locks", "electromagnetic-shear-locks", "delayed-egress-locks", "electrified-locksets",
      "exit-devices-and-retrofit-elr-kits", "electric-bolt-locks", "power-controllers", "ip-based-controllers"] },
];
const DEFAULT_SUPPLIERS: DefaultSupplier[] = [
  { name: "Axis", website: "https://www.axis.com", method: "sync", reader: "axis", pages: ["https://www.axis.com/en-us/products"],
    categories: ["box-cameras", "bullet-cameras", "dome-cameras", "ptz-cameras", "panoramic-cameras", "thermal-cameras", "network-door-controllers", "network-readers", "video-intercoms", "video-recorders"] },
  // HID's site blocks the sync; its readers come from a one-time web import instead (lib/hidImport.ts).
  { name: "HID", website: "https://www.hidglobal.com", method: "off", reader: "generic",
    pages: ["https://www.hidglobal.com/categories/controllers", "https://www.hidglobal.com/categories/door-readers", "https://www.hidglobal.com/categories/biometrics", "https://www.hidglobal.com/categories/cards-and-credentials"],
    categories: ["Controllers", "Door readers", "Biometrics", "Cards and credentials"] },
  { name: "Teledyne FLIR", website: "https://www.flir.com", method: "sync", reader: "generic", pages: ["https://www.flir.com/browse/security/"], categories: ["Security"] },
  { name: "SALTO", website: "https://saltosystems.com", method: "sync", reader: "salto", pages: ["https://saltosystems.com/en/products/"],
    categories: ["door-controllers", "access-control-wall-readers", "electronic-locks", "electronic-cylinders", "credentials", "face-recognition-terminals", "door-intercom-systems", "mortise-locks", "cylindrical-latch-locks", "electronic-padlocks", "electronic-locker-locks", "panic-exit-devices", "peripherals"] },
  { name: "Rasilient", website: "https://rasilient.com", method: "sync", reader: "rasilient",
    pages: ["https://rasilient.com/solutions/servers-video-surveillance/", "https://rasilient.com/solutions/storage-forensic-grade-nfd-video-surveillance/"], categories: ["Servers", "Storage"] },
  { name: "GVision", website: "https://gvision-usa.com", method: "sync", reader: "generic", pages: ["https://gvision-usa.com/product-category/security-cctv-monitors/"], categories: ["Security CCTV Monitors"] },
  ...SWITCHED_TO_SYNC,
  ...ADDED_SUPPLIERS,
  { name: "EyeLock", website: "https://www.eyelock.com", method: "off", reader: "generic", pages: [], categories: [] },
];

async function seedDeviceSuppliers(client: import("pg").PoolClient) {
  const claim = await client.query(`SELECT 1 FROM device_suppliers LIMIT 1`);
  if (claim.rowCount) return;
  for (const [i, s] of DEFAULT_SUPPLIERS.entries()) {
    await client.query(
      `INSERT INTO device_suppliers (name, website, method, reader, pages, categories, needs_browser, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (name) DO NOTHING`,
      [s.name, s.website, s.method, s.reader, s.pages, s.categories, !!s.needsBrowser, i]
    );
  }
}
// "Paste a link" is gone: once, where any supplier still uses it, INEX, BST and Janus switch to the
// monthly sync, BioConnect, NASCENT and SDC are added, and any other "Paste a link" supplier is Off.
// Suppliers an admin set up otherwise are left as they are.
// The "Axis test camera" an admin added to try the Device Library, removed once. Only a device typed
// in by hand (not one a supplier sync added) from Axis with the word "test" in its model or SKU.
// Inventory items that pointed at it keep their own name; other links are cleared by their foreign keys.
async function removeAxisTestCamera(client: import("pg").PoolClient) {
  const done = await client.query(`SELECT 1 FROM app_settings WHERE key = 'axis_test_camera_removed'`);
  if (done.rowCount) return;
  const match = `source_supplier_id IS NULL AND (manufacturer ILIKE '%axis%' OR model ILIKE '%axis%')
    AND (model ~* '\\mtest\\M' OR sku ~* '\\mtest\\M')`;
  await client.query("BEGIN");
  try {
    await client.query(`UPDATE inventory_items SET device_id = NULL WHERE device_id IN (SELECT id FROM devices WHERE ${match})`);
    const gone = await client.query(`DELETE FROM devices WHERE ${match} RETURNING manufacturer, model`);
    await client.query(`INSERT INTO app_settings (key, value, updated_by) VALUES ('axis_test_camera_removed', $1, 'System') ON CONFLICT (key) DO NOTHING`,
      [JSON.stringify(gone.rows)]);
    await client.query("COMMIT");
    for (const r of gone.rows) console.log(`Removed test device from the Device Library: ${r.manufacturer} ${r.model}`);
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  }
}

async function retirePasteALink(client: import("pg").PoolClient) {
  const pending = await client.query(`SELECT 1 FROM device_suppliers WHERE method = 'link' LIMIT 1`);
  if (!pending.rowCount) return;
  for (const s of SWITCHED_TO_SYNC) {
    await client.query(
      `UPDATE device_suppliers SET method = 'sync', website = $2, reader = $3, pages = $4, categories = $5, needs_browser = $6 WHERE name = $1`,
      [s.name, s.website, s.reader, s.pages, s.categories, !!s.needsBrowser]
    );
  }
  for (const s of ADDED_SUPPLIERS) {
    await client.query(
      `INSERT INTO device_suppliers (name, website, method, reader, pages, categories, needs_browser, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6,$7,(SELECT coalesce(max(sort_order), 0) + 1 FROM device_suppliers)) ON CONFLICT (name) DO NOTHING`,
      [s.name, s.website, s.method, s.reader, s.pages, s.categories, !!s.needsBrowser]
    );
  }
  await client.query(`UPDATE device_suppliers SET method = 'off' WHERE method = 'link'`);
}
// People used to be recorded under their Microsoft display name ("Shanice Vernon") rather than their
// team name ("Shanice"). Rewrites those to team names wherever the email is known, then carries each
// display name -> team name pair learned that way over to the name-only columns (owners, uploaders,
// workbook history). Idempotent: once rewritten, nothing matches again.
async function backfillTeamNames(client: import("pg").PoolClient) {
  const team = teamDirectory();
  if (team.length === 0) return;
  const names = team.map((m) => m.name);
  const emails = team.map((m) => m.email);
  const VIA_CAMS = "% (via CAMS mobile)";

  // Learn the pairs before rewriting the rows they come from.
  const pairs = (await client.query(
    `SELECT DISTINCT user_name AS name, lower(user_email) AS email FROM audit_logs WHERE user_email IS NOT NULL
     UNION SELECT DISTINCT user_name, lower(user_email) FROM inventory_transactions WHERE user_email IS NOT NULL
     UNION SELECT DISTINCT holder_name, lower(holder_email) FROM inventory_items WHERE holder_email IS NOT NULL`
  )).rows as { name: string | null; email: string }[];
  const renames = new Map<string, string>();
  for (const { name, email } of pairs) {
    const member = team.find((m) => m.email === email);
    if (member && name && name !== member.name && !name.endsWith(" (via CAMS mobile)")) renames.set(name, member.name);
  }
  if (names.includes("Roger") && !renames.has("Rodrick Williams")) renames.set("Rodrick Williams", "Roger");

  // Rows that carry an email: map it straight to the team name.
  const byEmail = `(SELECT m.name FROM unnest($1::text[], $2::text[]) AS m(name, email) WHERE m.email = lower(t.EMAIL))`;
  for (const [table, nameCol, emailCol] of [
    ["audit_logs", "user_name", "user_email"],
    ["inventory_transactions", "user_name", "user_email"],
    ["inventory_items", "holder_name", "holder_email"],
  ]) {
    await client.query(
      `UPDATE ${table} t SET ${nameCol} = ${byEmail.replace("EMAIL", emailCol)}
       WHERE lower(t.${emailCol}) = ANY($2) AND t.${nameCol} IS DISTINCT FROM ${byEmail.replace("EMAIL", emailCol)} AND COALESCE(t.${nameCol}, '') NOT LIKE $3`,
      [names, emails, VIA_CAMS]
    );
  }

  if (renames.size === 0) return;
  const from = [...renames.keys()];
  const to = [...renames.values()];
  const renamed = (col: string) => `(SELECT r.to_name FROM unnest($1::text[], $2::text[]) AS r(from_name, to_name) WHERE r.from_name = ${col})`;
  for (const [table, col] of [
    ["tasks", "assignee"],
    ["documents", "uploaded_by"],
    ["subcontractor_documents", "uploaded_by"],
    ["change_orders", "created_by"],
    ["workbook_audit", "changed_by"],
    ["synthesis_overrides", "overridden_by"],
    ["audit_logs", "user_name"],
    ["inventory_transactions", "user_name"],
  ]) {
    await client.query(`UPDATE ${table} SET ${col} = ${renamed(col)} WHERE ${col} = ANY($1)`, [from, to]);
  }
  // Project owners also carry the owner's initials and colour.
  for (const [i, oldName] of from.entries()) {
    const style = TEAM_MEMBERS.find((m) => m.name === to[i]);
    await client.query(
      `UPDATE projects SET assignee_name = $2, assignee_initials = COALESCE($3, assignee_initials), assignee_color = COALESCE($4, assignee_color) WHERE assignee_name = $1`,
      [oldName, to[i], style?.initials ?? null, style?.color ?? null]
    );
  }
  // Collaborator entries on projects are {name, initials, color, role} objects.
  await client.query(
    `UPDATE projects p SET collaborators = (
       SELECT jsonb_agg(CASE WHEN c->>'name' = ANY($1) THEN jsonb_set(c, '{name}', to_jsonb(${renamed("c->>'name'")})) ELSE c END)
       FROM jsonb_array_elements(p.collaborators) c)
     WHERE jsonb_typeof(p.collaborators) = 'array' AND EXISTS (SELECT 1 FROM jsonb_array_elements(p.collaborators) c WHERE c->>'name' = ANY($1))`,
    [from, to]
  );
}

// If a `notifications` table exists without a recipient_email column, it predates the bell's table
// (R8): rename it to notifications_legacy. Nothing is dropped.
async function moveLegacyNotificationsTable(client: import("pg").PoolClient) {
  const table = await client.query(`SELECT to_regclass('public.notifications') AS oid`);
  if (!table.rows[0].oid) return;
  const hasRecipient = await client.query(
    `SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'notifications' AND column_name = 'recipient_email'`
  );
  if (hasRecipient.rows.length) return;
  await client.query("BEGIN");
  try {
    await renameToLegacy(client, "notifications");
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}

// Renames <table> to <table>_legacy (or <table>_legacy_<timestamp> if that's taken), inside the
// caller's transaction. Its constraints and indexes are renamed too, since names like <table>_pkey
// would otherwise clash with a new table's. Nothing is dropped.
async function renameToLegacy(client: import("pg").PoolClient, table: string): Promise<string> {
  const taken = (await client.query(`SELECT to_regclass($1) AS oid`, [`public.${table}_legacy`])).rows[0].oid;
  const newName = taken ? `${table}_legacy_${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}` : `${table}_legacy`;
  const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const renamed = (name: string) => (name.startsWith(table) ? newName + name.slice(table.length) : `${newName}_${name}`);
  await client.query(`ALTER TABLE public.${quote(table)} RENAME TO ${quote(newName)}`);
  const constraints = await client.query(`SELECT conname FROM pg_constraint WHERE conrelid = $1::regclass AND conname LIKE $2`, [`public.${newName}`, `${table}%`]);
  for (const c of constraints.rows) {
    if (c.conname.startsWith(newName)) continue;
    await client.query(`ALTER TABLE public.${quote(newName)} RENAME CONSTRAINT ${quote(c.conname)} TO ${quote(renamed(c.conname))}`);
  }
  // Indexes left over that don't back a constraint (renaming a constraint renames its index).
  const indexes = await client.query(`SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1 AND indexname LIKE $2`, [newName, `${table}%`]);
  for (const i of indexes.rows) {
    if (i.indexname.startsWith(newName)) continue;
    await client.query(`ALTER INDEX public.${quote(i.indexname)} RENAME TO ${quote(renamed(i.indexname))}`);
  }
  console.log(`Renamed the older ${table} table to ${newName}`);
  return newName;
}

// Procurement (F27) replaced procurement_orders / procurement_items: their rows are copied into
// purchase_orders / purchase_order_items (each remembers its legacy id), then the old tables are
// renamed to *_legacy. Orders with no project stay behind in the legacy table.
async function moveLegacyProcurementTables(client: import("pg").PoolClient) {
  const old = (await client.query(`SELECT to_regclass('public.procurement_orders') AS o, to_regclass('public.procurement_items') AS i`)).rows[0];
  if (!old.o && !old.i) return;
  await client.query("BEGIN");
  try {
    if (old.o) {
      const moved = await client.query(`
        INSERT INTO purchase_orders (project_id, supplier, stage, notes, ordered_date, received_at, legacy_id, created_by, created_at, updated_at)
        SELECT po.project_id, po.supplier_name,
               CASE WHEN po.status IN ('received', 'delivered', 'complete', 'completed') THEN 'received'
                    WHEN po.status IN ('shipped', 'in_transit') THEN 'shipped' ELSE 'ordered' END,
               NULLIF(concat_ws(' · ', CASE WHEN po.generated_from IS NOT NULL THEN 'Generated from ' || po.generated_from END,
                                       CASE WHEN po.status IS NOT NULL THEN 'Old status: ' || po.status END), ''),
               po.created_at::date,
               CASE WHEN po.status IN ('received', 'delivered', 'complete', 'completed') THEN COALESCE(po.updated_at, NOW()) END,
               po.id, 'Moved from the old procurement table', COALESCE(po.created_at, NOW()), COALESCE(po.updated_at, NOW())
        FROM procurement_orders po JOIN projects p ON p.id = po.project_id
        ON CONFLICT (legacy_id) DO NOTHING RETURNING id, stage, created_at`);
      for (const o of moved.rows) {
        await client.query(`INSERT INTO purchase_order_events (order_id, stage, occurred_at, note, logged_by) VALUES ($1, 'ordered', $2, 'Moved from the old procurement table', 'Operations Center')`, [o.id, o.created_at]);
      }
      if (old.i) {
        await client.query(`
          INSERT INTO purchase_order_items (order_id, description, quantity, unit_cost, received_at, legacy_id)
          SELECT npo.id, COALESCE(NULLIF(pi.description, ''), 'Item'), GREATEST(COALESCE(pi.quantity, 1), 1), pi.unit_cost,
                 CASE WHEN pi.received THEN NOW() END, pi.id
          FROM procurement_items pi JOIN purchase_orders npo ON npo.legacy_id = pi.order_id
          ON CONFLICT (legacy_id) DO NOTHING`);
        // The old tracking numbers were per item; an order keeps the first one.
        await client.query(`
          UPDATE purchase_orders npo SET tracking_number = t.tracking_number FROM (
            SELECT DISTINCT ON (order_id) order_id, tracking_number FROM procurement_items WHERE COALESCE(tracking_number, '') <> '' ORDER BY order_id, id
          ) t WHERE npo.legacy_id = t.order_id AND npo.tracking_number IS NULL`);
      }
      console.log(`Moved ${moved.rowCount} procurement orders into purchase_orders`);
    }
    if (old.i) await renameToLegacy(client, "procurement_items");
    if (old.o) await renameToLegacy(client, "procurement_orders");
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}
