# Visual Cloud Backend

NestJS backend for Visual Cloud Platform in an Nx workspace. Users verifies credentials, Auth manages browser sessions,
and Workflows validates and publishes immutable versions of sequential CSV graphs.

## Workspace

| Location                                                     | Responsibility                                                                          |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| [`apps/users`](apps/users/src/app.module.ts)                 | Users application. Account lookup, password verification, and the internal profile API. |
| [`apps/auth`](apps/auth/src/app.module.ts)                   | Auth application. Login, session lookup, logout, and the client for Users.              |
| [`apps/workflows`](apps/workflows/src/app.module.ts)         | CSV operation catalog, graph validation, and versioned workflow storage.                |
| [`libs/bootstrap`](libs/bootstrap/src/http.ts)               | Shared NestJS HTTP bootstrap, request handling, and error responses.                    |
| [`libs/shared`](libs/shared/src/contracts/users.contract.ts) | Shared configuration, database shutdown, and the Users transport contract.              |
| `tools/`                                                     | Database migrations and local provisioning commands.                                    |
| [`test/`](test/auth.test.mts)                                | Integration tests for Users, Auth, and Workflows over HTTP and PostgreSQL.              |

Each application has its own `main.ts`, `app.module.ts`, and `configs/`. Feature code lives in
`apps/<service>/src/domain/<feature>/`, with controllers, services, repositories, and entities grouped by role.
Application-specific integrations live under `modules/`.

## Run Users, Auth, and Workflows

Use Node.js 24 or later and Docker with the Compose plugin. Run the commands from the repository root.

| Local file            | Example                                              | Used by                                                    |
| --------------------- | ---------------------------------------------------- | ---------------------------------------------------------- |
| `envs/.env.db`        | [Database](envs/examples/.env.example.db)            | Compose, local account provisioning, and integration tests |
| `envs/.env.users`     | [Users](envs/examples/.env.example.users)            | Users                                                      |
| `envs/.env.auth`      | [Auth](envs/examples/.env.example.auth)              | Auth and its migrations                                    |
| `envs/.env.workflows` | [Workflows](envs/examples/.env.example.workflows)    | Workflows and its migrations                               |
| `envs/.env.provision` | [Test account](envs/examples/.env.example.provision) | Optional account details for `npm run provision:user`      |

Copy the examples to the local file paths shown above and replace their placeholders. The services read
`DB_HOST`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD`, and `DB_DATABASE`. Match their database names and credentials to
the corresponding `USERS_DB_*`, `AUTH_DB_*`, and `WORKFLOWS_DB_*` values in `envs/.env.db`. Use the same
`USERS_INTERNAL_TOKEN` in Users and Auth.
Generate it with `node -p "require('node:crypto').randomBytes(32).toString('base64url')"`.

Run `npm ci` once. The lockfile provides the workspace versions of Nx and PM2. In Windows PowerShell, use `npm.cmd`
when script execution policy blocks `npm`.

Compose starts one PostgreSQL 17 container on `127.0.0.1:5434`, with separate databases and roles for each application.
The first startup creates `app.users`. The Users role can read that table. The Auth role owns its own database and
runs the session migration. The Workflows migration command first provisions its database and role using `envs/.env.db`.
For an existing volume, add the three `WORKFLOWS_DB_*` settings to the current `envs/.env.db`. Provisioning can run again
against that volume. Set `APP_ORIGIN` to the same browser origin in Auth and Workflows. Set `AUTH_ORIGIN` in Workflows
to the reachable Auth service origin. `npm run docker:down` stops the container and preserves the named volume.

### Foreground with Nx

```sh
npm run serve:all
```

Nx starts PostgreSQL, builds the three apps, applies the Auth and Workflows migrations, and streams their logs.
Press Ctrl+C to stop the services. For a single app, use `npm run start:users`, `npm run start:auth`, or `npm run start:workflows`.

### Background with PM2

```sh
npm run start:all
npm exec -- pm2 status
npm exec -- pm2 logs visual-cloud-auth --lines 50
npm run stop:all
```

The start command prepares PostgreSQL and the builds through Nx, then starts `visual-cloud-users`, `visual-cloud-auth`,
and `visual-cloud-workflows` from the ecosystem file. The stop command targets those three processes. [PM2 configuration](ecosystem.config.js).
Choose one launch mode at a time because they use the same ports.

Users listens on `127.0.0.1:3001` and Auth on `127.0.0.1:3000` by default. Auth calls Users over loopback HTTP using
the shared internal token. Workflows listens on `127.0.0.1:3002` and verifies the session through Auth. For local browser
requests, use the same hostname for Auth and Workflows, such as `127.0.0.1`, and send credentials to both services.
Route both APIs through the same public origin when deploying behind a reverse proxy.

### Verify the setup

1. Run `npm ci`, `npm exec -- nx show projects`, and `npm run build`. Look for the `users`, `auth`, and `workflows` projects.
2. Run `npm run serve:all`. In another terminal, run
   `curl.exe -i http://127.0.0.1:3000/api/v1/auth/session` on Windows. Expect `401 AUTH_REQUIRED` for an anonymous request.
3. Stop the foreground launch with Ctrl+C. Run `npm run start:all` and check that all three `visual-cloud-*` processes are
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

In Auth Swagger, use **Try it out** to call `POST /api/v1/auth/login` with a provisioned account, then call
`GET /api/v1/auth/session`, `POST /api/v1/auth/logout`, and `GET /api/v1/auth/session` again. Expect
`200 → 200 → 204 → 401`. The browser stores and sends the HttpOnly cookie. For login and logout, open Swagger
from the exact `APP_ORIGIN`, including the host and port. The example uses `127.0.0.1`.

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
