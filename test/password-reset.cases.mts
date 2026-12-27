import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import type { TestContext } from 'node:test';

import type { SendEmailCommand } from '@aws-sdk/client-sesv2';
import type { DataSource } from 'typeorm';
import { z } from 'zod';

import authAppModule from '../apps/auth/src/app.module.js';
import type { AuthEnvironment } from '../apps/auth/src/configs/schema.config.js';
import authSession from '../apps/auth/src/domain/session/entities/session.schema.js';
import users from '../apps/users/src/domain/user/entities/user.schema.js';
import { assertResponse, readOpenApi, responseSchema } from './openapi-response.mjs';

type Credentials = { email: string; password: string };
interface Settings {
  settings: AuthEnvironment;
  authData: DataSource;
  usersAdmin: DataSource;
  credentials: Credentials;
  other: Credentials;
}
const secret = () => randomBytes(32).toString('base64url');

export async function verifyPasswordReset(
  t: TestContext,
  { settings, authData, usersAdmin, credentials, other }: Settings,
) {
  const messages: SendEmailCommand[] = [];
  let fail = false;
  async function start(enabled?: 'true' | 'false') {
    const app = await authAppModule.createAuthApp(
      { ...settings, AUTH_PASSWORD_RESET_EMAILS: enabled },
      {
        send: (command) => {
          if (fail) return Promise.reject(new Error('Simulated provider failure with sensitive detail'));
          messages.push(command);
          return Promise.resolve();
        },
      },
    );
    t.after(() => app.close());
    await app.listen(0, '127.0.0.1');
    return (await app.getUrl()) + '/api/v1/auth/';
  }

  const auth = await start();
  const off = await start('false');
  const origin = { Origin: settings.APP_ORIGIN };
  const internal = { Authorization: 'Bearer ' + settings.USERS_INTERNAL_TOKEN };
  const usersApi = settings.USERS_ORIGIN + '/internal/v1/users/';
  const post = (path: string, data: object, headers: Record<string, string> = origin) =>
    fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(data),
    });
  const request = (email: string, base = auth) => post(base + 'password-reset/request', { email });
  const confirm = (token: string, newPassword: string, base = auth) =>
    post(base + 'password-reset/confirm', { token, new_password: newPassword });
  const session = (Cookie: string) => fetch(auth + 'session', { headers: { Cookie } });
  const profile = (Cookie: string) => post(auth + 'profile', { display_name: 'Forbidden edit' }, { ...origin, Cookie });
  const { email } = credentials;
  const accounts = usersAdmin.getRepository(users.userSchema);
  const sessions = authData.getRepository(authSession.sessionSchema);
  const { id, credentialVersion } = await accounts.findOneByOrFail({ email });
  const ageToken = () =>
    usersAdmin.query("UPDATE app.password_resets SET issued_at=issued_at-interval '61 seconds' WHERE user_id=$1", [id]);

  function takeToken() {
    assert.equal(messages.length, 1);
    const input = messages.shift()?.input;
    assert.equal(input?.FromEmailAddress, settings.AUTH_SES_FROM);
    assert.deepEqual(input?.Destination, { ToAddresses: [email] });
    const body = input?.Content?.Simple?.Body?.Text?.Data;
    assert.ok(body && body.includes('30 minutes') && !body.includes(credentials.password));
    const line = body.split('\n').find((value) => value.startsWith(settings.APP_ORIGIN + '/reset-password#token='));
    assert.ok(line);
    const url = new URL(line);
    const token = new URLSearchParams(url.hash.slice(1)).get('token');
    assert.ok(token && /^[A-Za-z0-9_-]{43}$/.test(token) && !url.search);
    return token;
  }
  async function check(response: Response, status: number, code?: string) {
    assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('set-cookie'), null);
    if (status === 204) {
      assert.equal(await response.text(), '');
      return;
    }
    const error = z
      .object({ error: z.object({ code: z.string(), retryable: z.boolean() }) })
      .parse(await response.json()).error;
    assert.equal(error.code, code);
    if (status === 429) {
      assert.ok(error.retryable);
      assert.match(response.headers.get('retry-after') ?? '', /^(?:[1-9]|[1-5][0-9]|60)$/);
    }
  }
  async function login(input: Credentials) {
    const response = await post(auth + 'login', input);
    assert.equal(response.status, 200);
    const cookie = response.headers.get('set-cookie')?.split(';')[0];
    assert.ok(cookie);
    assert.ok(!(await response.text()).includes('credential_version'));
    return cookie;
  }

  await t.test('BE-14.9 origin, strict inputs, internal auth and version checks', async () => {
    for (const { action, body } of [
      { action: 'request', body: { email } },
      { action: 'confirm', body: { token: secret(), new_password: secret() } },
    ]) {
      const url = auth + 'password-reset/' + action;
      await check(await post(url, body, {}), 403, 'ORIGIN_FORBIDDEN');
      await check(await post(url, body, { Origin: 'https://other.example.test' }), 403, 'ORIGIN_FORBIDDEN');
      await check(await post(url, { ...body, extra: true }), 400, 'INVALID_REQUEST');
      assert.equal((await fetch(url)).status, 404);
    }
    await check(await request('invalid'), 400, 'INVALID_REQUEST');
    await check(await confirm('bad', secret()), 400, 'INVALID_REQUEST');
    for (const action of ['issue', 'confirm']) {
      const path = usersApi + 'password-reset/' + action;
      await check(await post(path, {}), 401, 'AUTH_REQUIRED');
      await check(await post(path, { token: secret(), new_password: secret() }, internal), 400, 'INVALID_REQUEST');
    }
    for (const headers of [
      internal,
      { ...internal, 'X-Credential-Version': '-1' },
      { ...internal, 'X-Credential-Version': '2147483648' },
    ]) {
      await check(await fetch(usersApi + id, { headers }), 400, 'INVALID_REQUEST');
      await check(await post(usersApi + id + '/profile', { display_name: 'test' }, headers), 400, 'INVALID_REQUEST');
    }
    const paths = await readOpenApi(settings.USERS_ORIGIN);
    const verified: unknown = await (await post(usersApi + 'verify-credentials', credentials, internal)).json();
    assertResponse(responseSchema(paths, '/internal/v1/users/verify-credentials', 'post', 200), verified);
    assert.equal(z.object({ credential_version: z.number() }).parse(verified).credential_version, credentialVersion);
    assert.equal(messages.length, 0);
  });

  await t.test('BE-14.9 neutral requests, disabled delivery and cooldown across instances', async () => {
    for (const { base, enabled } of [
      { base: auth, enabled: true },
      { base: off, enabled: false },
    ]) {
      const response = await fetch(base + 'password-reset');
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await response.json(), { enabled });
    }
    await check(await request(email, off), 204);
    await check(await request('unknown@example.test'), 204);
    assert.equal(messages.length, 0);
    assert.deepEqual(await usersAdmin.query('SELECT 1 FROM app.password_resets WHERE user_id=$1', [id]), []);
    const parallel = await start('true');
    const results = await Promise.all([request(' ' + email.toUpperCase() + ' '), request(email, parallel)]);
    for (const response of results) await check(response, 204);
    const token = takeToken();
    const digest = createHash('sha256')
      .update('password-reset:' + token)
      .digest('hex');
    assert.deepEqual(
      await usersAdmin.query(
        "SELECT token_hash=$1 AS matches,expires_at-issued_at=interval '30 minutes' AS lifetime FROM app.password_resets WHERE user_id=$2",
        [digest, id],
      ),
      [{ matches: true, lifetime: true }],
    );
    await check(await request(email), 204);
    assert.equal(messages.length, 0);
    await check(await post(auth + 'email-verification/confirm', { token }), 410, 'EMAIL_VERIFICATION_INVALID');
    await ageToken();
    await check(await request(email), 204);
    const replaced = takeToken();
    assert.ok(replaced !== token);
    await check(await confirm(token, secret()), 410, 'PASSWORD_RESET_INVALID');
    await usersAdmin.query(
      "UPDATE app.password_resets SET issued_at=issued_at-interval '31 minutes', expires_at=expires_at-interval '31 minutes' WHERE user_id=$1",
      [id],
    );
    await check(await confirm(replaced, secret()), 410, 'PASSWORD_RESET_INVALID');
    await check(await request(email), 204);
    await check(await request(email), 429, 'PASSWORD_RESET_RATE_LIMITED');
  });

  const newPassword = secret();
  await t.test('BE-14.9 a single redemption changes the password and revokes only the target sessions', async () => {
    const token = takeToken();
    const first = await login(credentials);
    const second = await login(credentials);
    const unrelated = await login(other);
    for (const value of ['a'.repeat(13) + '😀', 'a'.repeat(1025)]) {
      await check(await confirm(token, value), 400, 'INVALID_REQUEST');
    }
    assert.equal((await session(first)).status, 200);
    const [left, right] = await Promise.all([confirm(token, newPassword), confirm(token, newPassword)]);
    await check(left.status === 204 ? left : right, 204);
    await check(left.status === 410 ? left : right, 410, 'PASSWORD_RESET_INVALID');
    await check(await confirm(token, secret()), 410, 'PASSWORD_RESET_INVALID');
    await check(await confirm(secret(), secret()), 429, 'PASSWORD_RESET_RATE_LIMITED');
    assert.equal(await sessions.countBy({ userId: id }), 0);
    await check(await session(first), 401, 'AUTH_REQUIRED');
    await check(await profile(second), 401, 'AUTH_REQUIRED');
    assert.equal((await session(unrelated)).status, 200);
    await check(await post(auth + 'login', credentials), 401, 'INVALID_CREDENTIALS');
    const fresh = await login({ email, password: newPassword });
    const row = await accounts.findOneByOrFail({ id });
    assert.ok(row.emailVerifiedAt);
    assert.equal(row.credentialVersion, credentialVersion + 1);
    assert.deepEqual(await usersAdmin.query('SELECT 1 FROM app.password_resets WHERE user_id=$1', [id]), []);

    // Simulate an old login whose insert finished after cleanup in the other database.
    for (const cookie of [first, second]) {
      const tokenHash = createHash('sha256')
        .update(cookie.slice(cookie.indexOf('=') + 1))
        .digest('hex');
      await sessions.insert({ tokenHash, userId: id, credentialVersion, expiresAt: new Date(Date.now() + 60_000) });
    }
    await check(await session(first), 401, 'AUTH_REQUIRED');
    await check(await profile(second), 401, 'AUTH_REQUIRED');
    assert.equal((await accounts.findOneByOrFail({ id })).displayName, row.displayName);
    assert.equal((await session(fresh)).status, 200);
  });

  await t.test('BE-14.9 failed delivery is private and paused delivery preserves an issued link', async (context) => {
    const retry = await start('true');
    const logs: string[] = [];
    const log = context.mock.method(console, 'error', (...values: unknown[]) => {
      logs.push(values.map(String).join(' '));
    });
    fail = true;
    try {
      await check(await request(email, retry), 204);
      assert.ok(logs.length === 1 && logs[0] === 'Auth: password reset email delivery failed');
    } finally {
      fail = false;
      log.mock.restore();
    }
    await ageToken();
    await check(await request(email, retry), 204);
    const token = takeToken();
    await ageToken();
    await check(await request(email, off), 204);
    assert.equal(messages.length, 0);
    const replacement = secret();
    await check(await confirm(token, replacement, off), 204);
    await check(await post(auth + 'login', { email, password: newPassword }), 401, 'INVALID_CREDENTIALS');
    await login({ email, password: replacement });
    await check(await request(email, retry), 204);
    const oldToken = takeToken();
    await accounts.update({ id }, { isActive: false });
    await check(await request(email, retry), 204);
    await accounts.update({ id }, { isActive: true });
    await check(await confirm(oldToken, secret(), retry), 410, 'PASSWORD_RESET_INVALID');
    await accounts.update({ id }, { email: 'unverified@example.test' });
    await check(await request('unverified@example.test', retry), 204);
    assert.equal(messages.length, 0);
  });
}
