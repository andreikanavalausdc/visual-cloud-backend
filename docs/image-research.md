# BE-12 image study

The frozen protocol is `BE-12-IMAGE-v2`. Reuse the [dedicated research deployment and manifest conventions](csv-research.md). Use a separate directory and research database, all three routes, an image-enabled profile with cost model v2, and the same Worker accounting policy. Preserve the BE-11 artifacts and CSV CLI. Keep local evidence labelled SYNTHETIC. Real runs require a separately authorized deployment.

## Plan

Generate four deterministic RGB fixtures with independent calibration and evaluation seeds. Each split has one 1600 × 1200 and one 4800 × 3600 PNG. Store the input PNG, source and reference hashes, expected raw RGB, sharp and libvips versions. These are controlled synthetic inputs. Real photographs can compress differently.

The fixed graph fits inside 800 × 600, emits PNG, then exports JPEG at quality 85. Compare decoded sRGB against the analytical 800 × 600 pattern. Both dimensions and format must match. The pilot uses a seed outside both study splits. Global RGB MAE thresholds are 0.6 for PNG and 1.6 for JPEG. Maximum 16 × 16 tile MAE thresholds are 7 and 10. Verification also checks alpha, an asymmetric marker and the JPEG quantization and 4:4:4 profile. Validate these criteria on the target release before the study. Freeze these rules before evaluation. Record checksums, lengths and errors for both downloads.

Calibration uses 2 sizes × 3 fixed routes × 5 isolated repeats. Evaluation uses 2 sizes × 2 arrival patterns × 6 modes, with five rounds per condition. A group has three submissions. The full schedule has 30 calibration and 240 evaluation submissions when all routes qualify. Retain exclusions, incomplete groups, failures and fallback decisions. Use the same 30 s isolation gap as BE-11.

## Reproduction

Build with `npm run build`. Use the deployment manifest and private environment described for CSV. Use a fresh directory. Only the report command runs offline.

```bash
cli=dist/apps/runs/tools/runs/image-research.js
node --env-file=.env.research "$cli" prepare image-study deployment.json
node --env-file=.env.research "$cli" run image-study CALIBRATION
node --env-file=.env.research "$cli" collect image-study
node --env-file=.env.research "$cli" freeze image-study
node --env-file=.env.research "$cli" run image-study EVALUATION
node --env-file=.env.research "$cli" collect image-study
node "$cli" report image-study
```

Check plan.sha256, exclusions and calibration coverage before evaluation. Freeze requires 30 verified runs with 60 measured attempts and nine configuration-specific groups. It records a separate checksum and a readiness summary. Each source observation is pinned by its index and digest. On load, the CLI checks the pinned observations and recomputes the sample groups and metrics. Keep every observation when copying the archive. Restore missing measurements before starting evaluation. Samples are grouped by runtime configuration, operation identity, oriented input and output dimensions, formats and JPEG quality. Evaluation never trains the selector.

Preserve the plan, frozen calibration and sources, trial files, archived forecasts, deployment manifest and both reports. The offline report validates each forecast reference and lists missing or invalid forecasts. Later download errors can retain a previous image check for the same verified artifact chain. A new checksum mismatch fails verification. The image report distinguishes complete conditions from partial evidence and evaluates both v2 thresholds before rounding. BA §2.4 requires separate accounting evidence. Trial nodes contain attempt input/output sizes and timestamps. Image checks include measured artifact bytes. These values do not measure billed storage duration, transfer, logging or request counts. Keep those unknown unless independently observed. Preserve provider evidence separately for a future versioned accounting model. Do not mix it into v2 or revise the original CSV baseline.
