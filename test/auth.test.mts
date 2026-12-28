import 'reflect-metadata';

import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import type { SendEmailCommand } from '@aws-sdk/client-sesv2';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DataSource } from 'typeorm';
import { z } from 'zod';

import authAppModule from '../apps/auth/src/app.module.js';
import authDatabase from '../apps/auth/src/configs/auth-data-source.js';
import authConfig from '../apps/auth/src/configs/schema.config.js';
import registrationRateLimit from '../apps/auth/src/domain/auth/helpers/registration-rate-limit.js';
import authSession from '../apps/auth/src/domain/session/entities/session.schema.js';
import usersAppModule from '../apps/users/src/app.module.js';
import usersDatabase from '../apps/users/src/configs/users-data-source.js';
import account from '../apps/users/src/domain/user/entities/user.schema.js';
import accountPassword from '../apps/users/src/modules/password-hashing/password.js';
import databaseConfig from '../libs/shared/src/configs/database.config.js';
import { takeVerification, verifyEmail } from './email-verification.cases.mjs';
import { verifyPasswordReset } from './password-reset.cases.mjs';
import { verifyProfile } from './profile.cases.mjs';
import { registerWorkflowCases } from './workflows.cases.mjs';

const browserOrigin = 'http://127.0.0.1:3800';
const publicProfile = { id: randomUUID(), email: 'be03@example.test', username: 'be03' };
const password = randomBytes(24).toString('base64url');
const credentials = { email: publicProfile.email, password };

function jsonBody(payload: object): RequestInit {
  return {
    method: 'POST',
    headers: { Origin: browserOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  };
}

async function errorCode(response: Response, status: number): Promise<string> {
  assert.equal(response.status, status);
  const body: unknown = await response.json();
  return z.object({ error: z.object({ code: z.string() }) }).parse(body).error.code;
}

function sessionCookie(response: Response): string {
  const header = response.headers.get('set-cookie');
  assert.ok(header);
  assert.match(header, /^vcp_session=[A-Za-z0-9_-]{43}; /);
  assert.match(header, /HttpOnly/i);
  assert.match(header, /SameSite=Lax/i);
  assert.match(header, /Max-Age=28800/i);
  const [cookie] = header.split(';');
  assert.ok(cookie);
  return cookie;
}

await test('registration caps attempts across clients and releases both limits at the window boundary', () => {
  const limit = new registrationRateLimit.RegistrationRateLimit();
  for (let i = 0; i < 20; i++) assert.equal(limit.reserve('client-' + (i % 4), 0), 0);
  assert.equal(limit.reserve('new-client', 59_999), 1);
  assert.equal(limit.reserve('client-0', 60_000), 0);
  assert.equal(limit.reserve('new-client', 60_000), 0);
});

await test('BE-03 Users and Auth over HTTP with isolated PostgreSQL databases', async (t) => {
  const base = databaseConfig.databaseEnvironment.parse(process.env);
  const suffix = randomBytes(6).toString('hex');
  const usersDb = 'be03_users_' + suffix;
  const authDb = 'be03_auth_' + suffix;
  const usersRole = { username: 'be03_users_role_' + suffix, password: randomBytes(24).toString('hex') };
  const authRole = { username: 'be03_auth_role_' + suffix, password: randomBytes(24).toString('hex') };
  const admin = await new DataSource({
    type: 'postgres',
    ...databaseConfig.databaseOptions(base),
    synchronize: false,
  }).initialize();
  const createdDatabases: string[] = [];
  const createdRoles: string[] = [];
  const apps = new Set<NestExpressApplication>();
  const connections: DataSource[] = [];
  t.after(async () => {
    const closed = await Promise.allSettled([
      ...Array.from(apps, (app) => app.close()),
      ...connections.map((connection) => connection.destroy()),
    ]);
    try {
      for (const name of createdDatabases) {
        await admin.query('DROP DATABASE ' + name);
      }
      for (const name of createdRoles) {
        await admin.query('DROP ROLE ' + name);
      }
    } finally {
      await admin.destroy();
    }
    for (const result of closed) {
      if (result.status === 'rejected') {
        throw new Error('Failed to close a test service or database', { cause: result.reason });
      }
    }
  });

  for (const role of [usersRole, authRole]) {
    await admin.query('CREATE ROLE ' + role.username + " LOGIN PASSWORD '" + role.password + "'");
    createdRoles.push(role.username);
  }
  for (const { database, role } of [
    { database: usersDb, role: usersRole.username },
    { database: authDb, role: authRole.username },
  ]) {
    await admin.query('CREATE DATABASE ' + database + (database === authDb ? ' OWNER ' + role : ''));
    createdDatabases.push(database);
    await admin.query('REVOKE CONNECT ON DATABASE ' + database + ' FROM PUBLIC');
    await admin.query('GRANT CONNECT ON DATABASE ' + database + ' TO ' + role);
  }

  const usersSettings = {
    ...base,
    DB_DATABASE: usersDb,
    DB_USERNAME: usersRole.username,
    DB_PASSWORD: usersRole.password,
  };
  const authDatabaseSettings = {
    ...base,
    DB_DATABASE: authDb,
    DB_USERNAME: authRole.username,
    DB_PASSWORD: authRole.password,
  };
  const usersAdmin = await usersDatabase.usersDataSource({ ...base, DB_DATABASE: usersDb }).initialize();
  connections.push(usersAdmin);
  await usersAdmin.query(await readFile('docker/postgres/users.sql', 'utf8'));
  await usersAdmin.query('GRANT USAGE ON SCHEMA app TO ' + usersRole.username);
  await usersAdmin.query('GRANT SELECT ON app.users TO ' + usersRole.username);
  const profiles = usersAdmin.getRepository(account.userSchema);
  const passwordHash = await accountPassword.hashPassword(password);
  await usersAdmin.query('INSERT INTO app.users (id,email,username,password_hash) VALUES ($1,$2,$3,$4)', [
    publicProfile.id,
    publicProfile.email,
    publicProfile.username,
    passwordHash,
  ]);
  await t.test('BE-14.8 keeps legacy users unverified and restricts token access', async () => {
    const sql = await readFile('docker/postgres/users-email-verification.sql', 'utf8');
    await usersAdmin.query(sql);
    await usersAdmin.query(
      'GRANT EXECUTE ON FUNCTION app.issue_email_verification(text,text), app.confirm_email(text) TO ' +
        usersRole.username,
    );
    await usersAdmin.query(sql);
    const privileges: unknown = await usersAdmin.query(
      `SELECT has_table_privilege($1, 'app.email_verifications', 'SELECT,INSERT,UPDATE,DELETE') AS direct,
              has_function_privilege($1, 'app.issue_email_verification(text,text)', 'EXECUTE') AS issue,
              has_function_privilege($2, 'app.issue_email_verification(text,text)', 'EXECUTE') AS other_issue,
              has_function_privilege($1, 'app.confirm_email(text)', 'EXECUTE') AS confirm,
              has_function_privilege($2, 'app.confirm_email(text)', 'EXECUTE') AS other_confirm`,
      [usersRole.username, authRole.username],
    );
    assert.deepEqual(privileges, [
      { direct: false, issue: true, other_issue: false, confirm: true, other_confirm: false },
    ]);
  });
  await t.test('BE-14.9 permits reset functions only through the Users role without table access', async () => {
    const sql = await readFile('docker/postgres/users-password-reset.sql', 'utf8');
    await usersAdmin.query(sql);
    await usersAdmin.query(
      'GRANT EXECUTE ON FUNCTION app.issue_password_reset(text,text),app.reset_password(text,text) TO ' +
        usersRole.username,
    );
    await usersAdmin.query(sql);
    const privileges: unknown = await usersAdmin.query(
      `SELECT has_table_privilege($1, 'app.password_resets', 'SELECT,INSERT,UPDATE,DELETE') AS direct,
              has_function_privilege($1, 'app.issue_password_reset(text,text)', 'EXECUTE') AS issue,
              has_function_privilege($2, 'app.issue_password_reset(text,text)', 'EXECUTE') AS other_issue,
              has_function_privilege($1, 'app.reset_password(text,text)', 'EXECUTE') AS confirm,
              has_function_privilege($2, 'app.reset_password(text,text)', 'EXECUTE') AS other_confirm`,
      [usersRole.username, authRole.username],
    );
    assert.deepEqual(privileges, [
      { direct: false, issue: true, other_issue: false, confirm: true, other_confirm: false },
    ]);
  });
  await t.test('BE-14.5 upgrades existing accounts without direct writes or public profile grants', async () => {
    const sql = await readFile('docker/postgres/users-profile.sql', 'utf8');
    await usersAdmin.query(sql);
    await usersAdmin.query('GRANT EXECUTE ON FUNCTION app.update_profile(uuid,jsonb,integer) TO ' + usersRole.username);
    await usersAdmin.query(sql);
    const privileges: unknown = await usersAdmin.query(
      `SELECT has_any_column_privilege($1, 'app.users', 'UPDATE') AS can_update,
              has_table_privilege($1, 'app.users', 'INSERT') AS can_insert,
              has_function_privilege($1, 'app.update_profile(uuid,jsonb,integer)', 'EXECUTE') AS can_edit,
              has_function_privilege($2, 'app.update_profile(uuid,jsonb,integer)', 'EXECUTE') AS other_role`,
      [usersRole.username, authRole.username],
    );
    assert.deepEqual(privileges, [{ can_update: false, can_insert: false, can_edit: true, other_role: false }]);
    assert.deepEqual(await profiles.findOneByOrFail({ id: publicProfile.id }), {
      ...publicProfile,
      isActive: true,
      emailVerifiedAt: null,
      credentialVersion: 0,
      displayName: null,
      avatarColor: null,
    });
    assert.deepEqual(
      await usersAdmin.query('SELECT * FROM app.update_profile($1,$2,0)', [
        publicProfile.id,
        { display_name: 'Pending' },
      ]),
      [],
    );
  });

  const authData = await authDatabase.authDataSource(authDatabaseSettings).initialize();
  connections.push(authData);
  const [initial, verification] = authData.migrations;
  assert.ok(initial && verification);
  const legacy = new DataSource({ ...authData.options, migrations: [initial.constructor] });
  await legacy.initialize();
  try {
    assert.equal((await legacy.runMigrations()).length, 1);
    await legacy.query('INSERT INTO public.auth_sessions(token_hash,user_id,expires_at) VALUES ($1,$2,$3)', [
      randomBytes(32).toString('hex'),
      publicProfile.id,
      new Date(Date.now() + 60_000),
    ]);
  } finally {
    await legacy.destroy();
  }
  const sessions = authData.getRepository(authSession.sessionSchema);
  await t.test(
    'BE-14.9 upgrades verified-era sessions at version zero after BE-14.8 clears legacy cookies',
    async () => {
      const previous = await new DataSource({
        ...authData.options,
        migrations: [initial.constructor, verification.constructor],
      }).initialize();
      const hash = randomBytes(32).toString('hex');
      try {
        assert.equal((await previous.runMigrations()).length, 1);
        assert.deepEqual(await previous.query('SELECT 1 FROM public.auth_sessions'), []);
        await previous.query(
          "INSERT INTO public.auth_sessions(token_hash,user_id,expires_at) VALUES ($1,$2,now()+interval '1 hour')",
          [hash, publicProfile.id],
        );
      } finally {
        await previous.destroy();
      }
      assert.equal((await authData.runMigrations()).length, 1);
      assert.equal((await authData.runMigrations()).length, 0);
      assert.equal((await sessions.findOneByOrFail({ tokenHash: hash })).credentialVersion, 0);
      await sessions.delete({ tokenHash: hash });
    },
  );
  assert.equal(await sessions.count(), 0);
  const internalToken = randomBytes(32).toString('base64url');
  const usersApp = await usersAppModule.createUsersApp({
    ...usersSettings,
    USERS_INTERNAL_TOKEN: internalToken,
    APP_PORT: 3001,
  });
  apps.add(usersApp);
  await usersApp.listen(0, '127.0.0.1');
  const usersOrigin = await usersApp.getUrl();
  const authSettings = {
    ...authDatabaseSettings,
    APP_ORIGIN: browserOrigin,
    USERS_ORIGIN: usersOrigin,
    AUTH_SES_REGION: 'us-east-1',
    AUTH_SES_FROM: 'no-reply@example.test',
    USERS_INTERNAL_TOKEN: internalToken,
    APP_PORT: 3000,
  };
  await t.test('BE-14.8 requires a sender and region even with registration disabled', () => {
    assert.ok(authConfig.authEnvironment.safeParse(authSettings).success);
    for (const invalid of [
      { AUTH_SES_FROM: undefined },
      { AUTH_SES_FROM: 'bad' },
      { AUTH_SES_REGION: undefined },
      { AUTH_SES_REGION: 'bad' },
    ]) {
      assert.equal(authConfig.authEnvironment.safeParse({ ...authSettings, ...invalid }).success, false);
    }
  });
  const messages: SendEmailCommand[] = [];
  let failDelivery = false;
  const transport = {
    send: (command: SendEmailCommand) => {
      if (failDelivery) return Promise.reject(new Error('Simulated provider failure with sensitive detail'));
      messages.push(command);
      return Promise.resolve();
    },
  };
  let authApp = await authAppModule.createAuthApp(authSettings, transport);
  apps.add(authApp);
  await authApp.listen(0, '127.0.0.1');
  let authOrigin = await authApp.getUrl();
  const authFetch = (path: string, init?: RequestInit): Promise<Response> =>
    fetch(authOrigin + '/api/v1/auth/' + path, init);

  await t.test('Swagger publishes separate contracts for public Auth and internal Users', async () => {
    const operation = z.object({
      security: z.array(z.record(z.string(), z.array(z.string()))).optional(),
      responses: z.record(z.string(), z.unknown()),
    });
    const specification = z.object({
      openapi: z.string(),
      paths: z.record(z.string(), z.record(z.string(), operation)),
      components: z.object({ securitySchemes: z.record(z.string(), z.unknown()) }),
    });

    for (const { origin, title } of [
      { origin: authOrigin, title: 'Visual Cloud Auth API' },
      { origin: usersOrigin, title: 'Visual Cloud Users API' },
    ]) {
      const ui = await fetch(origin + '/swagger');
      assert.equal(ui.status, 200);
      assert.ok((await ui.text()).includes(title));
    }

    const auth = specification.parse(await (await fetch(authOrigin + '/swagger/json')).json());
    assert.deepEqual(Object.keys(auth.paths).sort(), [
      '/api/v1/auth/email-verification/confirm',
      '/api/v1/auth/email-verification/resend',
      '/api/v1/auth/login',
      '/api/v1/auth/logout',
      '/api/v1/auth/password-reset',
      '/api/v1/auth/password-reset/confirm',
      '/api/v1/auth/password-reset/request',
      '/api/v1/auth/profile',
      '/api/v1/auth/register',
      '/api/v1/auth/registration',
      '/api/v1/auth/session',
    ]);
    assert.ok(auth.paths['/api/v1/auth/registration']?.get?.responses['200']);
    assert.ok(auth.paths['/api/v1/auth/password-reset']?.get?.responses['200']);
    for (const action of ['confirm', 'request']) {
      const responses = auth.paths['/api/v1/auth/password-reset/' + action]?.post?.responses;
      for (const status of [204, 400, 403, 413, 429, 503]) assert.ok(responses?.[status]);
      assert.equal(Boolean(responses?.['410']), action === 'confirm');
      assert.ok(z.object({ headers: z.object({ 'Retry-After': z.object({}) }) }).safeParse(responses?.['429']).success);
    }
    for (const action of ['confirm', 'resend']) {
      const responses = auth.paths['/api/v1/auth/email-verification/' + action]?.post?.responses;
      for (const status of [204, 400, 403, 413, 429, 503]) assert.ok(responses?.[status]);
      assert.equal(Boolean(responses?.['410']), action === 'confirm');
      assert.ok(z.object({ headers: z.object({ 'Retry-After': z.object({}) }) }).safeParse(responses?.['429']).success);
    }
    assert.ok(
      JSON.stringify(auth.paths['/api/v1/auth/login']?.post?.responses['403']).includes('EMAIL_VERIFICATION_REQUIRED'),
    );
    const signup = auth.paths['/api/v1/auth/register']?.post?.responses;
    for (const status of [204, 400, 403, 404, 409, 429]) assert.ok(signup?.[status]);
    assert.ok(z.object({ headers: z.object({ 'Retry-After': z.object({}) }) }).safeParse(signup?.['429']).success);
    assert.deepEqual(auth.paths['/api/v1/auth/session']?.get?.security, [{ session: [] }]);
    assert.deepEqual(auth.paths['/api/v1/auth/profile']?.post?.security, [{ session: [] }]);
    const profile = auth.paths['/api/v1/auth/profile']?.post?.responses;
    for (const status of [200, 400, 401, 403, 413, 503]) assert.ok(profile?.[status]);
    assert.deepEqual(Object.keys(auth.paths['/api/v1/auth/logout']?.post?.responses ?? {}).sort(), [
      '204',
      '403',
      '500',
    ]);
    assert.equal(z.object({ name: z.string() }).parse(auth.components.securitySchemes.session).name, 'vcp_session');

    const usersResponse = await fetch(usersOrigin + '/swagger/json');
    assert.equal(usersResponse.status, 200);
    const usersJson = await usersResponse.text();
    assert.ok(!usersJson.includes(internalToken));
    const users = specification.parse(JSON.parse(usersJson));
    assert.deepEqual(Object.keys(users.paths).sort(), [
      '/internal/v1/users/email-verification/confirm',
      '/internal/v1/users/email-verification/issue',
      '/internal/v1/users/password-reset/confirm',
      '/internal/v1/users/password-reset/issue',
      '/internal/v1/users/register',
      '/internal/v1/users/verify-credentials',
      '/internal/v1/users/{id}',
      '/internal/v1/users/{id}/profile',
    ]);
    assert.deepEqual(users.paths['/internal/v1/users/register']?.post?.security, [{ 'users-internal': [] }]);
    assert.deepEqual(users.paths['/internal/v1/users/{id}']?.get?.security, [{ 'users-internal': [] }]);
    assert.deepEqual(users.paths['/internal/v1/users/{id}/profile']?.post?.security, [{ 'users-internal': [] }]);
  });

  const signup = {
    email: 'be04-other@example.test',
    username: 'be04-other',
    password: randomBytes(24).toString('base64url'),
  };
  await t.test('registration is off by default and the internal endpoint requires a service token', async () => {
    const flag = await authFetch('registration');
    assert.equal(flag.status, 200);
    assert.deepEqual(await flag.json(), { enabled: false });
    assert.equal(await errorCode(await authFetch('register', jsonBody(signup)), 404), 'RESOURCE_UNAVAILABLE');
    const internal = await fetch(usersOrigin + '/internal/v1/users/register', jsonBody(signup));
    assert.equal(await errorCode(internal, 401), 'AUTH_REQUIRED');
    assert.equal(await profiles.count(), 1);
  });

  await t.test('rejects anonymous access and protects the internal Users endpoint', async () => {
    assert.equal(await errorCode(await authFetch('session'), 401), 'AUTH_REQUIRED');
    const internal = await fetch(usersOrigin + '/internal/v1/users/' + publicProfile.id);
    assert.equal(await errorCode(internal, 401), 'AUTH_REQUIRED');
    await assert.rejects(
      usersDatabase.usersDataSource({ ...authDatabaseSettings, DB_DATABASE: usersDb }).initialize(),
      {
        code: '42501',
      },
    );
  });

  await t.test('wrong passwords and unknown accounts return the same error without creating a session', async () => {
    for (const input of [
      { ...credentials, password: 'incorrect' },
      { ...credentials, email: 'missing@example.test' },
    ]) {
      const response = await authFetch('login', jsonBody(input));
      assert.equal(response.headers.get('set-cookie'), null);
      assert.equal(await errorCode(response, 401), 'INVALID_CREDENTIALS');
    }
    assert.equal(await sessions.count(), 0);
  });

  await verifyEmail(t, {
    usersAdmin,
    authOrigin,
    usersOrigin,
    browserOrigin,
    messages,
    credentials,
    userId: publicProfile.id,
    internalToken,
  });
  assert.equal(await sessions.count(), 0);
  let cookie = '';
  await t.test('prepared account signs in and only the token hash is stored', async () => {
    const response = await authFetch('login', jsonBody({ ...credentials, email: ' BE03@example.test ' }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('access-control-allow-origin'), browserOrigin);
    cookie = sessionCookie(response);
    const body: unknown = await response.json();
    const profile = z
      .object({
        user: z.unknown(),
        capabilities: z.object({
          registration: z.boolean(),
          workflow_management: z.literal(true),
          json_to_csv: z.literal(true),
          history: z.literal(true),
          cancellation: z.literal(false),
        }),
      })
      .parse(body);
    assert.deepEqual(profile.user, publicProfile);
    assert.equal(profile.capabilities.registration, false);
    const token = cookie.slice(cookie.indexOf('=') + 1);
    const stored = await sessions.findOneByOrFail({ userId: publicProfile.id });
    assert.equal(stored.tokenHash, createHash('sha256').update(token).digest('hex'));
    assert.notEqual(stored.tokenHash, token);
    assert.equal((await authFetch('session', { headers: { Cookie: cookie } })).status, 200);
  });

  await t.test('a session survives an Auth restart and logout rejects replay of its cookie', async () => {
    await authApp.close();
    apps.delete(authApp);
    authApp = await authAppModule.createAuthApp(authSettings, transport);
    apps.add(authApp);
    await authApp.listen(0, '127.0.0.1');
    authOrigin = await authApp.getUrl();
    const response = await authFetch('session', { headers: { Cookie: cookie } });
    assert.equal(response.status, 200);
    z.object({ capabilities: z.object({ history: z.literal(true) }) }).parse(await response.json());

    const forgedLogout = await authFetch('logout', {
      method: 'POST',
      headers: { Origin: 'https://other.example.test', Cookie: cookie },
    });
    assert.equal(await errorCode(forgedLogout, 403), 'ORIGIN_FORBIDDEN');
    assert.equal(await sessions.count(), 1);

    const logout = await authFetch('logout', { method: 'POST', headers: { Origin: browserOrigin, Cookie: cookie } });
    assert.equal(logout.status, 204);
    assert.match(logout.headers.get('set-cookie') ?? '', /^vcp_session=; /);
    assert.equal(await sessions.count(), 0);
    assert.equal(await errorCode(await authFetch('session', { headers: { Cookie: cookie } }), 401), 'AUTH_REQUIRED');
  });

  await t.test('successful re-login rotates the token and expired or inactive sessions are rejected', async () => {
    const init = jsonBody(credentials);
    const first = sessionCookie(await authFetch('login', init));
    const rotated = sessionCookie(
      await authFetch('login', {
        ...init,
        headers: { Origin: browserOrigin, 'Content-Type': 'application/json', Cookie: first },
      }),
    );
    assert.notEqual(rotated, first);
    assert.equal(await errorCode(await authFetch('session', { headers: { Cookie: first } }), 401), 'AUTH_REQUIRED');
    await sessions.update({ userId: publicProfile.id }, { expiresAt: new Date(0) });
    assert.equal(await errorCode(await authFetch('session', { headers: { Cookie: rotated } }), 401), 'AUTH_REQUIRED');

    const active = sessionCookie(await authFetch('login', init));
    await profiles.update({ id: publicProfile.id }, { isActive: false });
    const denied = await authFetch('profile', {
      ...jsonBody({ display_name: 'Inactive' }),
      headers: { Origin: browserOrigin, 'Content-Type': 'application/json', Cookie: active },
    });
    assert.equal(await errorCode(denied, 401), 'AUTH_REQUIRED');
    assert.equal((await profiles.findOneByOrFail({ id: publicProfile.id })).displayName, null);
    assert.equal(await errorCode(await authFetch('session', { headers: { Cookie: active } }), 401), 'AUTH_REQUIRED');
    assert.equal(await sessions.count(), 0);
    assert.equal(await errorCode(await authFetch('login', init), 401), 'INVALID_CREDENTIALS');
  });

  await t.test('registration upgrades existing Users without granting table writes or public execution', async () => {
    const sql = await readFile('docker/postgres/users-open-registration.sql', 'utf8');
    await usersAdmin.query(sql);
    await usersAdmin.query('GRANT EXECUTE ON FUNCTION app.register_account(text, text, text) TO ' + usersRole.username);
    await usersAdmin.query(sql);
    const privileges: unknown = await usersAdmin.query(
      `SELECT has_table_privilege($1, 'app.users', 'INSERT') AS can_insert,
              has_function_privilege($1, 'app.register_account(text,text,text)', 'EXECUTE') AS can_register,
              has_function_privilege($2, 'app.register_account(text,text,text)', 'EXECUTE') AS other_role`,
      [usersRole.username, authRole.username],
    );
    assert.deepEqual(privileges, [{ can_insert: false, can_register: true, other_role: false }]);
    assert.equal(await profiles.count(), 1);
  });

  await authApp.close();
  apps.delete(authApp);
  authApp = await authAppModule.createAuthApp(
    { ...authSettings, AUTH_SELF_REGISTRATION: 'true', RUNS_CANCELLATION: 'true' },
    transport,
  );
  apps.add(authApp);
  await authApp.listen(0, '127.0.0.1');
  authOrigin = await authApp.getUrl();

  await t.test('open registration requires the browser origin and strict account fields', async () => {
    const flag = await authFetch('registration');
    assert.equal(flag.status, 200);
    assert.equal(flag.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await flag.json(), { enabled: true });
    const forged = await authFetch('register', {
      ...jsonBody(signup),
      headers: { Origin: 'https://other.example.test', 'Content-Type': 'application/json' },
    });
    assert.equal(await errorCode(forged, 403), 'ORIGIN_FORBIDDEN');
    for (const invalid of [
      { email: 'invalid' },
      { username: '-invalid' },
      { username: 'ab' },
      { username: 'a'.repeat(33) },
      { password: 'a'.repeat(13) + '😀' },
      { password: 'a'.repeat(1025) },
      { confirm_password: signup.password },
    ]) {
      assert.equal(
        await errorCode(await authFetch('register', jsonBody({ ...signup, ...invalid })), 400),
        'INVALID_REQUEST',
      );
    }
    assert.equal(await profiles.count(), 1);
  });

  await t.test(
    'concurrent signup creates one active normalized account and no session, and throttles duplicates',
    async () => {
      const normalized = { ...signup, email: ' BE04-OTHER@EXAMPLE.TEST ', username: ' Be04-Other ' };
      const [left, right] = await Promise.all([
        authFetch('register', jsonBody(signup)),
        authFetch('register', jsonBody(normalized)),
      ]);
      assert.deepEqual([left.status, right.status].sort(), [204, 409]);
      const created = left.status === 204 ? left : right;
      assert.equal(created.headers.get('cache-control'), 'no-store');
      assert.equal(created.headers.get('set-cookie'), null);
      assert.equal(await created.text(), '');
      assert.equal(await errorCode(left.status === 409 ? left : right, 409), 'REGISTRATION_UNAVAILABLE');
      for (const duplicate of [
        { email: signup.email, username: 'other-user', password },
        { email: 'new@example.test', username: signup.username, password },
        { email: publicProfile.email, username: 'different', password: signup.password },
      ]) {
        assert.equal(
          await errorCode(await authFetch('register', jsonBody(duplicate)), 409),
          'REGISTRATION_UNAVAILABLE',
        );
      }
      const throttled = await authFetch(
        'register',
        jsonBody({ ...signup, email: 'another@example.test', username: 'another' }),
      );
      assert.equal(throttled.status, 429);
      assert.match(throttled.headers.get('retry-after') ?? '', /^(?:[1-9]|[1-5][0-9]|60)$/);
      z.object({ error: z.object({ code: z.literal('REGISTRATION_RATE_LIMITED'), retryable: z.literal(true) }) }).parse(
        await throttled.json(),
      );
      assert.equal(await sessions.count(), 0);
      assert.equal(await profiles.count(), 2);
      const profile = await profiles.findOneByOrFail({ email: signup.email });
      assert.equal(profile.username, signup.username);
      assert.equal(profile.isActive, true);
    },
  );

  await t.test(
    'BE-14.8 registration sends one message, requires confirmation, and never starts a session automatically',
    async () => {
      const token = takeVerification(messages, signup.email, browserOrigin);
      const pending = await authFetch('login', jsonBody({ email: signup.email, password: signup.password }));
      assert.equal(pending.headers.get('set-cookie'), null);
      assert.equal(await errorCode(pending, 403), 'EMAIL_VERIFICATION_REQUIRED');
      const confirm = await authFetch('email-verification/confirm', jsonBody({ token }));
      assert.equal(confirm.status, 204);
      assert.equal(confirm.headers.get('set-cookie'), null);
      assert.equal(await sessions.count(), 0);
      for (const email of [signup.email, publicProfile.email]) {
        const response = await authFetch('email-verification/resend', jsonBody({ email }));
        assert.equal(response.status, 204);
        assert.equal(await response.text(), '');
      }
      assert.equal(messages.length, 0);
    },
  );
  await profiles.update({ id: publicProfile.id }, { isActive: true });
  await t.test('BE-14.8 registration rolls back when the first token cannot be issued', async () => {
    const newUser = { ...signup, email: 'rollback@example.test', username: 'rollback' };
    const digest = randomBytes(32).toString('hex');
    await usersAdmin.query(
      'INSERT INTO app.email_verifications(user_id,email,token_hash,issued_at,expires_at) VALUES ($1,$2,$3,now(),now())',
      [publicProfile.id, publicProfile.email, digest],
    );
    try {
      const request = jsonBody({ ...newUser, token_hash: digest });
      const response = await fetch(usersOrigin + '/internal/v1/users/register', {
        ...request,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + internalToken },
      });
      assert.equal(await errorCode(response, 500), 'INTERNAL_ERROR');
      assert.equal(await profiles.countBy({ email: newUser.email }), 0);
    } finally {
      await usersAdmin.query('DELETE FROM app.email_verifications WHERE user_id=$1', [publicProfile.id]);
    }
  });
  await verifyProfile(t, {
    authOrigin,
    usersOrigin,
    browserOrigin,
    credentials,
    otherCredentials: signup,
    internalToken,
  });
  assert.deepEqual(await usersAdmin.query('SELECT password_hash FROM app.users WHERE id=$1', [publicProfile.id]), [
    { password_hash: passwordHash },
  ]);

  await t.test('BE-04 Workflows over HTTP with real Users, Auth and PostgreSQL', async (workflowTests) => {
    const database = 'be04_workflows_' + suffix;
    await admin.query('CREATE DATABASE ' + database + ' OWNER ' + authRole.username);
    createdDatabases.push(database);
    await admin.query('REVOKE CONNECT ON DATABASE ' + database + ' FROM PUBLIC');
    const owner = sessionCookie(await authFetch('login', jsonBody(credentials)));
    const login = await authFetch('login', jsonBody({ email: signup.email, password: signup.password }));
    assert.equal(login.status, 200);
    const other = sessionCookie(login);
    const session = await authFetch('session', { headers: { Cookie: other } });
    const registered = z.object({
      user: z.strictObject({ id: z.uuid(), email: z.literal(signup.email), username: z.literal(signup.username) }),
      capabilities: z.object({
        registration: z.literal(true),
        cancellation: z.literal(true),
        history: z.literal(true),
      }),
    });
    assert.deepEqual(registered.parse(await session.json()), registered.parse(await login.json()));

    await registerWorkflowCases(workflowTests, {
      config: {
        ...authDatabaseSettings,
        DB_DATABASE: database,
        APP_ORIGIN: browserOrigin,
        AUTH_ORIGIN: authOrigin,
        APP_PORT: 3002,
      },
      cookie: owner,
      otherCookie: other,
      signIn: async () => sessionCookie(await authFetch('login', jsonBody(credentials))),
      logout: async (session = owner) => {
        const response = await authFetch('logout', {
          method: 'POST',
          headers: { Origin: browserOrigin, Cookie: session },
        });
        assert.equal(response.status, 204);
      },
    });
  });

  await t.test(
    'BE-14.8 an email change revokes verification, provider failure stays private and resend recovers',
    async (context) => {
      const first = 'first-change@example.test';
      const second = 'second-change@example.test';
      const id = publicProfile.id;
      const oldSession = sessionCookie(await authFetch('login', jsonBody(credentials)));
      const otherSession = sessionCookie(await authFetch('login', jsonBody(credentials)));
      await profiles.update({ id }, { email: first });
      assert.equal((await profiles.findOneByOrFail({ id })).emailVerifiedAt, null);
      assert.equal(
        await errorCode(await authFetch('session', { headers: { Cookie: oldSession } }), 401),
        'AUTH_REQUIRED',
      );
      const edit = await authFetch('profile', {
        ...jsonBody({ display_name: 'Not allowed' }),
        headers: { Origin: browserOrigin, Cookie: otherSession, 'Content-Type': 'application/json' },
      });
      assert.equal(await errorCode(edit, 401), 'AUTH_REQUIRED');
      const resend = (email: string) => authFetch('email-verification/resend', jsonBody({ email }));
      const confirm = (token: string) => authFetch('email-verification/confirm', jsonBody({ token }));
      const logs: string[] = [];
      const log = context.mock.method(console, 'error', (...values: unknown[]) => {
        logs.push(values.map(String).join(' '));
      });
      failDelivery = true;
      try {
        const response = await resend(first);
        assert.equal(response.status, 204);
        assert.equal(await response.text(), '');
        assert.equal(messages.length, 0);
        assert.ok(logs.length === 1 && logs[0] === 'Auth: verification email delivery failed');
      } finally {
        failDelivery = false;
        log.mock.restore();
      }
      await usersAdmin.query(
        "UPDATE app.email_verifications SET issued_at=issued_at-interval '61 seconds' WHERE user_id=$1",
        [id],
      );
      assert.equal((await resend(first)).status, 204);
      const token = takeVerification(messages, first, browserOrigin);
      await profiles.update({ id }, { isActive: false });
      assert.equal(await errorCode(await confirm(token), 410), 'EMAIL_VERIFICATION_INVALID');
      await profiles.update({ id }, { email: second, isActive: true });
      assert.equal(await errorCode(await confirm(token), 410), 'EMAIL_VERIFICATION_INVALID');
      assert.equal((await resend(second)).status, 204);
      assert.equal((await confirm(takeVerification(messages, second, browserOrigin))).status, 204);
      assert.ok((await profiles.findOneByOrFail({ id })).emailVerifiedAt);
    },
  );

  await t.test('BE-14.9 password recovery with isolated Auth instances', async (resetTests) => {
    const owner = await profiles.findOneByOrFail({ id: publicProfile.id });
    await verifyPasswordReset(resetTests, {
      settings: authSettings,
      authData,
      usersAdmin,
      credentials: { email: signup.email, password: signup.password },
      other: { email: owner.email, password },
    });
  });
});
