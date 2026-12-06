# Visual Cloud Backend

NestJS backend for Visual Cloud Platform in an Nx workspace. Users verifies credentials, and Auth manages browser sessions.

## Workspace

| Location                                                     | Responsibility                                                                          |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| [`apps/users`](apps/users/src/app.module.ts)                 | Users application. Account lookup, password verification, and the internal profile API. |
| [`apps/auth`](apps/auth/src/app.module.ts)                   | Auth application. Login, session lookup, logout, and the client for Users.              |
| [`libs/bootstrap`](libs/bootstrap/src/http.ts)               | Shared NestJS HTTP bootstrap, request handling, and error responses.                    |
| [`libs/shared`](libs/shared/src/contracts/users.contract.ts) | Shared configuration, database shutdown, and the Users transport contract.              |
| `tools/`                                                     | Database migrations and local provisioning commands.                                    |
| [`test/`](test/auth.test.mts)                                | Integration tests for Users and Auth over HTTP and PostgreSQL.                          |

Each application has its own `main.ts`, `app.module.ts`, and `configs/`. Feature code lives in
`apps/<service>/src/domain/<feature>/`, with controllers, services, repositories, and entities grouped by role.
Application-specific integrations live under `modules/`.

## Run Users and Auth

Use Node.js 24 or later and Docker with the Compose plugin. Run the commands from the repository root.

| Local file            | Example                                              | Used by                                                    |
| --------------------- | ---------------------------------------------------- | ---------------------------------------------------------- |
| `envs/.env.db`        | [Database](envs/examples/.env.example.db)            | Compose, local account provisioning, and integration tests |
| `envs/.env.users`     | [Users](envs/examples/.env.example.users)            | Users                                                      |
| `envs/.env.auth`      | [Auth](envs/examples/.env.example.auth)              | Auth and its migrations                                    |
| `envs/.env.provision` | [Test account](envs/examples/.env.example.provision) | Optional account details for `npm run provision:user`      |

Copy the examples to the local file paths shown above and replace their placeholders. The services read
`DB_HOST`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD`, and `DB_DATABASE`. Match their database names and credentials to
the corresponding `USERS_DB_*` and `AUTH_DB_*` values in `envs/.env.db`. Use the same
`USERS_INTERNAL_TOKEN` in Users and Auth.
Generate it with `node -p "require('node:crypto').randomBytes(32).toString('base64url')"`.

Run `npm ci` once. The lockfile provides the workspace versions of Nx and PM2. In Windows PowerShell, use `npm.cmd`
when script execution policy blocks `npm`.

Compose starts one PostgreSQL 17 container on `127.0.0.1:5434`, with separate databases and roles for each application.
The first startup creates `app.users`. The Users role can read that table. The Auth role owns its own database and
runs the session migration. `npm run docker:down` stops the container and preserves the named volume.

### Foreground with Nx

```sh
npm run serve:all
```

Nx starts PostgreSQL, builds both apps, applies the Auth migration, and streams their logs.
Press Ctrl+C to stop the services. For a single app, use `npm run start:users` or `npm run start:auth`.

### Background with PM2

```sh
npm run start:all
npm exec -- pm2 status
npm exec -- pm2 logs visual-cloud-auth --lines 50
npm run stop:all
```

The start command prepares PostgreSQL and the builds through Nx, then starts `visual-cloud-users` and
`visual-cloud-auth` from the ecosystem file. The stop command targets both processes. [PM2 configuration](ecosystem.config.js).
Choose one launch mode at a time because they use the same ports.

Users listens on `127.0.0.1:3001` and Auth on `127.0.0.1:3000` by default. Auth calls Users over loopback HTTP using
the shared internal token.

### Verify the setup

1. Run `npm ci`, `npm exec -- nx show projects`, and `npm run build`. Look for the `users` and `auth` projects.
2. Run `npm run serve:all`. In another terminal, run
   `curl.exe -i http://127.0.0.1:3000/api/v1/auth/session` on Windows. Expect `401 AUTH_REQUIRED` for an anonymous request.
3. Stop the foreground launch with Ctrl+C. Run `npm run start:all` and check that both `visual-cloud-*` processes are
   online in `npm exec -- pm2 status`. Repeat the session request and expect the same response.
4. Run `npm test -- --outputStyle=stream` to check a successful login, invalid credentials, session persistence across restart, and rejection
   of the old cookie after logout. To repeat the flow manually, fill in `envs/.env.provision` and run
   `npm run provision:user`. The provisioning command starts PostgreSQL if necessary and creates the account using
   the local administrator from `envs/.env.db`.
5. Run `npm run stop:all`. Use `npm run docker:down` when you also want to stop PostgreSQL.

## Swagger

Start the services with `npm run serve:all` (Nx) or `npm run start:all` (PM2).

| API   | Swagger UI                      | OpenAPI JSON                         |
| ----- | ------------------------------- | ------------------------------------ |
| Auth  | <http://127.0.0.1:3000/swagger> | <http://127.0.0.1:3000/swagger/json> |
| Users | <http://127.0.0.1:3001/swagger> | <http://127.0.0.1:3001/swagger/json> |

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
and roles on exit.
