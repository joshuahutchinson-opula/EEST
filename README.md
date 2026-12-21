# EEST — Operations Center

E-Tech Systems Jamaica's project management app: sales pipeline, project tracking, the
quoting Workbook (Cost & Margin, BOM, Synthesis, exports), installation and commissioning,
device library and inventory, plus read-only share links for clients and subcontractors.

- **Frontend** (`/`): React 19 + Vite + Tailwind. Pages live in `src/pages/<page>/`, shared UI in
  `src/components/`, the API client in `src/api/`.
- **Server** (`/server`): Express + TypeScript + Postgres. The schema is created and migrated by
  `initDB()` in `server/src/db.ts` on every boot.
- Workbook totals have one definition, `server/src/lib/workbookTotals.ts`, which the frontend
  imports directly.

Both deploy to Railway as separate services.

## Running locally

You need Node 20+ and a local Postgres. Never point local dev at the production database.

```bash
# 1. Server (port 3001)
cd server
npm install
cp .env.example .env        # then fill in DATABASE_URL and SESSION_JWT_SECRET at minimum
createdb eest               # any empty database; tables are created on first boot
npm run dev

# 2. Frontend (port 5173), in another terminal
npm install
npm run dev
```

The Vite dev server proxies `/api` to `http://localhost:3001`. Set `VITE_PROXY_TARGET` to point
it somewhere else.

Sign-in is Microsoft only (the demo login was switched off in EEST-013). It needs an Entra app registration with
`http://localhost:3001/api/auth/microsoft/callback` as a redirect URI.

`npm run build` builds each package (run it in both the root and `server/`).

## Environment variables

Server (`server/.env`; see `server/.env.example` for details):

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | yes | Postgres connection string |
| `SESSION_JWT_SECRET` | yes | Signs session tokens and file download links |
| `PORT` | no | API port (default 3001; Railway sets it) |
| `APP_BASE_URL` | yes for SSO | Frontend origin the OAuth callback redirects to |
| `MS_CLIENT_ID`, `MS_CLIENT_SECRET`, `MS_TENANT_ID`, `MS_REDIRECT_URI` | yes for SSO | Microsoft Entra sign-in |
| `ALLOWED_EMAIL_DOMAIN` | no | Only this domain may sign in (default `e-techsystemsja.com`) |
| `ADMIN_EMAILS` | yes | Comma-separated emails that get the Admin role; everyone else at the domain is Tech. Applies on the next request. Defaults to the six admins if unset |
| `UPLOAD_DIR` | in production | Where uploads are stored; point at a persistent volume |
| `TEAM_EMAILS` | no | `Name=email` list for the Calendar tab and task events (defaults to firstname@domain) |
| `MAIL_SENDER` | no | Mailbox email alerts are sent from (task assigned, client approval, overdue tasks); off when unset |
| `CAMS_API_URL` | no | CAMS origin, for every call to CAMS (Send to CAMS, client sync, closing service requests); off when unset |
| `CAMS_INTEGRATION_KEY` | no | The one shared secret between EEST and CAMS, sent as `X-Integration-Key` both ways (see CAMS integration); off when unset |
| `CAMS_APP_URL` | no | CAMS link on support tasks when CAMS doesn't send one (defaults to `CAMS_API_URL`) |
| `PORTAL_URL` | for the portal | Client and contractor portal origin, e.g. `https://portal.e-techsystemsja.com` (links in invites; allowed by CORS) |
| `TEAM_PHONES` | no | `Name=phone` list shown on the portal's team card |
| `SHAREPOINT_SITE_ID`, `SHAREPOINT_DRIVE_ID` | no | Store files in this SharePoint document library (see SharePoint file storage); the volume when unset |
| `WORKBOOK_ENABLED` | no | `true` shows the Workbook (tab, links, Start quote, Share with client, quote on the client share link) and enables its API; hidden and `404` otherwise |
| `SENTRY_DSN`, `SENTRY_ENVIRONMENT` | no | Server error monitoring; off when unset |
| `NODE_ENV` | no | `production` enables SSL for the database connection |

Frontend (build time):

| Variable | Purpose |
|---|---|
| `VITE_API_URL` | API base URL in production (e.g. `https://<api-host>/api`); defaults to `/api` |
| `VITE_PROXY_TARGET` | Dev-server proxy target (default `http://localhost:3001`) |
| `VITE_PORTAL_URL` | Portal origin; on that host the app shows only the client and contractor portal |
| `VITE_SENTRY_DSN`, `VITE_SENTRY_ENVIRONMENT` | Frontend error monitoring; off when unset |

## Device Library suppliers

Admins see three tabs in the Device Library: **Library**, **New from suppliers** and
**Suppliers**. Techs see only the library, without prices.

- **Suppliers**: each supplier has a name, website and method: *Monthly sync* (with the pages and
  categories to read) or *Off*. The defaults are seeded once, into an empty table.
- **Monthly sync**: the server checks hourly and syncs a supplier when its last sync was more than
  30 days ago; the Suppliers list shows each one's next due date. **Sync now** starts one, and
  **Sync all** queues every Monthly sync supplier. Up to 6 suppliers sync at once (never one
  supplier twice); each row shows *Queued*, *Syncing · 87 of 152* (product pages, then photos),
  *Done · 2 min* or *Failed: <reason>*. A sync still running after 30 minutes is stopped and
  nothing of it is kept (`SUPPLIER_SYNC_LIMIT_MINUTES` can lower that limit, e.g. for a test).
  It reads each listing page, then each product page. It takes the page's structured data
  (JSON-LD Product, Open Graph) first, then its spec table; some suppliers have their own reader.
  It reads politely: its user agent is `EEST-OperationsCenter-DeviceLibrary/1.0`; it obeys
  robots.txt (including a `Crawl-delay`); it sends at most 1 request a second to each site; and
  it caches pages (`supplier_page_cache`), asking again with their ETag / Last-Modified. Once a
  sync has several cached pages of a site to check, it reads the site's sitemap and skips pages
  whose `lastmod` is older than the copy it has. Photos are copied only for new models or changed
  photo links, and a datasheet is read for a photo only when a model has none. A "needs a browser"
  supplier uses one Chromium for its whole run.
  A site behind a bot check (e.g. Cloudflare's "Just a moment…") is reported, not bypassed.
- **Needs a browser**: a supplier whose site is built by JavaScript (e.g. BST Security) is read
  with headless Chromium (`playwright-core`). Chromium starts only while such a supplier syncs and
  closes after. On Railway it comes from `server/nixpacks.toml`; elsewhere set `CHROMIUM_PATH`
  (or have `chromium` / `google-chrome` on the PATH).
- New models wait in **New from suppliers** (Add, Add all, Ignore); nothing joins the library
  without an admin. Models already in the library (same maker + model, or SKU) get their photo,
  specs and links updated, with a change note. A sync never changes a price or a field an admin
  typed (`devices.admin_fields`).
- A model missing from the site for 2 syncs, or marked end of sale, is flagged *Possibly
  discontinued*. An admin confirms it (sets Discontinued) or clears it from the device's card.
  Nothing is deleted.
- Photos are copied into `UPLOAD_DIR/device-library/` (resized to fit 800×800, WebP); the source
  link is kept. Datasheets stay as links. A model with no photo but a datasheet PDF gets the
  largest picture on the PDF's first two pages that is at least 300 px wide (pictures repeated on
  both pages, such as logos, are skipped), marked *Photo from the datasheet*. A sync never takes
  photos from other websites (the HID import below is the one exception, with HID's permission).
- **HID**: HID's site blocks the sync, so its *Monthly sync* is Off and its readers were imported
  once from the web, with HID's permission (`server/src/lib/hidReaders.json`, run at server start
  by `lib/hidImport.ts`; it never runs twice). Each of the 72 models has HID's name and one-line
  description, specs and part numbers from an HID datasheet hosted elsewhere or a distributor's or
  reseller's page for that exact model, the link to that page, HID's own page as the *HID page*
  link, and HID's product photo (copied once from the reseller's page that shows it). A model no
  page confirmed has only its name and description and is marked *Specs not found*. They wait in
  **New from suppliers** like synced models (`supplier_products.import_source = 'web'`), and a
  later HID sync never flags them as missing.
- If a site fails or changes layout, the sync logs it (`[eest-058]`), the Suppliers list shows
  *Last sync failed: <reason>*, and the library is left as it was.

## SharePoint file storage

When `SHAREPOINT_SITE_ID` and `SHAREPOINT_DRIVE_ID` are set (with the Graph app settings
`MS_TENANT_ID`, `MS_CLIENT_ID`, `MS_CLIENT_SECRET`), new uploads go to that document library
instead of the volume: photos, documents, contractor paperwork, inventory photos and saved reports
and exports. Projects use `Operations Center/Clients/<code – client>/<project>/` with `Photos`,
`Documents`, `Procurement`, `Reports` and `Close-out` subfolders. Company-wide files go to
`Operations Center/Reports` and `Operations Center/Inventory`. `stored_files` maps each stored
`/uploads/...` URL to its drive item, and files are still served only through the app's signed
`/api/files` links, so the app's role rules decide who sees what. If SharePoint refuses an upload,
the file stays on the volume. Project Detail shows **Open in SharePoint** to staff.

**Graph permission.** The app registration needs one application permission, with admin consent:

- `Sites.Selected`, then grant the app `write` on the one site
  (`POST /sites/{site-id}/permissions` with `{"roles":["write"],"grantedToIdentities":[{"application":{"id":"<MS_CLIENT_ID>","displayName":"Operations Center"}}]}`), or
- `Files.ReadWrite.All` (every site in the tenant; simpler, broader).

Find the ids with Graph Explorer: `GET /sites/{hostname}:/sites/{site-name}` gives the site id,
and `GET /sites/{site-id}/drives` lists its document libraries (`id` is the drive id).

**Existing files.** `npm run sharepoint:migrate` (in `server/`) copies the files already on the
volume into their folders and points the database at them. `-- --dry-run` lists what it would do.
It's safe to re-run and leaves the volume files in place.

## CAMS integration

EEST and CAMS (E-Tech's asset management app, repo `joshuahutchinson-opula/E-Tech-CCSM`) talk
server to server. Browsers and phones never call the other app directly.

**EEST → CAMS (Send to CAMS).** The Installation page's Send to CAMS button pushes a project's
completed install devices into CAMS. Every call EEST makes to CAMS goes to CAMS's
`/api/integrations/eest/...` routes with the shared `X-Integration-Key` (`CAMS_INTEGRATION_KEY`,
the same key CAMS uses to call EEST) and `X-Acting-User` (who did it, URI-encoded, for CAMS's
activity log as "<name> (via EEST)"). No CAMS login is used. Send to CAMS calls `GET /clients`,
`GET /zones?client_id=`, `GET /zones/discover?client_id=` and `POST /assets`.

**One client portal (INT-5).** CAMS is the client portal: a client's CAMS logins see its EEST
projects there (a Projects section and a new client dashboard), and the EEST portal stays for
contractors. CAMS's server calls, with the shared key and after checking the user belongs to the
linked client:
`GET /api/integrations/cams/client/:clientId/projects` (projects, change orders waiting, booked
maintenance visits, equipment arriving), `GET .../projects/:projectId` (stage timeline from the
stage history, change orders, installation by area, equipment orders, what's next, shared
documents, team), `POST .../projects/:projectId/change-orders/:coId/decision` (recorded exactly as
the EEST portal records it: typed name and drawn signature to approve, optional reason to decline,
audited as "<name> (via CAMS)") and `GET .../projects/:projectId/documents/:docId` (a short-lived
signed link). No prices, costs, quotes, suppliers, PO numbers, tracking or internal notes; the
portal and these routes share `lib/clientProjects.ts`. Change order reminders to a client linked to
CAMS link to CAMS (`CAMS_APP_URL`, else `CAMS_API_URL`).

**Monthly report sections (INT-6).** CAMS's monthly client report calls
`GET /api/integrations/cams/client-summary?client=<eest id>&month=YYYY-MM` for a linked client and
adds Projects (stage, % of devices installed, change orders waiting on the client, projects
completed that month), Maintenance (visits done and devices serviced, visits booked to the end of
next month) and Service performance (average time to respond and resolve for CAMS requests closed
that month). No prices. `tasks.started_at` and `projects.completed_at` are kept by triggers for
these figures (earlier rows have none). No SLA response/resolve targets exist yet, so `targets` is
null. If EEST can't be reached the report goes without these sections and its delivery log says so.

**Renewal leads (INT-4).** Each day CAMS sends the asset warranties (door controller, reader and lock
separately) and software MSAs expiring in the next 90 days to `POST /api/integrations/cams/renewals`.
EEST keeps one renewal lead per client per quarter on the Sales pipeline (stage lead, lead source
"CAMS renewal") with the items and dates in its notes; items expiring later are added to it. Each
item (CAMS item and expiry date) is on at most one lead, and a lead that's won, lost or deleted isn't
recreated that quarter. Value and chance of sale are left for sales. CAMS's expiry emails are
unchanged.

**Service Due becomes maintenance (INT-3).** CAMS sends the assets due within 21 days (overdue
included), grouped by client and zone, to `POST /api/integrations/cams/service-due` (hourly, when
the list changes). For a client with **Maintenance SLA** ticked (Clients page), each site gets one
"Maintenance visit" task on the client's support project, assigned to the technician who usually
services them; devices already on an open visit aren't added twice. A client without an SLA gets one
sales lead per quarter (lead source "CAMS maintenance"). Devices are ticked off under the task (or in
the field app's Installation list); each tick is sent to CAMS (`POST /assets/serviced`), which sets
the asset's next service due three months out. Completing the task ticks the rest.

**Commissioning fills CAMS (INT-2).** A device that passes commissioning is queued to CAMS
(`POST /assets`, through `cams_outbox`) on its client's CAMS client and its site's CAMS zone, and
queued again when its as-built details, door details or camera login change. CAMS matches on
`eest_device_id` and updates in place; it only changes a field when EEST's value is non-empty and
differs from what EEST sent last, so manual CAMS edits are kept. Doors carry reader, lock type,
swing, access type, anti-passback and controller type (CAMS's own dropdown values); cameras carry
their login. A sent device deleted here is reported (`POST /assets/removed`) and flagged for
review in CAMS, not deleted. Send to CAMS stays for a manual resend.

**One client list (INT-1).** EEST owns the client record. `clients.cams_client_id` and
`client_sites.cams_zone_id` link each client and site to its CAMS client and zone (CAMS stores
`eest_client_id` and `eest_site_id`). A client created here, a linked client renamed here, and a
site of a linked client created or renamed here are sent to CAMS (`POST /clients`,
`PUT /clients/:id`, `POST /zones`) through `cams_outbox`: queued, retried with backoff, and shown
with any error on Clients › CAMS. CAMS sends clients and zones created there to
`POST /api/integrations/cams/clients` and `POST /api/integrations/cams/sites`. A name the other app
already has is never linked automatically: an admin matches existing clients on Clients › CAMS
(suggested by name or by the projects already sent), which also links same-named sites and zones.
A project's CAMS client is its client's link; `cams_project_clients` keeps a per-project override.
Each device is sent once (`install_devices.cams_sent_at`) unless "Resend all" is ticked; a resend updates it in CAMS.

**CAMS → EEST (CAMS mobile app).** The CAMS server calls the endpoints below on behalf of a tech
using the CAMS mobile app (its Install, My Tasks and More screens).

### Headers (every request)

| Header | Value |
|---|---|
| `X-Integration-Key` | Equal to EEST's `CAMS_INTEGRATION_KEY`. Missing or wrong → `401`. |
| `X-User-Email` | The tech's email, e.g. `shanice@e-techsystemsja.com`. Must be an EEST team member (`TEAM_EMAILS`, default firstname@e-techsystemsja.com); otherwise → `403`. |

If `CAMS_INTEGRATION_KEY` isn't set on EEST, every request gets `503`. The tech always gets the
Tech role's view: no prices and Projects-pipeline projects only. Every change is written to the
project's audit trail as `"<Name> (via CAMS mobile)"` and shows on EEST's Installation page within
15 seconds.

Errors are JSON: `{ "error": "message" }`.

### `GET /api/integrations/cams/jobs`

The tech's installation work: Projects-pipeline projects in the Installation or Commissioning
stage where the tech is the project's assignee or a collaborator, or is assigned to one of its
devices. Grouped project → zone → device. Every device in those projects is included, with
`assignee` so the app can show "mine".

```
200
{
  "tech": { "name": "Shanice", "email": "shanice@e-techsystemsja.com" },
  "projects": [
    {
      "id": "78009f75-d8b3-4b3c-8926-f2216a8c7e5f",
      "name": "Liguanea Plaza CCTV",
      "client": "Test Client Ltd",
      "location": "",
      "stage": "installation",
      "dueDate": null,
      "zones": [
        {
          "id": "10028ebd-0038-4c6d-88b9-fcc7d62bc46a",
          "name": "Lobby",
          "devices": [
            {
              "id": "9ede82b8-d609-46dd-ba39-17c4417e1229",
              "name": "Lobby Cam 1",
              "type": "camera",
              "location": "Lobby",
              "status": "complete",
              "assignee": "Marvin",
              "notes": "Above reception",
              "completedAt": "2026-10-23T23:05:11.201Z",
              "photos": ["/api/files/documents/1792815195719-418243655.jpg?exp=1792819200&sig=LmBL…"],
              "asBuilt": {
                "serialNumber": "ACC123",
                "macAddress": "AA:BB:CC:DD:EE:01",
                "ipAddress": "10.0.0.11",
                "firmware": "11.8",
                "warrantyExpiry": "2029-06-30"
              }
            }
          ]
        }
      ]
    }
  ]
}
```

- `type`: `camera`, `access`, `door`, `nvr`, `server`, `panel`, `power`, `intercom` or `software`.
- `status`: `pending`, `in-progress`, `complete` or `failed`.
- `completedAt`: when the device was last marked complete (null if not complete or not recorded).
- `photos`: signed links relative to EEST's origin (e.g. `https://<eest-api-host>` + the path).
  They work without headers and expire after about an hour; fetch `jobs` again for fresh ones.

### `PATCH /api/integrations/cams/devices/:id`

Update a device in one of the tech's jobs. Send only what changes; inside `asBuilt`, only the
fields sent change and an empty string clears one.

```
PATCH /api/integrations/cams/devices/9ede82b8-d609-46dd-ba39-17c4417e1229
Content-Type: application/json

{
  "status": "complete",
  "notes": "Re-aimed toward the entrance",
  "asBuilt": { "serialNumber": "ACC123", "macAddress": "AA:BB:CC:DD:EE:01", "ipAddress": "10.0.0.11", "firmware": "11.9.1", "warrantyExpiry": "2029-06-30" }
}
```

Response `200`: the updated device, in the same shape as in `jobs`.

- `400`: invalid `status`, `notes` over 2000 characters, MAC not like `AA:BB:CC:DD:EE:FF`,
  invalid IP, or `warrantyExpiry` not `YYYY-MM-DD`.
- `404`: the device doesn't exist or isn't in one of this tech's jobs.

### `POST /api/integrations/cams/devices/:id/photos`

Add an as-installed photo. `multipart/form-data` with one image in the field `file` (up to 50 MB).
Stored the same way as photos added on EEST's Installation page (a project document, linked on the
device).

```
curl -X POST https://<eest-api-host>/api/integrations/cams/devices/9ede82b8-…/photos \
  -H "X-Integration-Key: $CAMS_INTEGRATION_KEY" \
  -H "X-User-Email: shanice@e-techsystemsja.com" \
  -F "file=@lobby-cam-1.jpg;type=image/jpeg"
```

Response `201`: the updated device with the new link in `photos`. `400` if there's no file or it
isn't an image; `404` as for `PATCH`.

### Send to CAMS from the phone

`GET /api/integrations/cams/send-to-cams` → `{ configured, projects: [{ id, ready, linked }] }` for
the tech's jobs: `ready` is how many installed devices Send to CAMS would send, `linked` whether the
project has a CAMS client. `POST /api/integrations/cams/send-to-cams` with `{ "projectId": "…" }`
runs the same send as the Installation page's Send to CAMS button (`400` when the client isn't
linked to CAMS yet).

### Tasks (CAMS mobile app's My Tasks)

The tech's view of Projects-pipeline tasks (live, non-demo projects; private tasks are left out).
Changes go through the same code as EEST's own task routes, so activity, @mention notifications,
maintenance ticks and closing the linked CAMS request all happen as they do in EEST.

- `GET /api/integrations/cams/tasks` → `{ tech: { name, email, role }, team: [names], tasks }`.
  Every task that isn't complete; `mine` marks the tech's own. Each task has `id`, `projectId`,
  `projectName`, `clientName`, `clientCode`, `site`, `title`, `notes`, `status`, `priority`,
  `dueDate`, `dueAt` (only when a time is set), `assignees`, `maintenance`, `checklist`
  (`{ id, text, done }`; a maintenance visit's devices have ids starting `mt:`) and `request`
  (`{ id, code, status }` of the linked CAMS service request, or null).
- `GET /tasks/:id` adds `comments` (`{ id, author, body, createdAt }`) and `attachments`
  (`{ id, name, url, image }`, signed links).
- `PATCH /tasks/:id` with `status` and/or `notes` (the task's description). `complete` on a task
  linked to a CAMS request resolves it in CAMS.
- `PATCH /tasks/:id/checklist/:itemId` with `{ "done": true }`. An `mt:` item marks the device
  serviced.
- `POST /tasks/:id/comments` with `{ "body": "…" }` (@Name mentions notify as in EEST).
- `POST /tasks/:id/photos`: `multipart/form-data`, images in the field `files`.

`404` when the task isn't on a live Projects-pipeline project.

### Stock and Device Library (read-only)

- `GET /api/integrations/cams/stock?location=vehicle|storage|all`: inventory on the tech's vehicle
  (the Technician vehicle location with the tech's name; the default), in the Storage unit, or all
  of it. Each item carries `locationName` ("My vehicle" for the tech's own). No costs.
- `GET /api/integrations/cams/device-library`: the Device Library as the Tech role sees it (no
  prices).

### Service requests (CAMS ↔ support tasks)

CAMS posts every service request to `POST /api/integrations/cams/service-requests` when it's
created, updated or transferred. Only `X-Integration-Key` is checked (no `X-User-Email`). The body
is the CAMS `service_requests` row (`id`, `sr_id`, `client_id`, `client`, `site`, `category`,
`subject`, `body`, `priority`, `status`, `created_by`, `assigned_to`) plus `url`, the CAMS link.
CAMS sends it when `EEST_URL` (or `EEST_API_URL`) and `EEST_INTEGRATION_KEY` (or
`CAMS_INTEGRATION_KEY`) are set on the CAMS server.

- EEST keeps one task per request (`tasks.cams_request_id`) on the client's Support item: its
  latest Support-stage project, or a new `<Client> – Support`. The client is the one whose
  `cams_client_id` matches the request's `client_id`.
- Requests from an unlinked CAMS client wait under Clients → CAMS requests, where an admin links
  the CAMS client to a client. The same page has **Import open CAMS requests**, which pulls every
  open request once (`GET /api/integrations/eest/service-requests` on CAMS).
- A request that's Resolved or Retracted in CAMS completes its task. Other CAMS status changes
  leave the task's status alone.
- Completing the task in EEST closes the request in CAMS: `PUT /api/service-requests/:id` with
  `{ status: "Resolved", append_note: "Closed in Operations Center by <name>: <notes>" }`, through
  `PUT /api/integrations/eest/service-requests/:id` with the shared key. Failures are retried every 5 minutes, and the task shows the sync state.
  Demo tasks never call CAMS.
