# Auth, Workflows, and Uploads

## Images (BE-12)

Read `capabilities.supported_input_kinds`, `supported_image_formats`, `max_image_pixels` and `max_upload_bytes` from the session. Use the catalog UUID to identify a node. CSV and IMAGE both have an export operation. Mixed edges fail validation. Save the graph independently of the input upload.

- `resize` v1 accepts only integer `max_width` and `max_height` in 1..20000000. Fits inside the box after EXIF orientation, preserves aspect ratio, never enlarges and produces PNG. Round the unconstrained side to the nearest pixel with halves rounded up and a minimum of one pixel.
- `export` v1 accepts `{"format":"PNG"}` or `{"format":"JPEG","quality":85}`. JPEG quality is required in 1..100. Transparent pixels are composited onto white for JPEG. Each JPEG side must fit 65,500 pixels after orientation and any preceding resize. A wider PNG can still be uploaded and resized. Ineligible JPEG candidates report `IMAGE_DIMENSION_LIMIT_EXCEEDED`. A blocked forecast returns `NO_ELIGIBLE_RUNTIME`.
- Use one .jpg, .jpeg or .png per request. Uploads verifies signature, full decode and the 20,000,000 pixel limit. Static PNG requires intact chunk checksums, consecutive IDAT chunks and a final IEND with no trailing bytes. IMAGE metadata includes `image_format`, oriented `width`, `height` and `decoded_pixels`. CSV retains null pixel count. The 10 MiB limit applies to each intermediate and final file too.
- Handle 413 `UPLOAD_TOO_LARGE`, 415 `UNSUPPORTED_FILE_TYPE` and 422 `IMAGE_INVALID`, `IMAGE_ANIMATION_UNSUPPORTED` or `IMAGE_PIXEL_LIMIT_EXCEEDED`. Incompatible forecast and run inputs return 422 `INPUT_KIND_MISMATCH`. Download only when `availability.can_download` is true.

Uploads retains the file when metadata publication returns an uncertain result. A retry with the same request key can recover the committed file. Inventory and safe cleanup of files without a database record belong to the retention work in US23.

## Auth API

| Route                                          | Expected behavior                                                                                                                                                |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/auth/registration`                | Returns `200` with `{enabled}` before sign-in.                                                                                                                   |
| `GET /api/v1/auth/password-reset`              | Returns `200` with `{enabled}` for new password reset messages.                                                                                                  |
| `POST /api/v1/auth/password-reset/request`     | Accepts `{email}`. Returns a neutral `204`.                                                                                                                      |
| `POST /api/v1/auth/password-reset/confirm`     | Accepts `{token, new_password}`. Returns `204` on success or `410` for an unusable link.                                                                         |
| `POST /api/v1/auth/register`                   | Accepts JSON `{email, username, password}`. Returns `204` and starts email verification.                                                                         |
| `POST /api/v1/auth/email-verification/resend`  | Accepts `{email}`. Returns a neutral `204`.                                                                                                                      |
| `POST /api/v1/auth/email-verification/confirm` | Accepts `{token}`. Returns `204` on success or `410` for an unusable link.                                                                                       |
| `POST /api/v1/auth/login`                      | Accepts `{email, password}`. Returns `200` with `{user, capabilities}` and a session cookie, `401` for invalid credentials or `403` if verification is required. |
| `GET /api/v1/auth/session`                     | Returns `200` with `{user, capabilities}` for an active session or `401 AUTH_REQUIRED`.                                                                          |
| `POST /api/v1/auth/profile`                    | Updates the current profile and returns `200` with the updated `{user, capabilities}`.                                                                           |
| `POST /api/v1/auth/logout`                     | Revokes the session, clears the cookie, and returns `204`.                                                                                                       |

All Auth POST requests require an `Origin` header equal to `APP_ORIGIN`. Browser requests include credentials. The cookie
lasts eight hours. With an HTTPS origin, Auth sets a `Secure`, host-only `__Host-vcp_session` cookie. HTTP is available
for loopback development.

For a manual check, log in, send the session cookie to the session route, log out, and repeat the session request with
the original cookie. Expect `200 → 200 → 204 → 401`.

Login, session and profile responses advertise `capabilities.history: true` for the
[workflow run history API](runs.md#workflow-run-history). Use the workflow ID from the library, not a version ID.
If the flag is absent or false on an older deployment, keep the history list hidden. Refresh the session after
an upgrade. The flag describes feature availability. Runs still verifies ownership on each request.

### Profile editing

Show editing controls when `capabilities.profile_editing === true`. Login, session and profile responses retain
`user.id`, `user.email` and `user.username`. A customized user may also have `display_name` and `avatar_color`.
Render the name as plain text. Use `user.display_name ?? user.username` and `user.avatar_color ?? 'violet'`
for accounts without these settings.

Send at least one of the following fields as JSON to `POST /api/v1/auth/profile`.

```json
{ "display_name": "Alex Morgan", "avatar_color": "mint" }
```

- `display_name` is trimmed and must contain 1–40 UTF-16 code units on a single line. Control characters,
  isolated surrogates and blank names are rejected.
- `avatar_color` accepts `violet`, `mint`, `blue`, `amber`, `rose` or `gray`. The client maps each key to its theme.
- Omit a field to retain its current value. Send `null` to reset a field. Reset fields are absent from the returned
  user. Separate concurrent changes to the two fields are preserved.

Auth identifies the account from the existing session cookie. The response replaces the client's cached session
without changing the token or its expiry. Other devices receive the updated values on their next session read
or login. A missing, expired, revoked or inactive session returns 401. A missing or mismatched Origin returns 403.
An empty object, extra keys (including identity or password fields), invalid names and unknown colors return 400.

The [Users schema upgrade](../README.md#mandatory-email-verification-and-profiles) is required.
Only Auth calls the token-protected `POST /internal/v1/users/{id}/profile` endpoint.

### Self-registration

[Enable registration](../README.md#optional-registration-and-adaptive-csv-forecasts) before exposing the form.
Use the public registration flag on the sign-in page. Login and session responses also expose
`capabilities.registration`. After a successful registration, show the email verification screen.
Confirm the password in the browser and submit only the three fields listed above.

Auth trims and lowercases email and username. The normalized username is 3–32 characters, starts with an ASCII
letter or digit, and may also contain dots, underscores and hyphens. Passwords require at least 15 Unicode code
points and at most 1024 UTF-16 code units. The server preserves spaces in passwords.

Invalid input returns `400 INVALID_REQUEST`. A mismatched Origin returns `403 ORIGIN_FORBIDDEN`. Disabled registration
returns `404 RESOURCE_UNAVAILABLE`. A duplicate email or username returns the same `409 REGISTRATION_UNAVAILABLE`.
Each Auth process accepts up to five valid attempts per client IP and 20 in total per 60-second window.
On `429 REGISTRATION_RATE_LIMITED`, wait for the number of seconds in `Retry-After`.

Forward both public routes to Auth, preserving the browser Origin. Auth trusts a loopback proxy for client IP
information. The proxy should supply the client address in `X-Forwarded-For`. Keep the token-protected
`POST /internal/v1/users/register` route private. Users hashes the password and calls `app.register_account`.
The Users role has no direct insert permission on `app.users`.

### Email verification

Every account must verify its current email address. Both verification endpoints work without a session,
including when registration is closed. Neither registration nor confirmation signs the user in.

1. After registration or `403 EMAIL_VERIFICATION_REQUIRED` on login, show the inbox prompt and a resend action.
   Existing and provisioned users can request their first message there. Only registration sends one automatically.
   The login error is specific to a correct password on an active account. Unknown accounts, disabled accounts
   and wrong passwords all return `401 INVALID_CREDENTIALS`.
2. Send `{email}` to the resend endpoint. Use the same neutral message for every `204`. Unknown, inactive,
   verified and recently contacted accounts cause no delivery. Only the latest link can be used. The database
   enforces 60 seconds between issues per account across service instances. SES delivery is asynchronous.
   A `204` does not guarantee delivery. If delivery fails, request another email after the cooldown.
3. Serve the web page at `/verify-email` on `APP_ORIGIN`. Read `token` from the URL fragment into memory and
   immediately remove the fragment with `history.replaceState`. Do not persist or log the token or forward
   it to analytics. Only after the user explicitly confirms, POST `{token}` as JSON. A GET never verifies an address.
4. On `204`, offer sign-in. On `410 EMAIL_VERIFICATION_INVALID`, offer resend. This response covers unknown,
   expired, replaced, consumed and invalidated tokens. Links expire 24 hours after issue. An email change clears
   verification and removes any pending token.

The only accepted token format is 43 URL-safe base64 characters without padding. A malformed body or extra key
returns `400 INVALID_REQUEST`. An incorrect or missing Origin returns `403 ORIGIN_FORBIDDEN`.
Each endpoint has its own limit of five valid attempts per client IP and 20 total per Auth process in 60 seconds.
On `429 EMAIL_VERIFICATION_RATE_LIMITED`, respect `Retry-After` in seconds.

Auth generates 32 random bytes. Users receives only the SHA-256 digest in `token_hash` and creates the account
and first digest in one transaction. The internal `POST /internal/v1/users/email-verification/issue` and
`POST /internal/v1/users/email-verification/confirm` routes require the Users bearer token. Confirmation
atomically consumes the digest and sets `email_verified_at`. Only a verified account can read or edit its profile.

### Password recovery

These public routes require no session. Use the same browser Origin as for sign-in. Registration availability
does not affect recovery. Only active accounts with verified addresses can receive reset messages.

1. Check `GET /api/v1/auth/password-reset` before showing the forgot-password action. When disabled, hide the
   request form but allow existing links to open. See [delivery settings](../README.md#password-recovery).
2. POST `{email}` to `/api/v1/auth/password-reset/request`. Show the same message for every `204`. The response
   reveals neither account existence nor delivery status. It also covers unverified and inactive accounts,
   an outstanding link issued less than 60 seconds ago, paused delivery and SES failure. A new link replaces
   the old one. If necessary, offer the separate verification flow without disclosing whether an account exists.
3. On `/reset-password`, read `token` from the fragment into memory and immediately clear the fragment with
   `history.replaceState` before analytics. Never log the token, store it in browser storage, or send it in
   a URL. Require two matching password fields. Use the registration policy of at least 15 Unicode code points
   and at most 1024 UTF-16 code units. Preserve spaces.
4. On explicit form submission, send only `{token, new_password}` to `POST /api/v1/auth/password-reset/confirm`.
   The token is 43 URL-safe base64 characters without padding. A successful `204` revokes all prior sessions
   for that account and does not sign the user in. Clear cached session state and offer login with the new password.
   Never automatically retry a submission after a lost response.

Links are single-use and expire after 30 minutes. On `410 PASSWORD_RESET_INVALID`, offer a new request.
Expired, used, replaced and unknown links share this response. Invalid fields return `400 INVALID_REQUEST`.
An invalid Origin returns `403 ORIGIN_FORBIDDEN`. Each POST has a separate limit of five valid attempts per IP
and 20 total per Auth process per 60 seconds. Respect `Retry-After` on `429 PASSWORD_RESET_RATE_LIMITED`.

The private Users endpoints `POST /internal/v1/users/password-reset/issue` and
`POST /internal/v1/users/password-reset/confirm` take a purpose-specific token digest and require service
authentication. Users hashes the new password and commits the password change, token consumption and credential
version increment atomically. Auth obtains `credential_version` on successful credential verification and supplies
it in `X-Credential-Version` for internal profile reads and writes. This header is never taken from the browser.

## Workflows API

| Route                                     | Behavior                                                                                             |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `GET /api/v1/operations`                  | Defaults to CSV. Use `?input_kind=IMAGE` to list Resize and Export image.                            |
| `GET /api/v1/workflows`                   | Lists active workflows by default. Accepts `pinned_only`, `archived_only`, `q`, `sort` and `cursor`. |
| `GET /api/v1/workflows/:id`               | Returns workflow details, `is_pinned` and the latest published version summary.                      |
| `GET /api/v1/workflow-versions/:id`       | Returns the exact published graph and operation contracts referenced by its nodes.                   |
| `POST /api/v1/workflows`                  | Creates version 1 from `{request_key, name, graph}` or `{request_key, name, source_version_id}`.     |
| `POST /api/v1/workflows/:id/rename`       | Sets the name of an active workflow.                                                                 |
| `POST /api/v1/workflows/:id/archive`      | Moves a workflow to the archive and clears its pin.                                                  |
| `POST /api/v1/workflows/:id/restore`      | Returns an archived workflow to the active library.                                                  |
| `POST /api/v1/workflows/:id/pin`          | Sets `is_pinned` for one active workflow. Returns the saved state.                                   |
| `POST /api/v1/workflows/:id/versions`     | Accepts `{request_key, base_version_id, graph}` and publishes the next version.                      |
| `GET /api/v1/workflow-saves/:request_key` | Returns the saved result as `{state: "SUCCEEDED", result}` once committed.                           |

### Listing workflows

`GET /api/v1/workflows?q=orders&sort=name_asc` returns `{items, next_cursor}` with up to 50 entries for the session
owner. Search runs before pagination. The server trims `q` (maximum 120 characters after trimming). A blank query
matches everything. Search matches a literal substring of the name ignoring case, including literal `%`, `_` and `\`.

| Sort values                             | Primary key                                                             |
| --------------------------------------- | ----------------------------------------------------------------------- |
| `created_desc` (default), `created_asc` | Creation timestamp with PostgreSQL precision                            |
| `name_asc`, `name_desc`                 | Lowercase name in PostgreSQL 17 `pg_c_utf8` order                       |
| `steps_asc`, `steps_desc`               | Number of nodes in the latest published version, zero without a version |

Ties use the workflow UUID in the same direction. Repeat the same query with `cursor` set to the URL-encoded
`next_cursor` until it is null. The unfiltered library without `q` or `sort` retains the original UUID cursor.
For pins, the archive and queries with `q` or `sort`, the cursor is opaque and bound to the owner, view, trimmed query and
effective sort. Reset it on changes. Invalid query
values, malformed tokens and incompatible cursors return HTTP 400 with `INVALID_REQUEST`. Each page reads current data.
Restart pagination after changes that can move rows in the selected order.

Each item retains `id`, `name`, `created_at`, `archived_at` and `latest_version` (id, version, created_at or null).
The list adds `input_kind` (CSV or IMAGE), `node_count` and `operation_codes`. Codes follow the edges from the root,
preserving repeated operations such as `["validate", "filter", "filter", "export"]`. With no published version those
fields are `null`, `0` and `[]`. Node parameters and files are excluded. The list and the detail endpoint both include the
owner's current `is_pinned` flag. The graph and save response shapes stay unchanged.

### Workflow pins

Use `GET /api/v1/workflows?pinned_only=true` to populate the sidebar or the Pinned tab. This query starts from
the owner's whole active library, including entries outside the current page. It supports the same search and six
sorts as the library. It defaults to newest creation first. Keep a separate cursor and request subsequent pages
with `pinned_only=true` until `next_cursor` is null. An omitted or false filter returns the whole active library.
Only the literal query strings `true` and `false` are accepted.

`POST /api/v1/workflows/{id}/pin` requires the session cookie and a matching `Origin`. Send a JSON object with one
boolean field. For example, sending `{"is_pinned":true}` returns HTTP 200 with
`{"id":"00000000-0000-4000-8000-000000000001","is_pinned":true}`. Send `false` to unpin. Repeating the request
preserves the requested state. Pinning leaves the graph, version and creation date unchanged. Each workflow has
one owner and one stored flag. Archiving clears the flag. Restored workflows start unpinned.

Malformed IDs, extra fields or a non-boolean value return 400. A missing session returns 401. A missing or
incorrect Origin returns 403. Foreign, missing and archived workflow IDs all return 404 for this command.

On success update the card, detail and sidebar and refresh the pinned sequence from its first page.
On failure revert optimistic changes and re-read the server state. Clear cached lists on account changes.
During rollout, older servers can ignore the filter. Require an explicit boolean `is_pinned` on cards before
offering commands and render only entries with `is_pinned === true` in the pinned view.

Apply the Workflows migration before starting the new service. Allow the pin POST route through the reverse proxy
alongside the versions route. For a code rollback the old service can ignore the extra column. A schema rollback
drops pin preferences while preserving workflows, saves and published versions.

### Managing workflows

Auth and workflow details advertise `capabilities.workflow_management: true`. All commands require the session
cookie and matching browser `Origin`. The server derives ownership from the session. Missing and foreign resources
return `404 RESOURCE_UNAVAILABLE`. Deploy Workflows, Runs and the proxy routes before advertising the capability in Auth.
Allow the nested paths `rename`, `archive` and `restore` alongside `versions` and `pin`. No additional migration
is needed after the workflow pins migration.

Send `{"name":"Monthly orders"}` to the rename route. Names are trimmed, must have 1–120 characters and can repeat.
Renaming updates the library and details without publishing a version or rewriting historical run snapshots.
Concurrent renames use the last committed name.

Send an empty object or omit the body for archive and restore. Rename, archive and restore each return HTTP 200
with `{id, name, created_at, archived_at, is_pinned}`. Repeating an archive preserves its timestamp. Restoring an
archived workflow clears `archived_at` and leaves it unpinned. A repeated restore on an active workflow preserves
any subsequent pin. Refresh affected lists from page one after a change.

Use `GET /api/v1/workflows?archived_only=true` to list only the owner's archive. Search and all six sorts work
with a separate cursor. The filter defaults to false. Combining both `archived_only=true` and `pinned_only=true`
or using a value other than `true` or `false` returns 400.

The owner can still read archived workflow details, published versions, save receipts and past runs. Archiving
does not cancel accepted runs or requests that already read the active workflow. New rename, pin, version, forecast and run requests for an archived source
return 404 until restoration. A retry of an already accepted save or run with the same intent remains recoverable.

### Copying an exact version

Send a new UUID `request_key`, the desired name and one published version UUID to `POST /api/v1/workflows`.
The owner may copy an active or archived workflow. Copying an archived source leaves its archive timestamp,
versions and history unchanged. The new workflow is active immediately. A foreign, unknown or unpublished
source version returns `404 RESOURCE_UNAVAILABLE`.

```json
{
  "request_key": "45ae943d-2a11-48b6-894f-843d72264c02",
  "name": "Monthly orders (copy)",
  "source_version_id": "ba77cd16-d30a-40b5-a970-9b895a3b19f2"
}
```

The server loads that exact version, including older versions. It assigns new workflow, version and node IDs,
remaps the edges, and retains the operations, parameters, titles and positions. The copy starts at version 1
without pins, uploads, results or runs. The 201 response uses the regular save shape. In `node_id_map`,
`client_id` is the source node UUID. Supplying both `graph` and `source_version_id` returns 400.

Keep the same key for retries, including after a timeout. Copies, creations and revisions share one key space per
owner. Changing the source version, name or command for an accepted key returns `409 REQUEST_KEY_CONFLICT`.
Use `GET /api/v1/workflow-saves/{request_key}` to recover the result even after the source has been archived.

### Reading and saving graphs

Use the session cookie from Auth. Save requests also require a matching `Origin` header. The graph contains `nodes`
with `client_id`, `operation_version_id`, `title`, `parameters`, `position_x`, and `position_y`, and `edges`
with `source_client_id` and `target_client_id`. An accepted graph has 1–30 blocks in a connected chain. Invalid topology
or parameters return 422 with paths and affected block or edge identifiers.

Both save endpoints return 201 with the canonical graph and `node_id_map`. Repeating the same request key and intent
returns the original IDs, graph and mapping with current workflow metadata. A reused key with changed intent returns
`409 REQUEST_KEY_CONFLICT`. A stale base returns
`409 VERSION_CONFLICT` with `error.current_version_id`. A recovery lookup can return 404 before the transaction commits.
Retry with the original request key after an uncertain response.

## Uploads API

### JSON import for a CSV workflow

When login or session reports `capabilities.json_to_csv: true`, the browser may send the original `.json` file to
`POST /api/v1/uploads` with the usual multipart fields. The upload service converts the input to UTF-8 CSV before
publication. The editor, operation catalog, forecasts, executors and export all use the existing CSV contract.
The source and CSV must each fit in 10 MiB. Send the original name and bytes again on a retry.

- Use a nonempty array of flat objects with the same set of unique, nonempty field names. The first object sets
  column order, including numeric names. Rows keep their input order. Values may be strings, finite numbers or
  booleans. Numbers retain their JSON spelling until a CSV operation applies its own numeric rules.
- Use UTF-8 with an optional leading BOM. Malformed JSON, nested values, nulls, duplicate fields, mismatched
  schemas, NUL and unpaired surrogates return `422 INVALID_JSON`. Oversized files return `413 UPLOAD_TOO_LARGE`.
  The operation contract still checks required columns and numeric values during execution.
- The stored file uses comma-separated fields, doubled embedded quotes and LF record endings. For example,
  `[{"item":"A","price":5},{"price":15,"item":"B"}]` produces a header `item,price` and rows `A,5` and `B,15`.
  Metadata for `prices.json` reports `prices.json.csv`, media kind CSV and the **converted** byte count. Long names
  are shortened to fit 255 characters. Downloading the input returns that CSV. The raw JSON is discarded.
- The private request digest binds the source filename and bytes to the owner's key, even when two JSON inputs
  convert to identical CSV. The stored CSV checksum continues to identify the actual bytes for validation and forecasts.
  Roll out the Uploads migration and service before enabling this capability in Auth and updating the browser client.

### Endpoints

| Route                                          | Behavior                                                                                                                                                    |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/uploads`                         | Accepts multipart `file` and UUID `upload_request_key`. Returns 201 with confirmed CSV or image metadata after validating and storing the bytes.            |
| `GET /api/v1/uploads/:id`                      | Returns metadata for the current owner's available upload.                                                                                                  |
| `GET /api/v1/uploads/by-request/:key`          | Recovers a completed upload by the current owner's request key.                                                                                             |
| `GET /api/v1/uploads/:id/download`             | Serves the current owner's verified file as an attachment using its original filename.                                                                      |
| `POST /internal/v1/attempts/:attemptId/output` | Accepts multipart `owner_id`, `file` and either CSV `delimiter` or `image_format`. Registers one verified output for the attempt and returns `{upload_id}`. |
| `GET /internal/v1/uploads/:id?owner_id=...`    | Serves the owner's verified bytes for an executor.                                                                                                          |

Browser requests carry the Auth session cookie. Upload POSTs also require the configured `Origin`. An accepted file has
valid UTF-8 CSV or static JPEG/PNG content and is at most 10 MiB. A malformed or unfinished transfer creates no available upload.
Reusing a key with identical bytes and filename returns the unexpired upload if its stored bytes still match the
recorded checksum. A changed request returns HTTP 409. Missing or corrupted bytes return HTTP 404. The internal
routes use `Authorization: Bearer <UPLOADS_INTERNAL_TOKEN>`. The calling service supplies the owner and attempt IDs
from its own attempt record. For public downloads, Uploads derives the owner from the session cookie and verifies
the current size and checksum. A foreign or unknown ID returns `404 RESOURCE_UNAVAILABLE`.

PostgreSQL stores the checksum, size, owner, and request or attempt binding. The file directory stores the bytes.
If metadata publication has an uncertain outcome, the service preserves the written object so retries can recover a
committed upload. Keep the directory alongside the Uploads database when backing up or moving a local environment.

### File retention

Each input, intermediate and final file has its own exclusive UTC deadline. PostgreSQL assigns
`expires_at = created_at + 720 hours` on publication, including converted JSON files. A read, retry, new run
or request-key recovery never extends the original deadline. Show it before expiry. At or after that instant,
Uploads returns `410 UPLOAD_EXPIRED` to the owner for file access, including download and request recovery.
Other owners still receive 404. Executors cannot read the file. A new forecast or run using the expired input
returns `404 RESOURCE_UNAVAILABLE`. Retrying an accepted run with its original key still recovers its ID.

Runs shows `state=EXPIRED`, `availability.can_download=false` and `reason=UPLOAD_EXPIRED` when reading
snapshots, node details and replayed events. An already open client must recheck the timestamp even if no
new run revision arrives. Close any preview, hide file actions and ask for a new input before another launch.
The run outcome, graph, execution decisions, history and measurements remain available.

Uploads migration 1796515200018 backfills missing dates from each row's creation instant, preserving explicit
dates. Runs derives the same deadline for legacy snapshots with a null date at read time. Old records and
event payloads are not rewritten in Runs. The Uploads storage state may remain COMPLETE after access ends.
This policy does not erase stored bytes, backups or copies already downloaded.

#### Server clock for file deadlines

Uploads and Runs return `X-Server-Time-Ms` (Unix milliseconds, UTC) on browser API responses including
downloads and errors such as 410. CORS exposes the header to the configured origin. The service samples
its clock after handling the request, so the time spent uploading a file does not affect the sample.
SSE events do not carry clock samples. Use a fresh GET when opening or resuming an event stream.

Record the server time and `performance.now()` when response headers arrive. Compute the remaining
time as `Math.max(0, Date.parse(expires_at) - serverTimeMs - (performance.now() - receivedAt))`.
This avoids device clock skew and can lag by the response transit time. Refresh the sample after sleep
or tab restoration, discard stale replies and recheck availability at the boundary. An explicit EXPIRED
state or `410 UPLOAD_EXPIRED` takes precedence. If the header is missing, use a fresh server availability
check before disabling access.

### Result previews (BE-14.7)

Use the existing session and `GET /api/v1/uploads/:id/download` on demand. A successful response is HTTP 200 with
the **entire file** as an attachment, `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. The API has
no byte-range or row-limit contract. Check the run's upload metadata **before** fetching. Require `state=COMPLETE`,
`availability.can_download=true` and a future `expires_at` for both actions on this version.

| Media | Client preview limits (inclusive)                         | Response type               |
| ----- | --------------------------------------------------------- | --------------------------- |
| CSV   | `size_bytes` ≤ 1,048,576                                  | `text/csv` (UTF-8)          |
| IMAGE | `size_bytes` ≤ 5,242,880 and `decoded_pixels` ≤ 8,000,000 | `image/png` or `image/jpeg` |

- For `media_kind=CSV`, allow a UTF-8 BOM and render the header and up to 50 **records** as plain text.
  Preserve quoted delimiters, escaped quotes and embedded newlines. A header alone means zero data rows.
  Use the Export delimiter when known. Otherwise use a CSV parser to detect a comma or semicolon.
- For `media_kind=IMAGE`, check `image_format` (PNG or JPEG), positive `width` and `height`, and
  `width × height = decoded_pixels`. Preserve the aspect ratio and revoke the Blob URL when closing the preview.
- Offer only the permitted download for unknown sizes, incomplete image metadata, files above the preview limits,
  an unexpected content type or a parsing failure. Abort pending requests when closing the preview.
- On 401 restore the session. On loss of access, 404 or 410, close the preview, hide both actions and refresh metadata.
