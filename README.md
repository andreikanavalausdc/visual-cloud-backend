# Visual Cloud Backend

NestJS backend for Visual Cloud Platform in an Nx workspace. Users verifies credentials, Auth manages browser sessions,
Workflows publishes immutable versions of sequential CSV graphs, Uploads registers verified CSV files, and Runs
tracks local executions.

## Workspace

| Location                                                     | Responsibility                                                                          |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| [`apps/users`](apps/users/src/app.module.ts)                 | Users application. Account lookup, password verification, and the internal profile API. |
| [`apps/auth`](apps/auth/src/app.module.ts)                   | Auth application. Login, session lookup, logout, and the client for Users.              |
| [`apps/workflows`](apps/workflows/src/app.module.ts)         | CSV operation catalog, graph validation, and versioned workflow storage.                |
| [`apps/uploads`](apps/uploads/src/app.module.ts)             | CSV upload metadata, private file storage, and attempt output registration.             |
| [`apps/runs`](apps/runs/src/app.module.ts)                   | Run snapshots, durable attempt delivery, and local execution status.                    |
| [`libs/bootstrap`](libs/bootstrap/src/http.ts)               | Shared NestJS HTTP bootstrap, request handling, and error responses.                    |
| [`libs/shared`](libs/shared/src/contracts/users.contract.ts) | Shared configuration, database shutdown, and the Users transport contract.              |
| `tools/`                                                     | Database migrations and local provisioning commands.                                    |
| [`test/`](test/auth.test.mts)                                | Integration tests for Users, Auth, Workflows, and Uploads over HTTP and PostgreSQL.     |

Each application has its own `main.ts`, `app.module.ts`, and `configs/`. Feature code lives in
`apps/<service>/src/domain/<feature>/`, with controllers, services, repositories, and entities grouped by role.
Application-specific integrations live under `modules/`.

## Start the backend services

Use Node.js 24 or later and Docker with the Compose plugin. Run the commands from the repository root.

| Local file            | Example                                              | Used by                                                    |
| --------------------- | ---------------------------------------------------- | ---------------------------------------------------------- |
| `envs/.env.db`        | [Database](envs/examples/.env.example.db)            | Compose, local account provisioning, and integration tests |
| `envs/.env.users`     | [Users](envs/examples/.env.example.users)            | Users                                                      |
| `envs/.env.auth`      | [Auth](envs/examples/.env.example.auth)              | Auth and its migrations                                    |
| `envs/.env.workflows` | [Workflows](envs/examples/.env.example.workflows)    | Workflows and its migrations                               |
| `envs/.env.uploads`   | [Uploads](envs/examples/.env.example.uploads)        | Uploads and its migrations                                 |
| `envs/.env.runs`      | [Runs](envs/examples/.env.example.runs)              | Runs and its migrations                                    |
| `envs/.env.provision` | [Test account](envs/examples/.env.example.provision) | Optional account details for `npm run provision:user`      |

Copy the examples to the local file paths shown above and replace their placeholders. The services read
`DB_HOST`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD`, and `DB_DATABASE`. Match their database names and credentials to
the corresponding `USERS_DB_*`, `AUTH_DB_*`, `WORKFLOWS_DB_*`, `UPLOADS_DB_*`, and `RUNS_DB_*` values in `envs/.env.db`. Use the same
`USERS_INTERNAL_TOKEN` in Users and Auth.
Generate it with `node -p "require('node:crypto').randomBytes(32).toString('base64url')"`.

Run `npm ci` once. The lockfile provides the workspace versions of Nx and PM2. In Windows PowerShell, use `npm.cmd`
when script execution policy blocks `npm`.

Compose starts one PostgreSQL 17 container on `127.0.0.1:5434`, with separate databases and roles for each application.
The first startup creates `app.users`. The Users role can read that table. The Auth role owns its own database and
runs the session migration. Workflows, Uploads, and Runs provision their databases and roles from `envs/.env.db`
before applying migrations. For an existing volume, add any missing `WORKFLOWS_DB_*`, `UPLOADS_DB_*`, and `RUNS_DB_*`
settings to your current `envs/.env.db`. Set the same browser `APP_ORIGIN` in Auth, Workflows, Uploads, and Runs. Set
`AUTH_ORIGIN` to the reachable Auth service origin. Set `UPLOADS_STORAGE_DIR` to a private absolute directory. Use the
token command above to generate `UPLOADS_INTERNAL_TOKEN` for Uploads, Runs, and the local executor. Generate a separate
`LOCAL_EXECUTOR_TOKEN` for Runs and the local executor.
`npm run docker:down` stops the container and preserves the named volume.

### Foreground with Nx

```sh
npm run serve:all
```

Nx starts PostgreSQL, builds the five apps, applies the migrations, and streams their logs. Press Ctrl+C to stop the
services. Start a single app with `npm run start:users`, `npm run start:auth`, `npm run start:workflows`,
`npm run start:uploads`, or `npm run start:runs`.

### Background with PM2

```sh
npm run start:all
npm exec -- pm2 status
npm exec -- pm2 logs visual-cloud-auth --lines 50
npm run stop:all
```

The start command prepares PostgreSQL and the builds through Nx, then starts `visual-cloud-users`, `visual-cloud-auth`,
`visual-cloud-workflows`, `visual-cloud-uploads`, and `visual-cloud-runs`. The stop command targets those processes. [PM2 configuration](ecosystem.config.js).
Choose one launch mode at a time because they use the same ports.

Users listens on `127.0.0.1:3001` and Auth on `127.0.0.1:3000` by default. Auth calls Users over loopback HTTP using
the shared internal token. Workflows listens on `127.0.0.1:3002` and verifies the session through Auth. For local browser
requests, use the same hostname and send credentials. Uploads listens on `127.0.0.1:3003` and Runs on
`127.0.0.1:3004`. Both verify sessions through Auth. Route the browser APIs through the same public origin when
deploying behind a reverse proxy.

### Verify the setup

1. Run `npm ci`, `npm exec -- nx show projects`, and `npm run build`. Look for `users`, `auth`, `workflows`, `uploads`, and `runs`.
2. Run `npm run serve:all`. In another terminal, run
   `curl.exe -i http://127.0.0.1:3000/api/v1/auth/session` on Windows. Expect `401 AUTH_REQUIRED` for an anonymous request.
3. Stop the foreground launch with Ctrl+C. Run `npm run start:all` and check that all five `visual-cloud-*` processes are
   online in `npm exec -- pm2 status`. Repeat the session request and expect the same response.
4. Run `npm test -- --outputStyle=stream` to check a successful login, invalid credentials, session persistence across restart, and rejection
   of the old cookie after logout. To repeat the flow manually, fill in `envs/.env.provision` and run
   `npm run provision:user`. The provisioning command starts PostgreSQL if necessary and creates the account using
   the local administrator from `envs/.env.db`.
5. Run `npm run stop:all`. Use `npm run docker:down` when you also want to stop PostgreSQL.

## Swagger

Start the services with `npm run serve:all` (Nx) or `npm run start:all` (PM2).

| API       | Swagger UI                      | OpenAPI JSON                         |
| --------- | ------------------------------- | ------------------------------------ |
| Auth      | <http://127.0.0.1:3000/swagger> | <http://127.0.0.1:3000/swagger/json> |
| Users     | <http://127.0.0.1:3001/swagger> | <http://127.0.0.1:3001/swagger/json> |
| Workflows | <http://127.0.0.1:3002/swagger> | <http://127.0.0.1:3002/swagger/json> |
| Uploads   | <http://127.0.0.1:3003/swagger> | <http://127.0.0.1:3003/swagger/json> |
| Runs      | <http://127.0.0.1:3004/swagger> | <http://127.0.0.1:3004/swagger/json> |

In Auth Swagger, use **Try it out** to call `POST /api/v1/auth/login` with a provisioned account, then call
`GET /api/v1/auth/session`, `POST /api/v1/auth/logout`, and `GET /api/v1/auth/session` again. Expect
`200 → 200 → 204 → 401`. The browser stores and sends the HttpOnly cookie. For login and logout, open Swagger
from the exact `APP_ORIGIN`, including the host and port. The example uses `127.0.0.1`.

With the local example settings, sign in through Auth Swagger, then open Uploads Swagger on the same hostname
at port 3003. Use **Try it out** on `POST /api/v1/uploads` with a CSV and a UUID request key. In development,
Uploads accepts its own loopback origin when `APP_ORIGIN` is HTTP on that hostname.

The Users UI is read-only. Its internal endpoints still require the service bearer token. The apps disable Swagger
UI and OpenAPI JSON when `NODE_ENV=production`.

## Auth API

| Route                      | Expected behavior                                                                                                                        |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/auth/login`  | Accepts JSON `{email, password}`. Returns `200` with `{user, capabilities}` and sets a session cookie. Invalid credentials return `401`. |
| `GET /api/v1/auth/session` | Returns `200` with `{user, capabilities}` for an active session or `401 AUTH_REQUIRED`.                                                  |
| `POST /api/v1/auth/logout` | Revokes the session, clears the cookie, and returns `204`.                                                                               |

Login and logout require an `Origin` header equal to `APP_ORIGIN`. Browser requests include credentials. The cookie
lasts eight hours. With an HTTPS origin, Auth sets a `Secure`, host-only `__Host-vcp_session` cookie. HTTP is available
for loopback development.

For a manual check, log in, send the session cookie to the session route, log out, and repeat the session request with
the original cookie. Expect `200 → 200 → 204 → 401`.

## Workflows API

| Route                                     | Behavior                                                                           |
| ----------------------------------------- | ---------------------------------------------------------------------------------- |
| `GET /api/v1/operations`                  | Returns the versioned Validate, Filter, Transform, and Export CSV contracts.       |
| `GET /api/v1/workflows?cursor=...`        | Lists the current owner's workflows with a cursor and their latest versions.       |
| `GET /api/v1/workflows/:id`               | Returns workflow details and the latest published version summary.                 |
| `GET /api/v1/workflow-versions/:id`       | Returns the exact published graph and operation contracts referenced by its nodes. |
| `POST /api/v1/workflows`                  | Accepts `{request_key, name, graph}` and publishes version 1.                      |
| `POST /api/v1/workflows/:id/versions`     | Accepts `{request_key, base_version_id, graph}` and publishes the next version.    |
| `GET /api/v1/workflow-saves/:request_key` | Returns the saved result as `{state: "SUCCEEDED", result}` once committed.         |

Use the session cookie from Auth. Save requests also require a matching `Origin` header. The graph contains `nodes`
with `client_id`, `operation_version_id`, `title`, `parameters`, `position_x`, and `position_y`, and `edges`
with `source_client_id` and `target_client_id`. An accepted graph has 1–30 blocks in a connected chain. Invalid topology
or parameters return 422 with paths and affected block or edge identifiers.

Both save endpoints return 201 with the canonical graph and `node_id_map`. Repeating the same request key and intent
returns the original result. A reused key with changed intent returns `409 REQUEST_KEY_CONFLICT`. A stale base returns
`409 VERSION_CONFLICT` with `error.current_version_id`. A recovery lookup can return 404 before the transaction commits.
Retry with the original request key after an uncertain response.

## Uploads API

| Route                                          | Behavior                                                                                                                                |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/uploads`                         | Accepts multipart `file` and UUID `upload_request_key`. Returns 201 with confirmed CSV metadata after validating and storing the bytes. |
| `GET /api/v1/uploads/:id`                      | Returns metadata for the current owner's available upload.                                                                              |
| `GET /api/v1/uploads/by-request/:key`          | Recovers a completed upload by the current owner's request key.                                                                         |
| `GET /api/v1/uploads/:id/download`             | Serves the current owner's verified CSV as an attachment using its original filename.                                                   |
| `POST /internal/v1/attempts/:attemptId/output` | Accepts multipart `owner_id` and `file`. Registers one verified CSV output for the attempt and returns `{upload_id}`.                   |
| `GET /internal/v1/uploads/:id?owner_id=...`    | Serves the owner's verified bytes for an executor.                                                                                      |

Browser requests carry the Auth session cookie. Upload POSTs also require the configured `Origin`. An accepted file has
a valid UTF-8 CSV structure and is at most 10 MiB. A malformed or unfinished transfer creates no available upload.
Reusing a key with identical bytes and filename returns the original upload if its stored bytes still match the
recorded checksum. A changed request returns HTTP 409. Missing or corrupted bytes return HTTP 404. The internal
routes use `Authorization: Bearer <UPLOADS_INTERNAL_TOKEN>`. The calling service supplies the owner and attempt IDs
from its own attempt record. For public downloads, Uploads derives the owner from the session cookie and verifies
the current size and checksum. A foreign or unknown ID returns `404 RESOURCE_UNAVAILABLE`.

PostgreSQL stores the checksum, size, owner, and request or attempt binding. The file directory stores the bytes.
If metadata publication has an uncertain outcome, the service preserves the written object so retries can recover a
committed upload. Keep the directory alongside the Uploads database when backing up or moving a local environment.

## Run checks

```sh
npm run typecheck
npm run lint
npm run format:check
npm run build
```

Use `npm run format` to apply Prettier formatting. The build writes compiled applications, libraries, and tools to
`dist/`. Use `*.types.test.ts` for type tests with documented `@ts-expect-error` directives.

Use `npm test` with the local Docker database. The suite reads the administrator connection settings from
`envs/.env.db`, creates isolated databases and roles, starts the apps on loopback, and removes its databases
and roles on exit. Workflows tests cover catalog access, graph validation, reopen after restart, immutable publication,
concurrent saves, request recovery, and owner isolation.

Uploads tests cover complete and interrupted multipart transfers, the inclusive size limit, retries across restart,
owner isolation, and verified output registration.

## Runs API

Build and start the loopback adapter in the sibling `visual-cloud-executors` repository with
`npm run build` and `npm run start:local`. Set the Runs service origins to Workflows, Uploads, and the adapter.
Runs can accept requests while the adapter is unavailable. It retries pending deliveries when the adapter returns.
If the adapter permanently rejects a job, the run snapshot shows a terminal failure with a safe error code and message.
Workflows accepts a JSON request up to 256 KiB. The local adapter allows 257 KiB for one block and its dispatch envelope.

| Route                                                           | Expected behavior                                                                                                                                                                                                                            |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/workflow-versions/:id/forecasts`                  | Accepts `{input_upload_id}` and returns three time and cost estimates with evidence levels and launch availability.                                                                                                                          |
| `POST /api/v1/runs`                                             | Accepts `{workflow_version_id, input_upload_id, priority, request_key, forecast_id}`. Returns `201` for a new run, `200` for an identical replay, or `409 REQUEST_KEY_CONFLICT` if the request key is reused with changed launch parameters. |
| `GET /api/v1/workflow-versions/:id/runs/by-request/:requestKey` | Restores an accepted run by request key within the session owner's workflow version.                                                                                                                                                         |
| `GET /api/v1/runs/:id`                                          | Returns a consistent snapshot with its revision, the saved graph, block statuses, and registered file references.                                                                                                                            |
| `GET /api/v1/runs/:id/events`                                   | Streams full versioned snapshots to the current session owner using Server-Sent Events.                                                                                                                                                      |
| `GET /api/v1/runs/:runId/nodes/:nodeId`                         | Returns decisions, candidate configurations, the selected candidate, and actual attempts for the block.                                                                                                                                      |

Both POST routes require a session cookie and matching `Origin`. A forecast lasts 10 minutes and applies to its owner,
published workflow version, input upload, and active selection profile. A new run with an expired or mismatched forecast
returns `409 FORECAST_STALE`. An accepted request remains replayable after expiry. Earlier local clients can still omit
`forecast_id` or send `"local"`. Those requests select runtimes under the active profile.

### Browser run updates

Read `GET /api/v1/runs/:id` and open an `EventSource` for `/api/v1/runs/:id/events?after_revision=<revision>`.
Use the Auth session cookie for both requests. For separate service origins on the same site, use
`credentials: 'include'` with `fetch` and `withCredentials: true` with `EventSource`. The browser origin must match
`APP_ORIGIN`; configure any reverse proxy to forward `Last-Event-ID` and flush event data as it arrives.

The `run_snapshot` event carries the same JSON shape as the snapshot endpoint. Its SSE `id` equals `revision`.
The server honors `Last-Event-ID` before `after_revision` and replays all newer recorded revisions. A stream opened
without a cursor starts with the latest snapshot. When older history is unavailable or the cursor is ahead, a
`resync` event carries the current snapshot and resets the cursor. Apply snapshots in increasing revision order
for the selected run and replace the local snapshot on `resync`. Keep the last snapshot on a connection error
and mark it stale until the stream recovers. The server sends a heartbeat comment after five seconds of inactivity.
Close the browser's stream when leaving the run or after receiving the final status.

For frontend integration, set the same exact browser `APP_ORIGIN` in Auth, Workflows, Uploads, and Runs.
Use two provisioned accounts for acceptance. The BE-09 server integration suite exercises Save through CSV
download, owner isolation, SSE reconnection, and the five-session metadata workload. Full acceptance also
requires the editor to render at least 95 of 100 status changes within two seconds of server observation.

For result files, open `/api/v1/uploads/<id>/download` on Uploads using an ID from `results[].upload.id`.
The Uploads route checks the current file at download time, including for references in older snapshots.

Runs pins the selection profile at launch. Selection stores the decision, candidates, and policy and tariff versions
before queuing each attempt. PostgreSQL protects the recorded decision and its candidates from changes and deletion.
The first block uses the uploaded file and later blocks use the actual previous output.
When no runtime is eligible, the block records the exclusions and the run fails with `NO_ELIGIBLE_RUNTIME`. Local development uses the loopback adapter. The AWS deployment dispatches attempts using the selected
runtime configuration when `AWS_STATE_MACHINE_ARN` and `AWS_EXECUTOR_TOKEN` are configured.

Profile v1 uses synthetic USD rates and a size-based duration model. The total includes modeled block processing,
per-runtime wait and preparation time, and workflow overhead. The preview starts with the uploaded size. After an
operation that can change the size, it can show a conditional estimate at a size within the runtime limits. The
decision before dispatch uses the actual output of the previous operation.
The estimated cost includes compute, dispatch charges, and one workflow overhead charge. The response exposes the
accounting scope and reports `LIMITED` with approximate figures when comparable data are sparse. Profile v1 tries
Worker, Lambda, then Fargate as the configured fallback order, after applying operation, input size, and timeout limits.

With enough comparable observations for each eligible configuration, Fastest compares estimated end-to-end time,
Cheapest compares cost, and Balanced adds weighted time and cost ratios. The v1 weights are equal. The denominators
are the fastest time and the lowest positive cost. Comparable observations match the operation version, runtime
configuration, and input size band. A new profile is installed through a migration with new IDs and versions for any
changed policy, tariffs, or runtime configurations. Existing runs continue to use their pinned profile.

The local example shares Auth's browser origin at port 3000. In development, sign in through Auth on the configured
hostname, then use **Try it out** from the Runs Swagger UI on the same hostname at port 3004. In production, the
configured `APP_ORIGIN` is required. Origin failures return `403 ORIGIN_FORBIDDEN`.

With the executor built in the sibling checkout, run `npm run test:runs:local` for the PostgreSQL and HTTP integration
test. Set `BE06_EXECUTOR_DIST` to the executor's `dist` directory if the checkout is elsewhere.

### AWS delivery

Set `AWS_STATE_MACHINE_ARN` and `AWS_EXECUTOR_TOKEN` in the Runs environment to enable AWS delivery for
new runs. Run the migrations and activate the CSV selection profile for the deployed executor stack.
The deployment and acceptance procedures are in the [executor runbook](../visual-cloud-executors/infra/README.md).

Runs pins the state machine ARN when it accepts a run and stores the selected environment on each attempt.
Delivery uses a Standard execution named by the attempt UUID. The private claim endpoint issues the CSV job
once, to the selected environment. Runs verifies the output registered in Uploads and can use it even if the
Step Functions callback was lost. Runs created before AWS was enabled keep local delivery.

### Measurements and modeled cost

`GET /api/v1/runs/:id` and the run's SSE snapshots include `measurements` after completion. The node details endpoint
includes the observations for each attempt. Missing fields are `null`. Partial import fills empty fields and preserves
recorded values, including zero. After completion, a supplement creates a new revision that can be replayed over SSE.

Run duration is server time from acceptance to completion. The executor measures attempt processing from input
retrieval through output registration. CPU seconds use the process CPU delta during CSV computation. Peak memory and
billed duration are imported when supported by provider evidence. The AWS executor runbook explains correlation.

Charges use allocated CPU and memory from the selected configuration and the tariff version pinned to the run.
Lambda and Fargate require the observed billed duration. Worker active cost uses measured processing time. Model v2
also charges a share of the Worker pool's idle cost and one overhead charge per run. Each attempt includes the
configured dispatch charge. The supplied tariffs are synthetic USD. The calculation uses modeled charges and excludes
storage, transfer, logging and hosting. Existing model v1 runs retain their original scope, which excludes Worker idle.

To supplement a dispatched attempt, put the observation in a JSON file and run the importer with the Runs database
settings. Include only fields supported by evidence. The same import can be replayed.

```json
{
  "kind": "attempt",
  "attempt_id": "f70e126a-e63a-4f69-8e04-4a119c04a927",
  "measurement": {
    "processing_ms": 32,
    "actual_cpu_microseconds": 5200,
    "peak_memory_bytes": 78643200,
    "billed_ms": 100
  }
}
```

```bash
npx nx run runs:build
node --env-file=envs/.env.runs dist/apps/runs/tools/runs/record-measurements.js observation.json
```

For Worker accounting, use a dedicated Worker pool per state machine ARN. Submit a complete, elapsed window
with observed `provisioned_worker_ms` summed across active replicas. Each affected run must be terminal,
and all its claimed Worker attempts must fall within that window and have processing observations under the same rates.
Use nonoverlapping windows. The importer deducts active processing time from provisioned time, prices the remainder,
and allocates it in proportion to measured processing time. It assigns any fractional nano-unit residual
deterministically. A window with no work retains the entire idle charge as unallocated infrastructure cost. A
run's `modeled_cost` already includes its `allocated_idle_cost`.

```json
{
  "kind": "worker_window",
  "window": {
    "state_machine_arn": "arn:aws:states:eu-central-1:123456789012:stateMachine:visual-cloud-attempts",
    "selection_profile_id": "40cd3a08-785a-4c0f-b321-431f08fa9d9a",
    "starts_at": "2026-12-07T10:00:00.000Z",
    "ends_at": "2026-12-07T10:05:00.000Z",
    "provisioned_worker_ms": 300000
  }
}
```

Use the selection profile ID printed by `activate-aws-profile.js` for the Worker pool. Reimporting an identical
window returns its existing ID and cost.

### BE-11 CSV runtime comparison

Run the study on a dedicated backend deployment with its own Users, Auth, Workflows, Uploads and Runs data,
file storage, AWS state machine and Worker pool. Use a Runs database whose name ends in `_research`. Apply
the normal migrations and activate the AWS CSV profile with all three environments enabled. Keep the
deployment and replica configuration fixed throughout the study and reserve the stack for this workload.
The harness activates scoped selection profiles in the research database and restores the previous profile
when each phase exits normally. It verifies the active policy through the forecast API before submitting runs.

Set `APP_ORIGIN`, `AUTH_ORIGIN`, `WORKFLOWS_ORIGIN`, `UPLOADS_ORIGIN`, `RESEARCH_RUNS_ORIGIN`,
`AWS_STATE_MACHINE_ARN`, `RESEARCH_EMAIL`, `RESEARCH_PASSWORD` and the Runs `DB_*` connection settings in a
private environment file. Use the same `APP_ORIGIN` as the deployed Auth service. Supply a deployment manifest
with `dataOrigin` (`OBSERVED` for real AWS runs or `SYNTHETIC` for a stub), the full Git SHA of each release in
`backendRevision` and `executorsRevision`, and an immutable release identifier in `deploymentRevision`. Keep the
deployed ASL, executor artifact digests, Worker replica configuration and AWS region with the release record.

```bash
npx nx run runs:build
node --env-file=.env.research dist/apps/runs/tools/runs/csv-research.js prepare study deployment.json
node --env-file=.env.research dist/apps/runs/tools/runs/csv-research.js run study CALIBRATION
node --env-file=.env.research dist/apps/runs/tools/runs/csv-research.js collect study
node --env-file=.env.research dist/apps/runs/tools/runs/csv-research.js freeze study
node --env-file=.env.research dist/apps/runs/tools/runs/csv-research.js run study EVALUATION
node --env-file=.env.research dist/apps/runs/tools/runs/csv-research.js collect study
node dist/apps/runs/tools/runs/csv-research.js report study
```

`prepare` takes a new directory. It writes the input and reference CSV bytes, hashes, workflow version and
operation IDs, policy and runtime configurations, tariff, exclusions and complete submission order to the study
directory before any timed run. Each split has independent deterministic CSVs of 1,000 and 100,000 rows,
with identical sizes and retention rates across splits. The workflow validates headers, filters `price > 10`,
renames `price` to `amount`, and exports comma-delimited CSV. Verification compares the bytes of the final
download to the frozen reference, including headers and row order.

Calibration runs each of the three fixed environments five times per size with isolated arrivals. Freeze
uses only correctly verified calibration runs from the frozen configuration. It records sample provenance by
attempt and pins the policy for evaluation. Comparable observations match runtime configuration, operation version
and exact block input size. The existing policy uses its recorded fallback order when evidence is insufficient.

Evaluation has 24 conditions before repeats (two sizes, two arrival patterns and six regimes). Isolated
conditions submit one run per round and grouped conditions submit three together. The five rounds rotate the
condition order. Each cohort reaches a terminal state before a 30-second gap and the next submission. With no
technical exclusions the schedule contains 30 calibration runs and 240 evaluation runs. If execution stops,
repeat `run` for the same phase and study directory. It reconciles saved request keys against Runs and continues
the frozen schedule. Missing submissions in a group that already started are recorded as interrupted.
`collect` can recover evidence independently.
If an API read times out, the trial retains its prior validated evidence and records the error. Use a new
study directory for an independent repetition.

Import provider timing and the observed Worker capacity through the [measurement importer](#measurements-and-modeled-cost),
then rerun `collect` and `report`. The two phase files record the observation boundaries. For a dedicated
Worker window covering a phase, use its `WORKER_ONLY` profile ID from `plan.json` and the observed provisioned
replica time over that window. The fixed Worker and automatic profiles use the same Worker configuration and
tariff. Keep windows disjoint. Missing provider durations or Worker capacity remain missing in the report.

`report.md` and `report.json` expose exclusions, pending conditions, raw trial links, correctness and separate
sample counts for median end-to-end time and mean modeled cost. Grouped aggregates require Runs to accept
every planned submission in a group. Reports retain incomplete groups with their outcomes, evidence links
and reasons for missing submissions. A trial document retains run and attempt IDs,
timestamps, decisions, raw measurements, errors and verification across collections. Calibration and evaluation
are reported separately.
