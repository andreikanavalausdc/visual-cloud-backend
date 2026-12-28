# Visual Cloud Backend

NestJS services for publishing CSV and image workflows, registering files, and executing versioned graphs. Runs provides
runtime forecasts, local and AWS attempt delivery, live snapshots over SSE, and execution measurements.

CSV workflows also accept [JSON imports](docs/api.md#json-import-for-a-csv-workflow). Apply the Uploads migration
1796515200017 before upgrading Uploads, then update Auth and the connected frontend. JSON is converted to CSV on upload.

[File access](docs/api.md#file-retention) expires 720 hours after each file's creation. Back up the Uploads
database and storage directory together. Apply Uploads migration 1796515200018 before deploying Uploads, Runs
and the browser. Review old records first. Undated files at least 30 days old become inaccessible on migration.
The migration keeps explicit deadlines and does not remove any bytes.

BE-12 adds static JPEG and PNG processing with sharp. Install optional native dependencies on the target platform. Apply the new Workflows, Uploads and Runs migrations before enabling image jobs. Upgrade executors together with the services. See [HTTP contracts](docs/api.md) and the [image study](docs/image-research.md).

## Services

| Service                                       | Port | Responsibility                                                  |
| --------------------------------------------- | ---- | --------------------------------------------------------------- |
| [Auth](apps/auth/src/app.module.ts)           | 3000 | Email verification, login, sessions and profile changes         |
| [Users](apps/users/src/app.module.ts)         | 3001 | Account lookup and credential verification                      |
| [Workflows](apps/workflows/src/app.module.ts) | 3002 | Versioned operation catalog and immutable workflow publication  |
| [Uploads](apps/uploads/src/app.module.ts)     | 3003 | Verified CSV storage, download, and attempt output registration |
| [Runs](apps/runs/src/app.module.ts)           | 3004 | Forecasts, durable delivery, snapshots, SSE, and measurements   |

Services listen on loopback by default. Application features live in `apps/<service>/src/domain/` and
integrations in `modules/`. Shared HTTP setup and cross-service contracts live in `libs/`. Migration,
provisioning, and research commands live in `tools/`.

## Quick start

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
The first startup creates the Users tables and functions. The Users role reads `app.users` and can call the
registration, verification, password reset and profile functions. Auth owns its separate database and runs the session
migrations. Workflows, Uploads, and Runs provision their databases and roles from `envs/.env.db`
before applying migrations. For an existing volume, add any missing `WORKFLOWS_DB_*`, `UPLOADS_DB_*`, and `RUNS_DB_*`
settings to your current `envs/.env.db`. Set the same browser `APP_ORIGIN` in Auth, Workflows, Uploads, and Runs. Set
`AUTH_ORIGIN` to the reachable Auth service origin. Set `UPLOADS_STORAGE_DIR` to a private absolute directory. Use the
token command above to generate `UPLOADS_INTERNAL_TOKEN` for Uploads, Runs, and the local executor. Generate a separate
`LOCAL_EXECUTOR_TOKEN` for Runs and the local executor.
`npm run docker:down` stops the container and preserves the named volume.

### Optional registration and adaptive CSV forecasts

Both switches default to off. Set them in the corresponding service environment and restart the service.
The settings are independent of the browser hostname.

- To allow [self-registration](docs/api.md#self-registration), install the Users function first and then set
  `AUTH_SELF_REGISTRATION=true` in `envs/.env.auth`. All users must verify their email before signing in.
- To use [adaptive CSV forecasts](docs/runs.md#adaptive-csv-forecasts) with the default local Worker profile,
  deploy Uploads and Runs together and set `RUNS_ADAPTIVE_CSV=true` in `envs/.env.runs`.
- For [run cancellation](docs/runs.md#run-cancellation), migrate Runs and upgrade the executors, proxy and client
  before setting `RUNS_CANCELLATION=true` in both Auth and Runs. The default is off.
  AWS delivery, image workflows and custom profiles retain their existing estimates.

A fresh Compose volume installs the registration function during initialization. For an existing Compose volume,
start PostgreSQL, then run this command from the backend root. It updates the function and grants in a single
transaction. It is safe to repeat and preserves all users. Keep the existing volume.

```sh
docker compose --env-file envs/.env.db exec -T postgres sh -c 'psql -X -v ON_ERROR_STOP=1 --single-transaction --username "$POSTGRES_USER" --dbname "$USERS_DB_DATABASE" --file /opt/visual-cloud/postgres/install-registration.sql'
```

For a managed PostgreSQL instance run the same [psql script](docker/postgres/install-registration.sql) as the
Users database owner with `USERS_DB_USERNAME` set to the Users service role. Use `-X -v ON_ERROR_STOP=1 --single-transaction`.
Keep the adjacent [function definition](docker/postgres/users-open-registration.sql) beside the script.
To disable either feature, set its flag to `false` and restart the corresponding service.

### Mandatory email verification and profiles

Email verification applies to **all** accounts, including existing users and accounts created by
`npm run provision:user`. There is no verification switch. `AUTH_SELF_REGISTRATION` only controls creation of
new accounts. The first upgrade to mandatory verification (BE-14.8) revokes existing browser sessions once.
The subsequent password reset upgrade (BE-14.9) preserves verified sessions, users, profiles and workflows.

The migration sends no messages. Existing users request their first email through the resend endpoint.
Before upgrading, check that each user, including each test account, has a reachable mailbox. Prepare the
[confirmation screen](docs/api.md#email-verification) and configure the Auth environment.

- Set `APP_ORIGIN` to the browser origin. Set `AUTH_SES_FROM` to a single email address covered by a verified
  Amazon SES identity in `AUTH_SES_REGION`. Check [SES sandbox restrictions](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html)
  for recipients in that region. Disable link tracking for these messages.
- Give the Auth runtime [permission to send](https://docs.aws.amazon.com/ses/latest/dg/control-user-access.html)
  with `ses:SendEmail` for that identity. Auth uses the SDK credential chain. Keep credentials outside the repository.
- Forward `POST /api/v1/auth/email-verification/resend` and `POST /api/v1/auth/email-verification/confirm` to
  Auth alongside login and `POST /api/v1/auth/profile`. Serve `/verify-email` from the web app. Preserve the
  browser Origin and client IP. Keep internal Users endpoints private and disable logging of request bodies.

Fresh Docker volumes install verification, profiles and password recovery automatically. For an existing database, stop Auth
and Users before the upgrade. Run the following against the Users database, even if registration is closed.

```sh
docker compose --env-file envs/.env.db exec -T postgres sh -c 'psql -X -v ON_ERROR_STOP=1 --single-transaction --username "$POSTGRES_USER" --dbname "$USERS_DB_DATABASE" --file /opt/visual-cloud/postgres/install-password-reset.sql'
```

For managed PostgreSQL run [install-password-reset.sql](docker/postgres/install-password-reset.sql)
with `psql -X -v ON_ERROR_STOP=1 --single-transaction` as the Users database owner. Set `USERS_DB_USERNAME`
to the Users role. Keep the adjacent SQL files together. The installer includes email verification, password reset
and the versioned profile function. It replaces the old two-argument profile writer. Repeating the installer
preserves verification timestamps, credential versions and profiles.

Apply the Auth migrations before accepting traffic. For local Compose use `npm run migrate:auth`.
For an existing managed Auth database, run the built `dist/apps/auth/tools/auth/migrate.js` with the Auth
database environment. Deploy Users and Auth together. Internal profile calls now require the session's credential
version. Do not reopen traffic on builds that omit mandatory verification or credential version checks.

### Password recovery

The [password reset flow](docs/api.md#password-recovery) shares the Auth SES sender and region. To pause new
recovery messages set `AUTH_PASSWORD_RESET_EMAILS=false` in the Auth environment and restart Auth. The default
is enabled. This setting leaves email verification and redemption of existing reset links available.

Forward `GET /api/v1/auth/password-reset`, `POST /api/v1/auth/password-reset/request` and
`POST /api/v1/auth/password-reset/confirm` to Auth. Serve the web app at `/reset-password`, including direct
navigation from a mail client. Keep request bodies and URL fragments out of logs and analytics.

Auth and Users start at credential version zero. Resetting the password, changing the address, deactivating an
account or removing verification increments its version and invalidates outstanding reset links. Users checks
the version on every session lookup and profile write. Auth removes older session rows after reset. A failed
cleanup cannot authorize a stale session, even if a concurrent login inserted it after cleanup.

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

With the services running, request the Auth session route from a second terminal. Expect HTTP 401 with
`AUTH_REQUIRED`. Use `curl.exe` in Windows PowerShell if needed.

```sh
curl -i http://127.0.0.1:3000/api/v1/auth/session
```

Fill in `envs/.env.provision` and run `npm run provision:user` to create a test account. Request a verification
message through the resend endpoint and confirm the address before signing in. The CLI sends no mail.
The integration tests use a fake SES transport and require no SES account. To execute a CSV run, follow the
[local executor setup](docs/runs.md#runs-api).

## Swagger

Start the services with `npm run serve:all` (Nx) or `npm run start:all` (PM2).

| API       | Swagger UI                      | OpenAPI JSON                         |
| --------- | ------------------------------- | ------------------------------------ |
| Auth      | <http://127.0.0.1:3000/swagger> | <http://127.0.0.1:3000/swagger/json> |
| Users     | <http://127.0.0.1:3001/swagger> | <http://127.0.0.1:3001/swagger/json> |
| Workflows | <http://127.0.0.1:3002/swagger> | <http://127.0.0.1:3002/swagger/json> |
| Uploads   | <http://127.0.0.1:3003/swagger> | <http://127.0.0.1:3003/swagger/json> |
| Runs      | <http://127.0.0.1:3004/swagger> | <http://127.0.0.1:3004/swagger/json> |

In Auth Swagger, use **Try it out** to call `POST /api/v1/auth/login` with a verified account, then call
`GET /api/v1/auth/session`, `POST /api/v1/auth/logout`, and `GET /api/v1/auth/session` again. Expect
`200 → 200 → 204 → 401`. The browser stores and sends the HttpOnly cookie. For login and logout, open Swagger
from the exact `APP_ORIGIN`, including the host and port. The example uses `127.0.0.1`.

With the local example settings, sign in through Auth Swagger, then open Uploads Swagger on the same hostname
at port 3003. Use **Try it out** on `POST /api/v1/uploads` with a CSV and a UUID request key. In development,
Uploads accepts its own loopback origin when `APP_ORIGIN` is HTTP on that hostname.

The Users UI is read-only. Its internal endpoints still require the service bearer token. The apps disable Swagger
UI and OpenAPI JSON when `NODE_ENV=production`.

## Checks

```sh
npm run format:check
npm run lint
npm run typecheck
npm run build
npm test
npm run test:runs:local
```

`npm test` covers Users, Auth, Workflows, and Uploads with isolated PostgreSQL databases.
`npm run test:runs:local` runs Runs and Selection with the compiled
[visual-cloud-executors](https://github.com/andreikanavalausdc/visual-cloud-executors) sibling checkout.
Set `BE06_EXECUTOR_DIST` to its build directory when using a different location. The Runs suite includes
a local Step Functions stub.

## More documentation

### Service APIs

[Auth](docs/api.md#auth-api) · [Workflows](docs/api.md#workflows-api) · [Uploads](docs/api.md#uploads-api)

### Runs API

[Run execution, SSE, and AWS delivery](docs/runs.md)

### Measurements and modeled cost

[Collect measurements and import observations](docs/runs.md#measurements-and-modeled-cost)

### BE-11 CSV runtime comparison

[Prepare, run, and report a CSV study](docs/csv-research.md)
