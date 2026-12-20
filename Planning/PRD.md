# Product Requirements Document: RFQ Intake Flow

**Project:** Custom RFQ Intake System
**Status:** Approved for Development
**Last Updated:** 2026-06-23

---

## 1. Overview

### 1.1 Problem Statement

Customers currently submit Requests for Quote (RFQs) via an Airtable form embedded in the company WordPress site. This experience is functional but limited: it cannot be customized, does not support reactive UX (autosave, per-file upload progress, partial lead capture), and cannot be extended to support future intake requirements.

The internal ERP (a Remix application backed by Supabase Postgres and Supabase S3-compatible storage) deploys frequently — approximately 10 times per week — with several minutes of downtime per deployment. Tying the public RFQ intake flow to ERP availability would risk losing customer submissions during deployments.

### 1.2 Goals

- Deliver a polished, fully custom RFQ submission experience on the public WordPress site.
- Guarantee that no submitted RFQ is ever silently lost.
- Guarantee that no customer who completes submission ever sees a success state unless a durable receipt has been written.
- Preserve contact records for customers who begin but do not complete an RFQ.
- Decouple the public intake layer from ERP deployment cycles.
- Maintain the existing Airtable form as a hot fallback.

### 1.3 Non-Goals

- Multi-cloud or high-availability infrastructure (this is a single-region deployment).
- Draft resumption after page refresh, tab close, or cross-device return.
- Real-time ERP status syncing back into WordPress (WP final state is `submitted`).
- Customer accounts or authenticated sessions (intake is anonymous).

---

## 2. System Architecture Summary

```
┌─────────────────────────────────────────────────────────┐
│                  Public WordPress Site                   │
│                                                         │
│  ┌──────────────────────────────────────────────────┐  │
│  │           WordPress RFQ Plugin (PHP)              │  │
│  │                                                   │  │
│  │  - Serves React RFQ form via WP REST              │  │
│  │  - Issues session tokens (JWT)                    │  │
│  │  - Generates pre-signed S3 upload URLs            │  │
│  │  - Persists contact records and drafts (WP DB)    │  │
│  │  - Validates manifests and writes receipts        │  │
│  │  - Writes receipt index row (WP DB, status=submitted)│  │
│  │  - Notifies ERP via webhook (best-effort)           │  │
│  └──────────────────────────────────────────────────┘  │
│                          │                              │
│                  WP REST API calls                      │
│                          │                              │
│  ┌──────────────────────────────────────────────────┐  │
│  │     React RFQ Form (TypeScript → bundled JS/CSS)  │  │
│  │  Tailwind-styled UI; served by WP plugin          │  │
│  └──────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────┘
                           │
              Direct browser → S3 uploads
              (pre-signed PUT URLs)
                           │
                           ▼
┌─────────────────────────────────────────────────────────┐
│            Supabase S3-Compatible Storage                │
│                                                         │
│  intake/                                                │
│    {session_id}/                                        │
│      meta/                                              │
│        draft.json      ← autosaved metadata             │
│        manifest.json   ← written on final submit        │
│        receipt.json    ← written after validation       │
│      parts/            ← CAD/STEP/SolidWorks files      │
│      drawings/         ← PDFs, PNGs, JPEGs              │
└─────────────────────────────────────────────────────────┘
                           │
         ┌─────────────────┴─────────────────┐
         │                                   │
  Webhook POST (best-effort)         S3 poll (~5 min)
  WP → ERP on new receipt            ERP import worker
         │                                   │
         └─────────────────┬─────────────────┘
                           ▼
┌─────────────────────────────────────────────────────────┐
│              Internal ERP (Remix + Supabase)            │
│                                                         │
│  - Discovers new receipts via S3 (`receipt.json`)       │
│  - Webhook triggers immediate import when ERP is up     │
│  - Creates official quote record and quote number       │
│  - Copies manifest files to canonical storage           │
│  - Writes Postgres records; deletes intake prefix       │
│  - No reads or writes to WordPress after submit         │
└─────────────────────────────────────────────────────────┘
```

---

## 3. Detailed Requirements

### 3.1 WordPress Plugin

The WordPress plugin is the public RFQ intake API. It must be deployable independently of the ERP on a controlled, infrequent release schedule.

#### 3.1.1 REST Endpoints

All endpoints are namespaced under `/wp-json/rfq/v1/`.

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/health` | None | Health check. Returns `200 OK` with `{ "status": "ok" }` if the plugin is operational and can reach S3 using configured credentials (see 5.2). Returns non-200 if S3 settings are missing or connectivity fails. Used by the React form to decide whether to render the custom form or the Airtable fallback. |
| `POST` | `/sessions` | None | Creates a new intake session. Returns a signed JWT and a `session_id`. |
| `POST` | `/sessions/{session_id}/refresh` | JWT | Issues a new JWT for the same session. Requires a valid (non-expired) current JWT as Bearer token. See [Session token design](#312-session-token-design). |
| `PATCH` | `/sessions/{session_id}/contact` | JWT | Upserts the Step 1 contact record. Must succeed (with required fields) before file uploads are permitted. See [Contact fields](#315-contact-fields). |
| `POST` | `/sessions/{session_id}/upload-urls` | JWT | Requests one or more pre-signed S3 PUT URLs for a specific part. Requires `part_id`, `file_type`, `filename`, and `content_type`. Returns server-generated file keys alongside each URL. Client must use the returned keys verbatim. |
| `PUT` | `/sessions/{session_id}/draft` | JWT | Autosaves the current metadata state. Writes to WP DB; also writes `meta/draft.json` to S3. |
| `POST` | `/sessions/{session_id}/submit` | JWT | Accepts the final manifest. Runs full validation, confirms S3 objects exist, writes `manifest.json` and `receipt.json` to S3, writes the receipt index row to WP DB, notifies ERP via webhook (best-effort), and returns the receipt number. |

#### 3.1.2 Session Token Design

- On `POST /sessions`, generate a cryptographically random UUID v4 as the `session_id`.
- Sign a JWT with the following claims:

```json
{
  "sub": "rfq-session",
  "session_id": "<uuid>",
  "iat": <unix timestamp>,
  "exp": <iat + 3600>
}
```

- Sign with `HS256` using a secret stored in WP options (set at plugin install, not hardcoded).
- JWT expiry is **1 hour** (`exp = iat + 3600`).
- **Refresh:** `POST /sessions/{session_id}/refresh` with the current JWT as `Authorization: Bearer`. Validates signature, expiry, and that `session_id` in the JWT matches the URL. Rejects if the session is already `submitted`. Returns `{ "token": "<new-jwt>" }` with a fresh `iat`/`exp` (another 1 hour). Returns `401` if the JWT is missing, invalid, or expired.
- The React form must silently refresh when the token has **less than 10 minutes** remaining (timer from decoded `exp`). On refresh failure, show an inline warning and pause autosave; allow the user to continue editing; surface errors on upload/submit attempts.
- JWTs are kept in **memory only** in the React application (never `localStorage` or `sessionStorage`).

#### 3.1.3 Database Schema (WordPress MySQL)

**`rfq_sessions` table**

| Column | Type | Notes |
|--------|------|-------|
| `id` | `BIGINT UNSIGNED AUTO_INCREMENT` | PK |
| `session_id` | `CHAR(36)` | UUID, unique index |
| `status` | `ENUM('draft','submitted','abandoned')` | V1 writes `draft` and `submitted`. `abandoned` is reserved for a future explicit abandonment action; do not infer it from tab close or inactivity. Final customer-facing state is `submitted`. ERP import does not change WP rows. |
| `contact_first_name` | `VARCHAR(255)` | Nullable until contact step; required for Step 1 completion |
| `contact_last_name` | `VARCHAR(255)` | Nullable until contact step; required for Step 1 completion |
| `contact_email` | `VARCHAR(255)` | Nullable until contact step; required for Step 1 completion |
| `contact_company` | `VARCHAR(255)` | Optional |
| `contact_phone` | `VARCHAR(15)` | Optional; national significant digits only (no country code prefix) |
| `contact_phone_country_code` | `VARCHAR(4)` | Optional; ITU country calling code when `contact_phone` is set |
| `contact_job_title` | `VARCHAR(255)` | Optional; not collected in V1 UI (schema only) |
| `shipping_postal_code` | `VARCHAR(16)` | Nullable before submit; optional admin-list summary from valid autosave data, required and persisted from final manifest at submit |
| `submitted_part_count` | `INT UNSIGNED` | Nullable until submitted; number of manifest parts at successful submit |
| `receipt_number` | `VARCHAR(64)` | Nullable until submitted |
| `s3_prefix` | `VARCHAR(512)` | `intake/{session_id}/` |
| `created_at` | `DATETIME` | |
| `updated_at` | `DATETIME` | |
| `submitted_at` | `DATETIME` | Nullable |

#### 3.1.4 Receipt Number Format

Receipt numbers must be human-readable and sortable. Format: `RFQ-{YYYYMMDD}-{6-digit zero-padded sequence}`.
Example: `RFQ-20260623-000042`.

Sequence is a daily auto-increment stored in a separate `rfq_receipt_sequences` table keyed by date.

#### 3.1.5 Contact Fields

Contact fields are **mirrored** across the Step 1 contact record (`PATCH /contact`, `rfq_sessions` columns), autosave draft, and final manifest `contact` object. Capture everything the customer provides; downstream systems can filter later.

| Field | Required | Collected in V1 UI | Notes |
|-------|----------|-------------------|-------|
| `first_name` | Yes | Yes | |
| `last_name` | Yes | Yes | |
| `email` | Yes | Yes | |
| `company` | No | Yes | |
| `phone` | No | Yes | National significant digits for the selected country; see [Phone normalization](#315-contact-fields) |
| `phone_country_code` | No | Yes | ITU country calling code (1–4 digits); required when `phone` is set |
| `job_title` | No | No | Nullable in schema/API/manifest only; not collected in V1 UI |

**Phone normalization (international):**

- **UI:** Optional phone field with a country selector (ISO region for formatting) and a tel input formatted as the user types (`libphonenumber-js` on the client). Default country is United States (`+1`).
- **Storage:** Strip formatting before API/manifest persistence. `phone` = national significant digits only (digits, up to 15). `phone_country_code` = ITU calling code as a string when `phone` is set; `null` when `phone` is omitted.
- **Validation:** If `phone` is provided, `phone_country_code` is required and must match `^[0-9]{1,4}$`. Parse `+{phone_country_code}{phone}` with libphonenumber and reject unless `isValidNumber()` passes. Same rules on client (before API) and server (`giggsey/libphonenumber-for-php`).

**`PATCH /sessions/{session_id}/contact` body:**

```json
{
  "first_name": "Jane",
  "last_name": "Smith",
  "email": "jane@example.com",
  "company": "Acme Corp",
  "phone": "2025550105",
  "phone_country_code": "1",
  "job_title": null
}
```

Server validation: trim leading/trailing whitespace from `first_name`, `last_name`, `email`, `company`, `phone`, and `job_title` before validation/storage. Do not title-case names or lowercase email. After trimming, blank optional `company` and `job_title` values are stored as `null`. Blank phone is stored as `phone = null` and `phone_country_code = null`. Reject with field-level errors if `first_name`, `last_name`, or `email` is missing or invalid. `email` must pass standard format validation (single `@`, valid domain with TLD, no whitespace — use PHP `filter_var(FILTER_VALIDATE_EMAIL)` or equivalent). No MX lookup or disposable-domain blocking in V1. `company` and `job_title` are optional; omit or send `null`. If `phone` is provided, require `phone_country_code` and validate the combined number with libphonenumber; normalize stored `phone` and `phone_country_code` from the parsed result. If `phone` is null/omitted, `phone_country_code` must be null.

**Manifest `contact` object** uses the same shape and values as the Step 1 contact record at submit time.

#### 3.1.6 ERP Import Webhook (WordPress → ERP)

After a successful submit (receipt written to S3 and WP DB), the plugin may send a **best-effort** webhook to the ERP. This is not on the customer critical path.

- **Configuration:** ERP webhook URL and shared secret are set in the WordPress admin plugin settings (see 5.2). WordPress is managed hosting — settings are **not** read from server environment variables.
- **If webhook URL is blank:** Skip the webhook entirely. Import relies on the ERP S3 poll worker only. Use this for local/plugin testing or when pairing a WP staging site with no ERP endpoint yet.
- **Method:** `POST` to the configured ERP import webhook URL.
- **When:** After steps 5–8 of submit succeed, before or after the receipt number is returned to the client. Webhook failure must **never** fail the customer's submit response.
- **Payload:**

```json
{
  "receipt_number": "RFQ-20260623-000042",
  "session_id": "550e8400-e29b-41d4-a716-446655440000",
  "receipt_key": "intake/{session_id}/meta/receipt.json"
}
```

- **Authentication:** `X-RFQ-Signature` header — HMAC-SHA256 of the raw JSON body using the shared secret from plugin settings (must match the secret configured on the target ERP environment). Reject unsigned or invalid requests on the ERP side.
- **ERP behavior:** If online, process the receipt immediately (same sequence as 3.5.2). If offline or the request fails, no action required on the WordPress side — the ERP scheduled worker picks it up from S3.
- **V1:** Fire-and-forget single POST. No retry queue in WordPress.

WordPress has **no other communication with the ERP** after submit. The ERP does not read or write the WordPress database.

#### 3.1.7 Material Catalog

Materials are **suggestions, not constraints**. The manifest always stores the customer's final material string.

**Default catalog:** Shipped with the plugin as JSON (e.g. `materials/default.json`). Each entry:

| Field | Purpose |
|-------|---------|
| `id` | Stable key for admin overrides |
| `label` | Display name (e.g. `1018 Steel`, `6061-T6 Aluminum`) |
| `aliases` | Optional match strings for type-ahead (e.g. `1018`, `1018 steel`) |
| `show_in_dropdown` | If true, include in the simple dropdown; if false, type-ahead only |
| `group` | Optional tree level 1 for guided selection (`Steels`, `Non-Ferrous`, `Exotics`, `Plastics`) |
| `type` | Optional tree level 2 within the group (e.g. `Aluminum`, `Delrin / Acetal`) |
| `guidance` | Optional short plain-language typical-use note shown after the material is picked |
| `material_cost` | Optional relative raw-material cost, integer 1 (lower) to 5 (higher), shown as `$`–`$$$$$` |
| `machining_cost` | Optional relative machining cost, integer 1 (lower) to 5 (higher), shown as `$`–`$$$$$` |
| `finishes` | Optional list of finishes offered for this material |
| `colors` | Optional list of stock colors offered for this material (some plastics) |

**Effective catalog:** At form load, the plugin merges defaults with admin overrides (see 5.2) and passes the result to the React form (e.g. via localized script config). Disabled entries are omitted. Renamed entries use the admin label. Admin-added entries are appended.

**Admin overrides (WP admin):** After install, operators can without redeploying:
- Add new material entries
- Disable entries (hidden from dropdown and type-ahead)
- Rename entries (change `label`; `id` stays stable for overrides)

Do not fetch materials from the ERP in V1.

**Example default entries (illustrative):** 1018 Steel, 6061 Aluminum, 7075 Aluminum, 304 Stainless — exact list lives in shipped JSON.

#### 3.1.8 WordPress Intake Admin List

The plugin must provide a simple read-only WordPress admin page showing intake database rows for contact visibility and submission logging. This is the only V1 UI for contact records from quote attempts that do not become submitted RFQs; there is no ERP or CRM lead sync in V1, and this list is not a CRM workflow.

Every `rfq_sessions` row must appear in the list. Do not hide incomplete, empty, or suspected bot/session-spam rows in V1.

The list should include these columns:

- Name (`first_name` + `last_name` displayed as one column).
- Company name.
- Email.
- Phone number, displayed as `+1 (555) 555-0100` when the stored country code is `1` and the national number is 10 digits; otherwise `+{code} {national}`.
- Shipping postal code / ZIP code when captured.
- Created date (`created_at`).
- Status, displayed as the raw `rfq_sessions.status` database value (`draft`, `submitted`, or future `abandoned`).
- Number of parts submitted, shown only for completed RFQs; blank otherwise.

Data source rules:

- Contact columns come from the Step 1 contact fields on `rfq_sessions`.
- Name combines stored first and last name for display; contact values otherwise display as stored.
- Email is displayed exactly as stored in the database. Any trimming or normalization happens before persistence, not in the admin list renderer.
- Created date displays date and time in the configured WordPress site timezone.
- Missing values render as empty cells, not placeholder text.
- Postal code is not part of Step 1 contact capture. It is stored on `rfq_sessions.shipping_postal_code` only when a valid value is available from autosave, and it is required/persisted from the final manifest at submit.
- Part count is stored on `rfq_sessions.submitted_part_count` during successful submit from the manifest `parts` array length.
- Status is displayed directly from `rfq_sessions.status`; do not derive separate admin labels for completed-contact attempts or session starts in V1.
- Do not show uploaded file keys or direct S3 object links.

V1 admin list behavior:

- Read-only; operators cannot edit intake rows from this screen.
- Administrators (`manage_options`) can view the list and delete sessions. The plugin also registers an **RFQ Intake Viewer** role for staff who only need the list (see `docs/adr/0004-intake-viewer-role.md`):
  - Capabilities: `read` plus `rfq_view_intake_sessions`. Delete requires `rfq_delete_intake_sessions`, which only administrators get (mapped at runtime to the effective `manage_options` check), so viewers never see the Actions column.
  - Lockdown applies when the viewer role is the user's only role; adding it to another role grants list access without removing that role's access. Single-site only.
  - Viewers cannot open Settings, the Dashboard, their profile, or any other wp-admin screen; every other admin URL redirects to the Intake Sessions list, and login lands there.
  - Viewers cannot edit their own account (profile screen, REST user updates, application passwords, admin color scheme).
  - Viewers do see the orphaned-manifest admin notice.
  - The role is created on activation and on the first request after an update, and removed when the plugin is deleted.
- Sort by `created_at DESC` so back-to-back intake starts remain in creation order. Do not use `updated_at` for default ordering.
- Paginate the list using WordPress admin conventions. Default page size is 25 rows; operators may choose 50 or 75 rows per page.
- No filtering in V1.
- Do not show ERP import status; WordPress final customer-facing state remains `submitted`.
- Do not implement CSV export in V1. See `Planning/FUTURE.md`.

#### 3.1.9 In-app Plugin Updates

The plugin must discover stable Plugin Releases from the public GitHub
repository `SubtractManufacturing/wp-rfq-plugin` and offer a standard
WordPress **Update now** action.

- Use the bundled Plugin Update Checker library. Update checks require no
  GitHub token and must not add a plugin setting or expose credentials.
- Only published, non-prerelease GitHub Releases are eligible. The release tag,
  plugin `Version:` header, and package filename version must agree.
- The install URL must select the attached
  `rfq-intake-<version>.zip` Plugin Package. Never install or fall back to a
  GitHub-generated source archive.
- If GitHub is unavailable or the exact package asset is missing, the installed
  plugin keeps running and no update is offered.
- Check at the normal WordPress/Plugin Update Checker cadence (approximately
  every 12 hours) and honor Dashboard → Updates → Check again.
- Installation is manual only. The plugin must reject automatic updates for
  itself and replace the Plugins-screen auto-update control with a
  “Manual updates only” indication. Administrators with the standard
  `update_plugins` capability can still use **Update now**.
- GitHub release notes provide the version-details text. No update website,
  license server, telemetry endpoint, or WordPress.org listing is required.
- The first Plugin Package containing the updater is a manual bootstrap
  install. Earlier installations cannot discover it.

Published Plugin Packages are immutable and retained indefinitely. A defective
release is corrected with a higher patch release, never by replacing or
deleting an existing package.

Plugin Updates must preserve active RFQ attempts. Each backend release remains
compatible with the immediately previous shipped frontend/API contract.

WordPress does not run plugin activation hooks during an update. On normal
startup, the plugin must compare a stored schema version with the code's target
schema version and run idempotent, additive-only migrations under a lock.
Record the target version only after success. A failed migration logs a
non-secret error, shows an administrator notice, and makes `GET /health`
unavailable so customers receive the Airtable fallback.

---

### 3.2 React RFQ Form

The form is a **TypeScript** React application (`.tsx` source), built with Vite into a single JS + CSS bundle and served by the WordPress plugin as enqueued scripts. There are no plain JavaScript source files in the form codebase.

**Frontend stack:**

| Layer | Choice | Notes |
|-------|--------|-------|
| Language | TypeScript | Strict typing for manifest, API responses, and multi-step form state |
| UI | React 18 | Multi-step form, in-memory session state |
| Build | Vite | Output to plugin `build/` (e.g. `rfq-form.js`, `rfq-form.css`) |
| Styling | **Tailwind CSS** | All form UI styling — layout, typography, spacing, colors, responsive behavior |

**Styling rules:**

- Use **Tailwind utility classes** for all customer-facing form UI (steps, inputs, buttons, errors, progress, success screen).
- Do **not** add separate CSS modules, styled-components, Sass/Less files, or hand-written component stylesheets.
- A single entry stylesheet (e.g. `index.css` with `@tailwind` directives) is allowed for Tailwind base/components/utilities and minimal WordPress theme isolation (e.g. scoped reset on `#rfq-form-root`).
- Inline SVG icons (e.g. success checkmark) may live in TSX; their size and color use Tailwind classes on the SVG or wrapper.

**Embedding:** Register shortcode **`[rfq_form]`**. Output a single mount point (e.g. `<div id="rfq-form-root"></div>`). Enqueue the built bundle only on pages where the shortcode is present.

#### 3.2.1 Startup and Fallback Logic

On page load, the form must:

1. Call `GET /wp-json/rfq/v1/health` with a **10-second timeout**. The health check performs a live S3 round trip, which can take several seconds on a cold start. While it is in flight, show a loading indicator ("Loading quote form...").
2. If the response is `200 OK`, render the custom React RFQ form.
3. If the response is non-200 or the request times out, render the Airtable embed iframe (existing embed code, stored as a plugin setting).

This check runs once on mount. There is no polling after the form has loaded.

#### 3.2.2 Multi-Step Form Flow

The form is divided into the following steps. Customers cannot proceed past Step 2 until Step 1 is complete. All other steps can be navigated freely once a session exists.

Every step after Step 1 has a **Back** button that returns to the previous step without losing any entered data or uploads. Each step change also adds a browser history entry (same page URL), so the browser Back and Forward buttons move between steps instead of leaving the page. Back or Forward to a step that is no longer reachable (for example, after removing every part) is ignored.

**Step 0 — Health check (background, not visible to user)**
- On form mount, call `GET /health` once. If healthy, render the form; otherwise show the Airtable fallback embed.
- Do **not** call `POST /sessions` on mount. Session creation is deferred until Step 1 completes (see below).

**Step 1 — Contact Information**
- Fields: First name (required), Last name (required), Email (required, `type="email"` with standard format validation), Company name (optional), Phone (optional — country selector + formatted tel input; validated with libphonenumber).
- Phone UI: country `<select>` (default United States) plus tel input formatted as the user types. On API write, send normalized national digits in `phone` and ITU calling code in `phone_country_code`.
- Do not render a job title field in V1. The API and DB accept `job_title`; always send `null` from the client.
- When the customer clicks **Continue to uploads** (Step 1 advance): validate required fields and optional phone; call `POST /sessions`; store JWT; then call `PATCH /sessions/{session_id}/contact` with all current contact values. Do not PATCH contact on email blur.
- Step 1 is complete when required fields are present, session creation succeeds, and the contact write succeeds. Optional fields are included when provided.
- This write must succeed before the user can advance to Step 2. Show an inline error and a retry button if session creation or contact PATCH fails; do not silently drop the data.
- After a successful contact write, begin the JWT refresh timer and enable autosave for later steps.
- A successful contact write preserves a record that the customer entered contact information while starting a quote attempt. If they later submit successfully, the manifest/receipt and eventual ERP Quote supersede this incomplete-attempt record.

**Step 2 — File Uploads (part-scoped)**

Uploads are organized **per part row**, not in a shared pool. Each part row owns its files from selection through submit.

- Step 2 opens with a single drop zone ("Upload part files": drag and drop or **Select files**, multi-select). Every file the customer selects or drops becomes its own part row, so a whole batch of parts can be added at once. Afterward a compact drop zone (**Add more parts**) stays below the list for further batches. The client assigns a `part_id` (UUID v4) per row; this ID is stable for the lifetime of the row in the session.
- Each part row contains:
  - One part file (STEP, SolidWorks `.sldprt`, `.sldasm`, `.x_t`, `.iges`, `.stl`, or other CAD formats). **Required** before the row counts toward Step 2 completion.
  - Zero or more drawing/supporting files (PDF, PNG, JPEG), added per row from the list **after** the part batch is selected. **Optional**; drawings belong to the part row they are added under.
- Uploads run with limited concurrency (3 at a time); remaining files show as waiting. **Continue** stays disabled while any upload is in progress or any part file has failed (retry or remove it).
- Step 3 metadata is collected for the **same part rows** (matched by `part_id`). Step 3 does not reassign files between parts.
- Per-file upload flow:
  1. Customer selects a file within a part row.
  2. React calls `POST /sessions/{session_id}/upload-urls` with `{ part_id, file_type: "part"|"drawing", filename, content_type }`.
  3. Plugin returns `{ upload_url, file_key }` where `file_key` is under `intake/{session_id}/parts/` or `.../drawings/` depending on `file_type`.
  4. React uploads directly to S3 using the returned `upload_url` via `PUT` fetch.
  5. On successful upload (HTTP 200 from S3), React marks the file as confirmed in that part row's local state and stores the returned `file_key`.
  6. Upload progress is shown per file. Failed uploads show an inline retry button.
- Customers cannot advance to Step 3 until at least one part row has a confirmed uploaded part file.
- **Part count limit:** Maximum **20 part rows** per RFQ (soft cap). When the limit is reached, disable **Add more parts** (files beyond the cap in a batch are skipped with a message) and show helper text directing the customer to email larger RFQs to the international RFQ email (see 5.2). Enforce the same limit server-side on submit.
- **Implementation:** Define the limit as a single named constant in plugin code (e.g. `RFQ_MAX_PARTS = 20`) referenced by both React config and submit validation — not magic numbers scattered in the codebase. Not editable in WP admin in V1; structure so a future admin setting can override the constant.
- Customers may **remove a part row** or **replace files** in the UI at any time before submit. This updates client state only — it does **not** delete objects from S3.
- The **manifest** is the authoritative list of files for the RFQ. Extra objects in the session's S3 prefix (from removed rows, replaced files, or duplicate uploads) are ignored at submit.
- Replacing a part file or adding/removing drawing files in a row issues new upload-url requests as needed; keys stay scoped to that row's `part_id` in client state until submit.
- File size limits (validated by the client before upload and by WordPress at submit using S3 object metadata where available):
  - Part files: 500 MB max.
  - Drawing/supporting files: 50 MB max.
- Accepted MIME types (validated by the client before upload, signed into the presigned PUT request where supported, and checked again at submit using available object metadata):
  - Part files: `application/octet-stream` (CAD files have no standard MIME type; accept any).
  - Drawings: `application/pdf`, `image/png`, `image/jpeg`.

**Step 3 — Part Metadata**

For each part row from Step 2 (same `part_id`), collect:

- Quantity (integer, required, minimum **1**; no maximum — large production quantities are valid).
- **Material** (required, non-empty) — guided selection, always stored as a free-text string in the manifest:
  - **Guided tree** — the customer picks a material group (Steels, Non-Ferrous, Exotics, Plastics, Other), then a type within it (e.g. Aluminum, Red metals, Delrin / Acetal), then an alloy/grade. Only the next step is shown. After a grade is picked, its typical-use guidance and relative material and machining cost (`$`–`$$$$$`) are shown.
  - **Search shortcut** — a type-ahead field matches the effective material catalog (label, aliases, group, and type) and jumps straight to that alloy/grade. Example: typing `1018` suggests and can select `1018 Steel`.
  - **Finish** — after a catalog material is picked, the finishes that apply to that material are offered (defaulting to `As-machined` when available). Finishes that need a color (e.g. anodize, powder coat) show an optional finish-color field; `Other: specify` requires a free-text finish specification. Stored as optional manifest fields `finish`, `finish_color`, and `finish_specification` alongside the material string.
  - **Plastic color** — catalog plastics that offer stock colors show a color choice with a `No preference` default; a plastic that comes in a single stock color shows only that color. Stored as the optional manifest field `plastic_color`.
  - **Custom entry** — via `Other`, the user may describe any material (exotic alloy, customer-supplied material, or "not sure") and submit that string. Never block submit for a material not in the catalog.
  - **Same material for all parts** — when a part has a complete material/finish selection and the RFQ has more than one part, the customer can apply it to every part in one click.
  - Catalog source: see [Material catalog](#317-material-catalog). Flat admin-added entries without tree fields remain searchable and pickable under `More materials`.
- **Global Tolerance** (required) — shown only once a material is completely selected. For catalog materials, a dropdown shows inch values that adjust to the material category (Economy / Standard / Tight). Metal: Economy ±0.010", Standard ±0.005", Tight ±0.003". Plastic: Economy ±0.020", Standard ±0.010", Tight ±0.005". The v2 manifest sends the **actual tolerance string** (e.g. `+/- 0.005"`) in `tolerance`, never the tier label, so the ERP imports it verbatim; `tolerance_detail` is always `null` in v2. Choosing Custom in the dropdown, or picking a custom (non-catalog) material, shows one freeform tolerance field. A ± symbol sits in front of it while it is empty or holds a bare amount, and disappears once the customer types a sign, slash, or words; nothing they type is stripped or rejected, and only an empty field (or one with signs only) blocks Continue. The client reads: one amount (`0.005`, `±0.1 mm`, `5 thou`) → `+/- 0.005"`; different plus and minus values (`+0.001/-0.010`, either order, `/` `,` or space between) → `+0.001" / -0.010"`; a unit typed in the text (", in, mm, thou/mil, µm) wins over the inches/millimeters dropdown, which locks to it; numbers are converted to inches without showing the conversion. Anything else is sent verbatim as `tolerance` (with ` (in)`/` (mm)` appended when it is only numbers and no unit). A helper line under the field says how the entry was read, and a non-blocking note flags likely mistakes (zero, a very loose value such as `5"`, commas, a single signed value). (v1 sent tier labels such as `standard`/`precision`/`custom`, with the detail in `tolerance_detail`.)
- Notes (multi-line text, optional).
- Target unit price (optional) — customer's target price **per part** in **USD**. Positive number, up to 2 decimal places; stored in manifest as a number or `null`. Display with helper text that this is optional and helps you understand their budget. Reject negative values and non-numeric input on submit. Shown inside a collapsed **More details** section below Notes (auto-expanded when a value is already set).

**Step 4 — Global RFQ Metadata**

V1 online intake assumes **shipping within the US and Canada only**.

- **International notice (visible on the form):** Display helper text that orders outside North America should be emailed to the address configured in plugin settings (see 5.2). Show this on Step 4 (and optionally near the top of the form). The email address must be rendered from settings — not hardcoded.
- **Required delivery date** (date picker) — the customer's requested need-by date for quoting purposes, not a contractual commitment. Must be **today or later** (validate on client and server; use UTC for server-side date comparison). No maximum date.
- **Lead time preference** (dropdown, required) — how the customer wants timing prioritized relative to that date. Stored in manifest as lowercase enum (see below). UI labels may be friendlier.

| Manifest value | UI label | Meaning |
|----------------|----------|---------|
| `standard` | Standard | Normal shop lead time |
| `target_date` | Meet Target Date | Plan to the target date captured on the form |
| `expedited` | Expedited | Faster than standard if feasible |
| `economy` | Economy | Prefer lower cost; longer lead time acceptable |

Server validation: `global.lead_time_preference` must be one of the values above.
- **Shipping postal code** (single field, required) — US ZIP (5 or 9 digit) or Canadian postal code (`A1A 1A1`). No country/state/city fields in V1.
- **Reference number** (optional free text) — a customer-chosen reference to print on quotes and other documents. This is not a purchase order. Stored as `global.reference_number` (string or `null`). Shown inside a collapsed **More details** section below Additional notes (auto-expanded when a value is already set). v1 and v2 manifests used `global.po_number` for a purchase order number; v3 does not send that field.
- **Treat as NDA** (checkbox, optional, default unchecked):
  - **Label / description:** *Treat as NDA — These parts will be completely excluded from posting on social media or being used in any marketing materials.*
  - **When checked:** Set `global.nda_required: true` in the manifest. Show an inline notice below the checkbox: *If you require a formal NDA signed by both parties before sharing any IP, please email {{sales_contact_email}}.* The email address comes from plugin settings (see 5.2). Display only — the plugin does not send email or generate NDA documents.
  - **When unchecked:** `nda_required: false`.
  - **Intent:** This flag tells internal teams to handle the quote with marketing restrictions. It is **not** a request to receive a countersigned NDA through the online form. Customers who need a formal NDA before sharing files should contact sales directly — they may do so without completing an RFQ upload.
- Additional notes (multi-line text, optional).

**Step 5 — Review and Submit**
- Summary of all contact info, files, per-part metadata, and global metadata.
- Customer can navigate back to any step to edit.
- A "Submit RFQ" button triggers the final submit flow (see 3.2.3).

#### 3.2.3 Final Submit Flow

1. React collects the full manifest:

```json
{
  "manifest_version": 3,
  "session_id": "...",
  "contact": {
    "first_name": "Jane",
    "last_name": "Smith",
    "email": "jane@example.com",
    "company": "Acme Corp",
    "phone": "5555550100",
    "phone_country_code": "1",
    "job_title": null
  },
  "parts": [
    {
      "part_id": "550e8400-e29b-41d4-a716-446655440000",
      "part_file_key": "intake/{session_id}/parts/{file_id}_{filename}",
      "drawing_file_keys": ["intake/{session_id}/drawings/{file_id}_{filename}"],
      "material": "...",
      "finish": "Anodize Type II",
      "finish_color": "Black",
      "finish_specification": null,
      "plastic_color": null,
      "tolerance": "+/- 0.005\"",
      "tolerance_detail": null,
      "quantity": 10,
      "target_unit_price": 12.50,
      "notes": "..."
    }
  ],
  "global": {
    "required_delivery_date": "2026-08-01",
    "lead_time_preference": "standard",
    "shipping_destination": {
      "postal_code": "90210"
    },
    "reference_number": null,
    "nda_required": false,
    "notes": "..."
  }
}
```

**Manifest versioning:** `manifest_version` is always the first field. A manifest without it is **v1 (legacy)**. The current version is **3**. v2 adds the per-part finish/color fields and sends `tolerance` as the actual tolerance string, e.g. `+/- 0.005"`, instead of a tier label. v3 replaces `global.po_number` with `global.reference_number`, a customer reference for quotes and other documents rather than a purchase order. **Any change to the manifest's shape or to the meaning/format of an existing field must bump `manifest_version`** and follow [ADR 0003](../docs/adr/0003-manifest-versioning.md): bump the version constant, document the new version there, and keep the WordPress validator and ERP importer accepting every older version.

2. React sends this manifest to `POST /sessions/{session_id}/submit`.
3. If the request succeeds and returns a `receipt_number`, React shows the [success screen](#326-success-screen). **This is the only condition under which a success screen is shown.**
4. If the request fails (network error, non-200 response), React shows an error state with:
   - An explanation that the submission failed but their work is saved.
   - A **Retry Submission** button. The retry re-sends the same manifest; uploaded files are already in S3 and do not need to be re-uploaded.
   - A suggestion to try again in a few minutes if retries continue to fail.
5. React must **never clear uploaded file state or form data on a submit failure.**

#### 3.2.4 Autosave Behavior

- Autosave fires on:
  - 30 seconds of user inactivity (debounced from last keypress/interaction).
  - Tab/step navigation (when the user moves between steps).
- Autosave calls `PUT /sessions/{session_id}/draft` with the current metadata state (excluding file blobs). Writes go to the WP DB and `meta/draft.json` in S3 for operations recovery only — not for customer-facing resume.
- Autosave is fire-and-forget from the UX perspective. Failures are silently retried once; if the second attempt fails, a subtle "Draft not saved" indicator appears but does not block the user.

#### 3.2.5 Page Refresh

- A full page reload **invalidates the current intake session**. On load, the form runs the health check only and the customer starts from Step 1 with empty local state. The next `POST /sessions` happens when they complete Step 1 and click **Continue to uploads**.
- Do not persist form state, `session_id`, or JWT in `localStorage` or `sessionStorage`.
- Uploaded files under the previous session's S3 prefix are not recoverable in the new session. Orphan prefixes are cleaned up per lifecycle rules (see 3.3.3).
- If the customer completed Step 1 before refreshing, their contact info remains captured on the old `draft` session row in WP DB.
- From the moment the intake session is created (first **Continue to uploads**) until a receipt is shown, including while the customer edits contact fields afterward, the form registers a `beforeunload` handler, so refresh, tab close, or navigating away (including browser Back from Step 1) first shows the browser's native "Leave site?" confirmation. Browsers do not allow custom wording in this prompt.

#### 3.2.6 Success Screen

Shown only after submit returns a `receipt_number`. Replace the form with a simple confirmation view — no modal.

**Layout (top to bottom):**

1. **Success icon** — custom inline SVG, centered, visually prominent (e.g. checkmark, document, or brand-appropriate illustration). Bundled with the plugin.
2. **Primary heading** — e.g. *Thank you for submitting your quote request.*
3. **Supporting copy** — e.g. *Our team is reviewing your files. We'll send your quote to:* Keep tone professional and plain; do not promise a specific turnaround time.
4. **Entered email address** — the contact email the customer typed in Step 1, shown prominently under the supporting copy so they can spot a typo. When the plugin's sales contact email is configured, a short "Wrong address?" line links to it (mailto) and asks them to include the reference number.
5. **Start a new quote request button** — returns the customer to Step 1 for another RFQ. It discards the submitted session, parts, uploads, RFQ details, and the export-control acknowledgement, but **keeps the contact fields pre-filled** so the customer only confirms them and clicks **Continue to uploads** (which creates a new session and re-saves contact info). Nothing is persisted in `localStorage`/`sessionStorage`.
6. **Reference line (footer of the view)** — `Ref: {receipt_number}` in **low visual hierarchy** (e.g. Tailwind `text-sm text-gray-500 font-normal`). Copyable is a plus but not required.

**V1 exclusions:** No manifest summary, no PDF, no "confirmation email sent" claim (customer email on receipt is not implemented in V1). No other call-to-action buttons.

**Note:** V1 does not send automated email to the customer; the supporting copy sets the business expectation that follow-up happens by email. Fulfillment may be manual until a notification feature ships.

---

### 3.3 S3 Storage Design

#### 3.3.0 Bucket Access

The intake bucket (or `intake/` prefix) is **private**. No public read or list bucket policies. Objects are accessible only via:

- Pre-signed PUT URLs issued to the browser (upload)
- Server-side credentials on WordPress (HeadObject, PutObject for meta files)
- Server-side credentials on the ERP (import read, prefix delete)

Unguessable keys alone are not sufficient — bucket policy must deny anonymous access. Direct object URLs without a valid signature return 403.

#### 3.3.1 Key Structure

```
intake/
  {session_id}/
    meta/
      draft.json
      manifest.json
      receipt.json
    parts/
      {file_id}_{sanitized_original_filename}
    drawings/
      {file_id}_{sanitized_original_filename}
```

- `file_id` is a UUID v4 generated server-side by the WordPress plugin at URL-generation time.
- `sanitized_original_filename` is the client-provided filename with non-alphanumeric characters (except `.` and `-`) replaced with `_`, truncated to 100 characters.
- **Keys are always generated server-side.** The client never supplies a key; it only receives and uses the key returned alongside the pre-signed URL.

#### 3.3.2 Pre-Signed URL Constraints

The browser uploads with **pre-signed PUT URLs**, not browser POST policies. Size and content-type enforcement is layered because PUT URL support varies across S3-compatible providers.

- URL expiry: **30 minutes** from issuance.
- Each URL authorizes a **PUT** to one specific server-generated key only. The plugin never issues pre-signed DELETE, GET, or LIST URLs to the browser.
- The signed request must bind the exact key and expected `Content-Type` header for the requested file category where the provider supports signed header enforcement.
- The client validates file category and size before requesting an upload URL and before uploading.
- On final submit, WordPress validates every manifest key with S3 metadata (`HeadObject` or equivalent): object exists, size is within the file-category limit, and available content-type metadata matches the declared file category.
- The M2 S3 validation spike in `Planning/TESTING.md` determines the exact Supabase-compatible behavior for PUT header enforcement, size visibility, CORS, and path-style endpoint requirements before those assumptions become implementation facts.

#### 3.3.3 Lifecycle Rules

Apply the following S3 lifecycle rules to the `intake/` prefix:

| Rule | Condition | Action |
|------|-----------|--------|
| Expire unconfirmed sessions | Session prefix under `intake/` with no `receipt.json`, older than 30 days | Delete entire prefix |
| Post-import intake cleanup | Handled at ERP quote creation (see 3.5.2), not by bucket lifecycle | — |

Note: The 30-day rule requires a weekly cron job (ERP or ops) to LIST the `intake/` prefix and delete session prefixes older than 30 days with no `receipt.json`. S3 lifecycle rules alone cannot detect absent sibling objects.

---

### 3.4 Final Submit Server-Side Validation

When `POST /sessions/{session_id}/submit` is called, the WordPress plugin must execute the following sequence. Any failure at any step returns an error to the client and does not advance to the next step.

1. **Validate JWT.** Verify signature, expiry, and that `session_id` in the JWT matches the URL parameter.
2. **Validate session state.** Check the WP DB `rfq_sessions` row. If `status` is already `submitted`, return the existing `receipt_number` (idempotent re-submission is safe).
3. **Validate manifest fields.** Check all required fields are present and valid. Return field-level errors if not. `contact.email` must pass the same standard email validation as `PATCH /contact`. If `contact.phone` is set, `contact.phone_country_code` must be present and the combined number must pass the same libphonenumber validation as `PATCH /contact`. If `contact.phone` is null, `phone_country_code` must be null. `parts` array length must be ≥ 1 and ≤ `RFQ_MAX_PARTS` (20 in V1). Each part `material` must be a non-empty string. Each entry in `parts` must include a unique `part_id`, a `part_file_key`, and valid metadata; `drawing_file_keys` must be an array (empty allowed). Each part `quantity` must be an integer ≥ 1. If `manifest_version` is present it must be `1`, `2`, or `3` (absent means v1). In v3, `global.reference_number` is an optional string or `null` (a customer reference for quotes and other documents, not a purchase order); v1 and v2 use optional `global.po_number` instead. In v2, each part `tolerance` must be a non-empty actual-tolerance string (e.g. `+/- 0.005"`); in v1, each part `tolerance` must be `economy`, `standard`, `tight`, `precision` (legacy), or `custom`, and if it is `custom`, `tolerance_detail` is required (non-empty string). `target_unit_price`, if present, must be a number ≥ 0 with at most 2 decimal places; omit or `null` if not provided. `global.lead_time_preference` must be one of: `standard`, `target_date`, `expedited`, `economy`. `global.nda_required` must be a boolean. `global.shipping_destination.postal_code` is required and must match US ZIP or Canadian postal code format. `global.required_delivery_date` is required when `lead_time_preference` is `target_date` (ISO date, not before today UTC); otherwise omit or `null`.
4. **Confirm S3 objects exist and match declared constraints.** For every `part_file_key` and `drawing_file_key` declared in the manifest, call S3 `HeadObject` or equivalent metadata lookup. If any declared key is missing, returns an error, exceeds the file-category size limit, or has available content-type metadata that conflicts with the declared file category, abort and return an error identifying which files failed validation. Objects in the session prefix that are **not** listed in the manifest are not validated and are not an error — they are ignored until ERP import cleanup.
5. **Write `manifest.json` to S3** at `intake/{session_id}/meta/manifest.json`.
6. **Generate receipt number** using the daily sequence.
7. **Write `receipt.json` to S3** at `intake/{session_id}/meta/receipt.json`:

```json
{
  "receipt_number": "RFQ-20260623-000042",
  "session_id": "...",
  "submitted_at": "2026-06-23T14:30:00Z",
  "manifest_key": "intake/{session_id}/meta/manifest.json"
}
```

8. **Write receipt index row** to `rfq_sessions` WP DB table: set `status = 'submitted'`, `receipt_number`, `submitted_at`.
9. **Notify ERP (best-effort).** If an ERP webhook URL is configured (see 3.1.6, 5.2), POST the import webhook. If the URL is blank, skip. Failure is logged; does not roll back the receipt or change the client response.
10. **Return receipt number** to the client.

**Failure handling for steps 5–8:** If step 7 or 8 fails after step 5 has succeeded, the system is in a partially-written state. The ERP import worker must treat any `manifest.json` without a corresponding `receipt.json` as incomplete and skip it. A WP admin cron job should alert on sessions where a `manifest.json` exists without a `receipt.json` after more than 15 minutes, so the operations team can investigate.

---

### 3.5 ERP Import

Import is **owned entirely by the ERP**. WordPress stops at `status = 'submitted'`. The ERP discovers work from S3 and does not read or write WordPress.

#### 3.5.1 Import Triggers

Two paths feed the same import logic:

| Trigger | When | Role |
|---------|------|------|
| **Webhook** | WP POST on new receipt (3.1.6) | Fast path when ERP is online |
| **S3 poll worker** | Scheduled, approximately every 5 minutes | Reliable fallback; catches missed webhooks and ERP downtime |

**S3 poll:** List or scan the `intake/` prefix for `meta/receipt.json` objects. For each receipt, read `receipt_number` and check ERP Postgres for an existing quote with `source_receipt_number`. Import those not yet processed.

The webhook and the poll worker must be **idempotent** — either may attempt the same receipt; only one quote is created.

#### 3.5.2 Import Sequence

For each unprocessed receipt:

1. Read `receipt.json` from S3 to get the `manifest_key`.
2. Read `manifest.json` from S3.
3. Create the official quote record in Supabase Postgres with a new quote number (`source_receipt_number` = receipt number from step 1).
4. Copy **only** the S3 objects referenced in the manifest (`part_file_key` and each entry in `drawing_file_keys` for every part) to the canonical quote storage location (e.g., `quotes/{quote_number}/`). Do not bulk-copy the entire intake prefix.
5. Write all part, metadata, and contact records to Postgres.
6. Delete the entire `intake/{session_id}/` prefix in S3 (manifest, receipt, draft meta, referenced files, and any unreferenced upload orphans). Run this only after steps 4–5 succeed. Failed imports must not delete the prefix.

#### 3.5.3 Import Idempotency

Before creating a quote record, check whether a quote with `source_receipt_number = receipt_number` already exists. If so, skip creation. If the intake prefix still exists, run step 6 (delete prefix) and return success.

---

### 3.6 Fallback Behavior Reference

| Failure Scenario | Expected Behavior |
|------------------|-------------------|
| WordPress down when user visits the RFQ page | Health check fails; Airtable iframe renders automatically |
| WordPress goes down mid-session | Files already uploaded to S3 are safe. In-memory form state is preserved while the tab stays open. User sees a submit error with retry guidance. Submit succeeds once WP recovers. |
| Customer refreshes the page mid-session | Browser asks to confirm leaving first. If confirmed, the current in-browser session is lost. New session starts from Step 1. Prior uploads are not carried over. Step 1 contact information on the old `draft` session is retained in WP DB. |
| S3 unavailable for a file upload | Per-file upload error with inline retry button. User cannot proceed to submit until all required files are confirmed uploaded. |
| S3 unavailable at submit time | `HeadObject` check fails; WP returns an error; user sees "submission failed, your work is saved, try again." Files are already in S3 and will not need re-uploading. |
| ERP is down at submit time | No user impact. Receipt is written by WordPress. Webhook may fail silently. ERP S3 poll worker imports on the next cycle once ERP recovers. |
| ERP webhook fails | No user impact. Same as ERP down — S3 poll catches the receipt within ~5 minutes. |
| ERP import fails | Worker retries on next webhook or poll cycle. Receipt remains in S3 until import succeeds. Customer already has a receipt number. |
| JWT expires mid-session | Silent JWT refresh (triggered at T-10 minutes before expiry) issues a new token. If the refresh itself fails, show an inline warning and pause autosave; allow the user to continue filling the form and surface the issue only if they attempt to submit. |

---

## 4. Security Requirements

### 4.1 Session Isolation

- Pre-signed upload URLs are bound to exact server-generated keys under `intake/{session_id}/`. A user with a valid JWT for session A cannot upload to session B's prefix.
- WordPress validates the JWT on every authenticated endpoint call and confirms the `session_id` in the JWT matches the URL parameter.

### 4.2 Rate Limiting

- `POST /sessions` (session creation) must be rate-limited per IP: maximum 10 sessions per hour per IP.
- `POST /sessions/{session_id}/upload-urls` must be rate-limited per session: maximum 200 URLs per session (sufficient for any realistic RFQ).

### 4.3 File Key Generation

- File keys are **always generated server-side** by the WordPress plugin. The client supplies only the original filename (for the sanitized suffix) and the file type (part vs. drawing).
- The plugin never accepts a client-supplied S3 key.

### 4.4 Upload-Only S3 Access (Customer)

- The WordPress plugin issues **pre-signed PUT URLs only**. It must never issue pre-signed DELETE, GET, or LIST URLs to the browser.
- Customers cannot remove objects from the intake bucket. Removing a part row or file in the UI updates form state only; orphan objects remain until ERP import deletes the session prefix.
- The manifest defines which objects belong to the quote; unreferenced objects in the prefix are not copied to canonical quote storage.

### 4.5 Content-Type Enforcement

- Content type is validated in layers: client-side checks for immediate feedback, signed `Content-Type` headers where the S3-compatible provider enforces them for PUT URLs, and submit-time object metadata checks before WordPress writes a receipt. Client-side validation is a UX convenience only and is not the security boundary.

### 4.6 ERP Webhook Authentication

- WordPress signs each import webhook with HMAC-SHA256 (`X-RFQ-Signature` header) using the shared secret from plugin admin settings.
- The ERP webhook endpoint rejects requests with missing or invalid signatures. The same secret value must be configured on the ERP side for that environment (staging vs production).
- Secrets must never be exposed to the browser or committed to source control.
- The ERP does not receive WordPress database credentials and does not call WordPress REST endpoints for import.

### 4.7 Secrets in Plugin Settings

S3 secret access key, ERP webhook shared secret, and JWT signing secret are configured in WP admin (see 5.2). Managed hosting has no server env var access.

**Encrypt at rest — not encoding.** Values are encrypted before persistence in `wp_options` (e.g. AES-256-GCM via PHP `openssl` or libsodium `secretbox`). Base64 or obfuscation alone is insufficient. A plugin-specific encryption key is generated on activation and stored separately; decryption happens only in PHP during server operations (pre-signed URLs, JWT signing, webhook HMAC).

**Write-only admin UI:**

- Render secret fields as `type="password"` (or equivalent). Never pre-fill with the stored value.
- If a secret is already configured, show placeholder text such as *Configured — enter a new value to rotate* and an indicator that a value is set.
- On save: **blank field preserves the existing secret**; **non-blank field replaces** it (encrypt and store the new value).
- Operators **cannot view** a secret after it has been saved — only rotate it.

**Never expose secrets to the client:** REST responses, localized script config, HTML source, and logs must not contain plaintext or ciphertext of these values.

Applies to: S3 secret access key, ERP webhook shared secret, JWT signing secret.

### 4.8 Intake Bucket Privacy

- The S3 bucket (or at minimum the `intake/` prefix) must not allow public read or list access.
- Customer CAD files and manifests are accessible only through pre-signed URLs or server-side credentials (WordPress plugin, ERP import worker).

### 4.9 JWT Secret Rotation

- Rotating the JWT signing secret follows the write-only replace flow above. Rotation invalidates all in-flight session JWTs. Perform during low-traffic periods.

---

## 5. Operational Requirements

### 5.1 Monitoring and Alerting

| Alert | Condition | Severity |
|-------|-----------|----------|
| Health check degraded | `GET /rfq/v1/health` returns non-200 for more than 60 seconds | High |
| Orphaned manifests | `manifest.json` exists without `receipt.json` after 15 minutes | Medium |
| Import backlog | ERP: more than 20 `receipt.json` objects in S3 with no matching quote in Postgres, oldest older than 1 hour | Medium |
| Session creation spike | More than 50 sessions created in a 5-minute window | Low (possible abuse) |

### 5.2 Plugin Admin Settings

WordPress runs on managed hosting without direct access to server environment variables. Operational settings must be editable in the **WordPress admin plugin settings screen** after install — no redeploy required to point a WP testing branch at a staging ERP or to disable webhooks.

| Setting | Required | Notes |
|---------|----------|-------|
| **S3 storage** | | Supabase S3-compatible storage for intake uploads and receipts |
| S3 endpoint URL | Yes | Supabase storage API endpoint |
| Bucket name | Yes | |
| Access key ID | Yes | |
| Secret access key | Yes | Write-only password field; encrypted at rest; rotate by entering new value |
| Region | If needed | Required by the S3 client library if not inferred from endpoint |
| JWT signing secret | Yes | Write-only; encrypted at rest; rotation invalidates in-flight sessions |
| Airtable fallback embed URL | Yes (for fallback) | Used when health check fails. Not hardcoded. |
| International RFQ email | Yes | Shown in form helper text for customers outside US/Canada (e.g. "Email your RFQ to …"). Does not send mail — display only. |
| Sales contact email | Yes | Shown when "Treat as NDA" is checked — for customers who need a formal signed NDA before sharing IP. Does not send mail — display only. |
| Material catalog overrides | No | Add, disable, or rename entries from the shipped default JSON. Blank = defaults only. |
| ERP import webhook URL | No | Full URL to the ERP receipt webhook. **May be left blank** — webhook is skipped; ERP S3 poll handles import. |
| ERP webhook shared secret | When URL is set | Write-only; encrypted at rest; must match target ERP environment. Leave blank if webhook URL is blank. |

Typical pairing: WP plugin testing branch → staging S3 bucket (or shared dev bucket) + blank webhook or staging ERP URL; WP production → production bucket + production ERP URL. Misconfigured webhook secret causes webhook failure only — S3 poll still imports within ~5 minutes.

### 5.3 Data Retention

- Unfinished sessions and Step 1 contact records (`status = 'draft'`, plus future explicit `abandoned` rows): retain WP DB rows for 90 days, then archive or delete. Submitted sessions are handled through the manifest/receipt and ERP Quote after import, not as CRM leads in WordPress.
- Submitted receipts and all other session rows: retained until the admin-configurable retention window (**Settings → Data retention**, default 180 days, `0` disables) has passed. The daily maintenance job and the admin **Delete** action remove a WP DB row only after S3 confirms no object remains under `intake/{session_id}/`; non-draft rows whose S3 data still exists, or whose S3 state cannot be verified, are kept. `draft` rows (never submitted) skip the S3 check and are deleted regardless; any leftover draft objects are cleaned up later by the ERP. The plugin never deletes S3 objects.
- S3 intake prefixes: deleted by the ERP import worker after successful quote creation (step 3.5.2). Unreceipted session prefixes (no `receipt.json`): deleted by the 30-day cleanup cron. Retain indefinitely only when import repeatedly fails — alert and investigate.

### 5.4 Quality Assurance

Before V1 release, every **plugin-scoped** acceptance criterion in §7 (IDs `AC-WP-*`) must have at least one automated test in this repository.

Criteria marked `AC-ERP-*` are verified in the ERP repository, not here.

Detailed test layers, acceptance-criterion registry, progressive CI gates, and S3 validation requirements: [Planning/TESTING.md](TESTING.md).

---

## 6. Out of Scope (V1)

- Customer-facing RFQ status tracking portal.
- Email notifications to customers on receipt (may be added as a plugin extension).
- Internal ERP notifications on new RFQ imports (ERP can handle this internally once the import record is written).
- Draft resumption after page refresh or on a different device.
- International shipping via the online form (outside US/Canada — use international RFQ email instead).
- Formal NDA generation, e-signature, or automated NDA delivery through the intake form.
- Multi-file batch upload UI (drag-and-drop zone is fine; concurrent uploads are fine; but no zip/archive upload with server-side extraction).
- AI-assisted metadata extraction from uploaded drawings.

---

## 7. Acceptance Criteria

_Verification: see §5.4; full registry in [Planning/TESTING.md](TESTING.md) §3._

- **AC-ERP-001** — A customer who completes the full RFQ form and receives a receipt number can have their submission located in the ERP within one import poll cycle (≤5 minutes). _(Verified in ERP repo.)_
- **AC-WP-001** — A customer who submits and then re-submits the same session (due to a network error causing them to retry) receives the same receipt number and does not create a duplicate quote.
- **AC-WP-002** — If the WordPress plugin is unreachable when a customer navigates to the RFQ page, the Airtable form renders within 10 seconds, and a loading indicator is shown until then.
- **AC-WP-003** — If S3 upload of any file fails, the customer sees a per-file error and can retry without re-entering any form data.
- **AC-WP-004** — If the final submit endpoint fails after all files are uploaded, the customer can retry submission without re-uploading files.
- **AC-WP-005** — No RFQ with a `receipt.json` in S3 and a corresponding WP DB receipt row is ever lost due to ERP downtime.
- **AC-WP-006** — Session creation is rejected with HTTP 429 after 10 sessions from the same IP within one hour.
- **AC-WP-007** — The customer-facing form is implemented in **TypeScript** (compiled to a JS bundle by Vite); there are no plain JavaScript source files in the form codebase.
- **AC-WP-008** — All form UI styling uses **Tailwind CSS** utility classes; the shipped bundle includes a single compiled CSS file with no separate hand-written component stylesheets.
- **AC-WP-029** — A newer stable GitHub Release is offered through WordPress only when its exact `rfq-intake-<version>.zip` Plugin Package is available; GitHub source archives are never used.
- **AC-WP-030** — RFQ Intake can be updated with the standard manual **Update now** action, but WordPress automatic updates are always disabled for this plugin.
- **AC-WP-031** — The installable Plugin Package contains Plugin Update Checker and performs public update checks without a GitHub token or live-GitHub test dependency.
- **AC-WP-032** — Plugin Updates run idempotent additive schema migrations; a failed migration is not marked complete and makes plugin health unavailable until recovery.
- **AC-WP-033** — Intake sessions older than the configurable retention window (default 180 days, `0` disables) are auto-deleted from the WP DB daily, and admins can delete a session from the intake list, only when S3 confirms no object remains under `intake/{session_id}/`. Non-draft sessions still in S3, or whose S3 check fails, are kept and the batch continues; `draft` sessions are deleted without an S3 check.
- **AC-WP-034** — Material selection walks the customer through group → type → alloy/grade, offers only the finishes and plastic stock colors that apply to the chosen material, shows the picked grade's typical use and relative material/machining cost, keeps a search shortcut and an unblocked free-text custom material, and stores the material string plus optional finish/color fields in the manifest.
- **AC-WP-035** — Every submitted manifest carries `manifest_version` as its first field (current version 3; absence means legacy v1). In v2 and later, each part's `tolerance` is the actual tolerance string (e.g. `+/- 0.005"`) rather than a tier label. v3 stores the optional customer reference as `global.reference_number` and does not send `global.po_number` (v1 and v2 still use `po_number`). The validator accepts v1, v2, and v3 manifests and rejects other versions.
- **AC-WP-036** — Browser Back and Forward move between form steps without losing entered data, every step after Step 1 has an in-form Back button, and once the intake session exists (until a receipt is shown) leaving or reloading the page triggers the browser's leave confirmation.
- **AC-WP-037** — The RFQ Intake Viewer role can see the Intake Sessions list (and the orphaned-manifest notice) but cannot delete sessions, open Settings, the Dashboard, or any other wp-admin screen, or edit its own profile; administrators keep full access.
