# Run execution

## Image execution

Use the BE-12 [image study](image-research.md) for the frozen comparison protocol. The new synthetic local profile is activated automatically only when upgrading the original local default. Existing deployments keep their active profile. Activate an image-capable AWS profile with `AWS_ENABLE_IMAGES=true` only after all services and executors have been upgraded. Without the flag the activation tool retains CSV-only behavior.

Runs distinguishes operations by input kind, code and version. Older snapshots with absent kinds are CSV. For images the initial forecast projects oriented dimensions and output format. Compressed intermediate sizes are unknown. For image workflows the forecast checks later blocks against the full allowed 1-byte to 10 MiB range and flags forecasts that depend on a smaller input. These multi-step estimates are LIMITED. Comparable image observations require matching dimensions, format and operation parameters, with compressed bytes within a factor of 1.25 of the observed range. This tolerance is a provisional comparison rule, and new workloads require validation. Each dispatch checks actual input metadata, format, bytes, pixels, memory and timeout. Until comparable observations cover all eligible candidates the configured fallback order applies. The synthetic time model uses 50 ms plus 120 ms/input MP and 180 ms/output MP before the processing factor. The memory heuristic reserves 128 MiB plus 12 bytes/pixel. These are engineering estimates.

## Runs API

Build and start the loopback adapter in the sibling `visual-cloud-executors` repository with
`npm run build` and `npm run start:local`. Set the Runs service origins to Workflows, Uploads, and the adapter.
Runs retries temporary local delivery errors every two seconds for up to 60 seconds from the first claim. Each HTTP dispatch has a 12-second timeout capped by the remaining window. Restarting Runs does not renew the window. Before redelivery and on expiry, Runs checks Uploads for a registered output. If it cannot verify an output at expiry, the attempt ends with EXECUTOR_ENVIRONMENT_FAILED. The AWS window remains 600 seconds.
If the adapter permanently rejects a job, the run snapshot shows a terminal failure with a safe error code and message.
Workflows accepts a JSON request up to 256 KiB. The local adapter allows 257 KiB for one block and its dispatch envelope.

| Route                                                           | Expected behavior                                                                                                                                                                                                                            |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/workflow-versions/:id/forecasts`                  | Accepts `{input_upload_id}` and returns three time and cost estimates with evidence levels and launch availability.                                                                                                                          |
| `POST /api/v1/runs`                                             | Accepts `{workflow_version_id, input_upload_id, priority, request_key, forecast_id}`. Returns `201` for a new run, `200` for an identical replay, or `409 REQUEST_KEY_CONFLICT` if the request key is reused with changed launch parameters. |
| `GET /api/v1/workflow-versions/:id/runs/by-request/:requestKey` | Restores an accepted run by request key within the session owner's workflow version.                                                                                                                                                         |
| `GET /api/v1/runs?workflow_id=:workflowId&cursor=:cursor`       | Lists runs for all versions of an owned workflow. Omit the cursor on the first request.                                                                                                                                                      |
| `GET /api/v1/runs/:id`                                          | Returns a consistent snapshot with its revision, the saved graph, block statuses, and registered file references.                                                                                                                            |
| `POST /api/v1/runs/:id/cancel`                                  | Requests cancellation of an eligible run. Returns `202` while active and a `200` snapshot once terminal.                                                                                                                                     |
| `GET /api/v1/runs/:id/events`                                   | Streams full versioned snapshots to the current session owner using Server-Sent Events.                                                                                                                                                      |
| `GET /api/v1/runs/:runId/nodes/:nodeId`                         | Returns decisions, candidate configurations, the selected candidate, and actual attempts for the block.                                                                                                                                      |

All public POST routes require a session cookie and matching `Origin`. A forecast lasts 10 minutes and applies to its owner,
published workflow version, input upload, and active selection profile. A new run with an expired or mismatched forecast
returns `409 FORECAST_STALE`. An accepted request remains replayable after expiry. Earlier local clients can still omit
`forecast_id` or send `"local"`. Those requests select runtimes under the active profile.

### Workflow run history

Auth advertises this list with `capabilities.history: true`. Deploy the Runs history migration and endpoint
before enabling the flag in Auth. Existing run detail and event routes work independently of the flag.

Call `GET /api/v1/runs?workflow_id=<workflow UUID>` with the session cookie. Use the workflow ID from
the library, not the ID of an individual version. Runs checks ownership with Workflows and reads only this
owner's runs across all versions. Archived workflows remain readable. Expired files do not affect the list.
An owned workflow with no runs, including a new copy, returns `200 {"items":[],"next_cursor":null}`.

Each page holds up to 50 runs ordered by `accepted_at DESC, run_id DESC`. Pass the returned `next_cursor`
unchanged as `&cursor=<UUID>` with the same workflow ID. A null cursor ends the list. The server resolves
the last run's exact acceptance time, including microseconds. Do not construct a cursor from timestamps.
Refresh from the first page for newer entries or changed statuses.

Example response for a two-step workflow with one failed run

```json
{
  "items": [
    {
      "run_id": "02bd3f45-0ce3-405c-a35d-b29f98dfdc15",
      "workflow_version_id": "ba77cd16-d30a-40b5-a970-9b895a3b19f2",
      "workflow_version": 2,
      "priority": "BALANCED",
      "status": "FAILED",
      "accepted_at": "2026-12-28T15:00:00.010Z",
      "started_at": "2026-12-28T15:00:00.100Z",
      "finished_at": "2026-12-28T15:00:00.300Z",
      "steps": [
        {
          "node_id": "c7188bba-dfac-4b6a-9c42-94836a20f71e",
          "operation": "validate",
          "status": "FAILED",
          "selected_environment": "WORKER"
        },
        {
          "node_id": "51ec27fc-9467-47a2-aaa4-782848623c2b",
          "operation": "export",
          "status": "SKIPPED",
          "selected_environment": null
        }
      ],
      "failure": {
        "node_id": "c7188bba-dfac-4b6a-9c42-94836a20f71e",
        "operation": "validate",
        "category": "INPUT",
        "code": "INPUT_COLUMN_MISSING",
        "safe_message": "Required column is missing"
      }
    }
  ],
  "next_cursor": null
}
```

All times use UTC. Start and finish times can be null. The status is `ACCEPTED`, `RUNNING`, `SUCCEEDED`,
`FAILED` or `CANCELLED`. Steps follow execution order. Each reports the selected environment
(`WORKER`, `LAMBDA`, `FARGATE` or null if unavailable). Selection may precede dispatch or cancellation.
Only failed runs include a non-null `failure`. Its category is `INPUT`, `OUTPUT`, `SELECTION`, `EXECUTOR`
or `UNKNOWN`. Older records can lack the failed node and operation. Unknown errors become `RUN_FAILED`.
The list omits file data, graph parameters, request keys and upstream messages. Open `GET /api/v1/runs/:id`
for details and use the current availability of each file.

| Response                 | Meaning                                                                          |
| ------------------------ | -------------------------------------------------------------------------------- |
| 400 INVALID_REQUEST      | Invalid or extra query fields, or a cursor outside the current owner's workflow. |
| 401 AUTH_REQUIRED        | Sign in again.                                                                   |
| 404 RESOURCE_UNAVAILABLE | This workflow is missing or belongs to another account.                          |
| 503 SERVICE_UNAVAILABLE  | A required service is unavailable. Retry the same page.                          |

Before rollout, run `npm run migrate:runs` to install the owner, workflow and ordering index
`runs_owner_workflow_history_idx`. Migration 1796515200019 only adds this index.

### Run cancellation

The session's `capabilities.cancellation` advertises support for new runs. Use the owner's current
`snapshot.capabilities.can_cancel` to show the action. It is true only for an opted-in run in
`ACCEPTED` or `RUNNING` with no outstanding request.

Send `POST /api/v1/runs/:id/cancel` with an empty body or `{}`. The run ID identifies the operation.

- `202` returns `{run_id, status, cancel_requested_at}`. The server has durably saved the request.
  Show cancellation in progress while the run is active. Repeating the request preserves the first timestamp
  and revision. Continue listening to SSE or reload the snapshot via GET, including after a lost response.
- `200` returns the full snapshot if the run has already finished, including when completion won the race.
  Use the latest revision. Only `run.status === 'CANCELLED'` confirms cancellation.
- `404` covers missing, foreign and ineligible runs created without cancellation support.
  Session and browser origin checks apply even to retries.

Runs serializes cancellation with claims and completion. Each state change records a revision and a replayable
snapshot. A queued job cannot start after the request commits. A claimed executor checks before reading input,
before processing it and before publishing output. Processing may continue until the next check. A publication
already in flight can finish. A successful last step or a real failure keeps its outcome and any request timestamp.
For a cancelled run, completed outputs remain in `intermediate_files`, `results` is empty and pending nodes
become `SKIPPED` with reason `RUN_CANCELLED`. An interrupted active node and its attempt become `CANCELLED`.

Runs checks Uploads for a committed output after a lost local reply and does not redispatch a cancelled request.
An unconfirmed local attempt expires as an environment failure. AWS rejects late claims and only observes
already claimed executions until a confirmed outcome or the delivery deadline. For a cancelled AWS job that
no runtime claimed, Runs returns `204` with `X-Attempt-Cancelled: true` to a matching late claim. The executor
can then close the waiting task with `CANCELLED`. An ordinary duplicate receives plain `204` and leaves the
task untouched. If no executor receives the job, Step Functions can wait for its own timeout.
Closing the browser or losing a connection never confirms cancellation.

#### Rollout

1. Apply Runs migration `1796515200016` (`npm run migrate:runs` locally). Deploy Auth and Runs with the feature off.
2. Upgrade the local adapter and all AWS executors. Set the adapter's `RUNS_ORIGIN` to the loopback Runs origin.
   Allow authenticated executor traffic to `POST /internal/v1/attempts/:id/cancellation` on the private proxy.
   Keep this route off the public proxy. The adapter uses `LOCAL_EXECUTOR_TOKEN`, AWS uses `AWS_EXECUTOR_TOKEN`.
   The environment must match the attempt. Only opted-in dispatches include `cancellation: true`.
3. Route public `POST /api/v1/runs/:id/cancel` to Runs and deploy clients that understand `CANCELLED` in run,
   node and attempt statuses, including idempotent launch responses, restored snapshots and SSE.
4. Set `RUNS_CANCELLATION=true` in both Runs and Auth. Runs pins the setting at creation. Pre-upgrade runs keep
   the original protocol. Turning the setting off stops new opt-ins. Keep the compatible executors and routes
   available while existing opted-in runs finish, and preserve support for reading their history.

### Adaptive CSV forecasts

Set `RUNS_ADAPTIVE_CSV=true` in Runs to enable the optional local model. It applies only to CSV on the built-in
local profile from the image-execution migration when every priority can launch. AWS delivery always bypasses it.
Switching this setting affects new estimates only. The runtime selector, execution and measured costs are unchanged.

**Time.** Uploads verifies the local file and returns a row count, column count and sampled numeric fraction
only on the internal forecast request. The sample covers up to 128 data records, with a 128 KiB and 256-column
bound. Uploads also looks up at most 1,000 available original CSV uploads with the same owner, size and digest.
Runs uses successful local Worker measurements from the same owner and profile. For matching content and the
same workflow version it uses the median of up to seven recent durations. For new inputs it estimates individual
steps and dispatch time from file structure, load and up to 64 prior runs. With no shape data it falls back to
recent matching durations per priority or the modeled time. Ranges in `uncertainty_note` are approximate.
File matches and calibration data stay internal.

**Cost.** The [benchmark table](../apps/runs/src/domain/selection/helpers/csv-benchmarks.ts) contains medians
from five samples per point, measured in Frankfurt on 2026-12-26. Each row gives input and output bytes and
per-runtime milliseconds and billionths of a US dollar. The model interpolates within the sampled range for
Validate, Filter (EQ and GT), Transform and Export v1. It applies the configured priority score to the simulated
Worker, Lambda and Fargate options. If any step lacks a matching range or operation, the whole graph keeps its
base cost. The simulation assumes 20 reference runs per minute and 21.1% Worker utilization. It covers compute
before tax and excludes retries and orchestration. Display these values as estimates with `LIMITED` evidence.

All three priorities can have the same Worker time and different simulated costs. The recommendation uses the
final estimates. Actual delivery still uses the configured local Worker.

### Forecast recommendations

The forecast response includes `recommended_priority` and `recommendation_reason` at the top level. Both are null
when no clear recommendation is available. Otherwise the first is `BALANCED`, `FASTEST` or `CHEAPEST`. The second is
a short English explanation for display. Older servers may omit both fields.

The server compares the final estimates for the current input and model, after any forecast adjustments.
At least two priorities must allow launch. Each allowed priority needs both a time and a cost with `MEASURED` or
`LIMITED` evidence. Blocked priorities are excluded. The recommendation is the unique priority that minimizes both
time and modeled cost, comparing all nine fractional digits before display rounding. A trade-off or a tie for the
best pair leaves both fields null. For example, with equal times and a uniquely lowest cost for `CHEAPEST`, the
response includes `"recommended_priority": "CHEAPEST"` and
`"recommendation_reason": "Lowest modeled cost at the same estimated time."`

Keep the evidence and uncertainty notes visible. The recommendation is advisory. The client keeps the user's
selection and sends that priority when creating a run. Discard the badge when the input, workflow version or
active model changes, when the forecast expires, or after `409 FORECAST_STALE`. Fetch a fresh forecast before
showing a new recommendation.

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

### Paid Worker capacity in forecasts

Profiles can opt in through `policy.workerCapacity`. The forecast and each dispatch use the same pinned policy.
Set `windowMs` to the planning window and `provisionedWorkerMs` to the sum of paid replica milliseconds in it.
For a constant pool, multiply the window by the replica count. Include paid startup, gaps and drain time.
Calibrate for the same Worker configuration, pool and expected arrivals. Count busy time in equivalent replica
milliseconds. With one active job per replica, sum its processing intervals. For concurrent slots, measure occupied
replica-equivalent time so overlapping work cannot inflate utilization. Store the closed observation totals and their
evidence reference in `load`.

The expected busy share is `u = load.busyWorkerMs / load.provisionedWorkerMs` and the idle share is `1 − u`.
Expected busy capacity in the planning window is `provisionedWorkerMs × u`. A candidate requiring `p` processing
milliseconds is allocated `ceil(p / u)` paid replica milliseconds. The model prices those milliseconds at the
Worker configuration's existing resource rates and adds the dispatch charge once. The latency estimate still uses
the end-to-end observation or duration model. The same allocation rate applies across the pool until a new
profile is activated. Preview totals sum the selected block costs and one run overhead charge.

With missing or zero busy evidence, the approximate Worker cost assigns at least one full planning window's paid
capacity to each evaluated block, with a minimum of its active time. This gives a conservative per-block planning
estimate that can compound when several blocks must use Worker. For capacity-aware Balanced and Cheapest, missing
load or incomplete timing samples trigger a fallback with Worker last in the configured order. Fastest continues to
use time evidence and the existing time-first ranking. A single eligible configured Worker remains available.
If the pool receives no work, its provisioned spend remains a pool expense.

The node details response adds optional `worker_capacity` evidence to priced Worker candidates. It exposes the
window, source and observation totals, utilization and idle share, active and paid milliseconds, and the USD idle
increment. The decision references the policy and tariff versions. The existing measurement importer still allocates
observed idle charges from completed windows. Profiles and decisions without the new fields remain readable.

For local testing, build Runs and activate a new profile from a base profile in the local Runs database.
Use new IDs for `profileId` and `policyId`. Use a new versioned profile for each changed load assumption.

```json
{
  "baseProfileId": "c7218642-5577-4a2d-b7fd-c32c2692fc79",
  "profileId": "bb2f4d94-04ce-49df-b645-8937bdda47d2",
  "policyId": "f885d99b-7437-4507-83de-402c2c29cf9c",
  "workerCapacity": {
    "windowMs": 60000,
    "provisionedWorkerMs": 60000,
    "load": {
      "sourceId": "local-calibration-window",
      "provisionedWorkerMs": 60000,
      "busyWorkerMs": 48000
    }
  }
}
```

```bash
npx nx run runs:build
node --env-file=envs/.env.runs dist/apps/runs/tools/runs/activate-worker-capacity-profile.js capacity.json
```

The local example shares Auth's browser origin at port 3000. In development, sign in through Auth on the configured
hostname, then use **Try it out** from the Runs Swagger UI on the same hostname at port 3004. In production, the
configured `APP_ORIGIN` is required. Origin failures return `403 ORIGIN_FORBIDDEN`.

With the executor built in the sibling checkout, run `npm run test:runs:local` for the PostgreSQL and HTTP integration
test. Set `BE06_EXECUTOR_DIST` to the executor's `dist` directory if the checkout is elsewhere.

### AWS delivery

Set `AWS_STATE_MACHINE_ARN` and `AWS_EXECUTOR_TOKEN` in the Runs environment to enable AWS delivery for
new runs. Run the migrations and activate the CSV selection profile for the deployed executor stack.
The deployment and acceptance procedures are in the [executor runbook](https://github.com/andreikanavalausdc/visual-cloud-executors/blob/main/infra/README.md).

Runs pins the state machine ARN when it accepts a run and stores the selected environment on each attempt.
Delivery uses a Standard execution named by the attempt UUID. The private claim endpoint issues the typed job
once, to the selected environment. Runs verifies the output registered in Uploads and can use it even if the
Step Functions callback was lost. Runs created before AWS was enabled keep local delivery.

### Measurements and modeled cost

`GET /api/v1/runs/:id` and the run's SSE snapshots include `measurements` after completion. The node details endpoint
includes the observations for each attempt. Missing fields are `null`. Partial import fills empty fields and preserves
recorded values, including zero. After completion, a supplement creates a new revision that can be replayed over SSE.

Run duration is server time from acceptance to completion. The executor measures attempt processing from input
retrieval through output registration. CPU seconds use the process CPU delta during block computation. Peak memory and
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

See the [BE-11 CSV runtime comparison](csv-research.md) for study commands.
