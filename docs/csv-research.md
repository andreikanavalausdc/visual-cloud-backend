# BE-11 CSV runtime comparison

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

Import provider timing and the observed Worker capacity through the [measurement importer](runs.md#measurements-and-modeled-cost),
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
