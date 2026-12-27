import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import type { TestContext } from 'node:test';

import type { SendEmailCommand } from '@aws-sdk/client-sesv2';
import type { DataSource } from 'typeorm';
import { z } from 'zod';

import { assertResponse, readOpenApi, responseSchema } from './openapi-response.mjs';

export function takeVerification(messages: SendEmailCommand[], email: string, origin: string): string {
  assert.equal(messages.length, 1);
  const input = messages.shift()?.input;
  assert.equal(input?.FromEmailAddress, 'no-reply@example.test');
  assert.deepEqual(input?.Destination, { ToAddresses: [email] });
  const body = input?.Content?.Simple?.Body?.Text?.Data;
  assert.ok(body && body.includes('24 hours'));
  const line = body.split('\n').find((entry) => entry.startsWith(origin + '/verify-email#token='));
  assert.ok(line);
  const url = new URL(line);
  assert.equal(url.search, '');
  const token = new URLSearchParams(url.hash.slice(1)).get('token');
  assert.ok(token && /^[A-Za-z0-9_-]{43}$/.test(token));
  return token;
}

interface Settings {
  usersAdmin: DataSource;
  authOrigin: string;
  usersOrigin: string;
  browserOrigin: string;
  messages: SendEmailCommand[];
  credentials: { email: string; password: string };
  userId: string;
  internalToken: string;
}

export async function verifyEmail(
  t: TestContext,
  { usersAdmin, authOrigin, usersOrigin, browserOrigin, messages, credentials, userId, internalToken }: Settings,
) {
  const auth = authOrigin + '/api/v1/auth/';
  const users = usersOrigin + '/internal/v1/users/';
  const publicRoute = auth + 'email-verification/';
  const internalRoute = users + 'email-verification/';
  const internal = { Authorization: 'Bearer ' + internalToken, 'X-Credential-Version': '0' };
  const origin = { Origin: browserOrigin };
  const { email } = credentials;
  const post = (path: string, data: object, headers: Record<string, string> = origin) =>
    fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(data),
    });
  const digest = (token: string) => createHash('sha256').update(token).digest('hex');
  const randomToken = () => randomBytes(32).toString('base64url');
  async function check(response: Response, status: number, code?: string) {
    assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('set-cookie'), null);
    if (!code) {
      assert.equal(await response.text(), '');
      return;
    }
    const result = z
      .object({ error: z.object({ code: z.string(), retryable: z.boolean() }) })
      .parse(await response.json());
    assert.equal(result.error.code, code);
    if (status === 429) {
      assert.ok(result.error.retryable);
      assert.match(response.headers.get('retry-after') ?? '', /^(?:[1-9]|[1-5][0-9]|60)$/);
    }
  }

  await t.test('BE-14.8 unverified credentials create no cookie, session or profile access', async () => {
    await check(await post(auth + 'login', credentials), 403, 'EMAIL_VERIFICATION_REQUIRED');
    const pending: unknown = await (await post(users + 'verify-credentials', credentials, internal)).json();
    const paths = await readOpenApi(usersOrigin);
    assertResponse(responseSchema(paths, '/internal/v1/users/verify-credentials', 'post', 200), pending);
    assert.deepEqual(pending, { user: null, email_verified: false });
    const profile = await fetch(users + userId, { headers: internal });
    assert.deepEqual(await profile.json(), { user: null });
    const edit = await post(users + userId + '/profile', { display_name: 'Not allowed' }, internal);
    assert.deepEqual(await edit.json(), { user: null });
    assert.equal(messages.length, 0);
  });

  await t.test(
    'BE-14.8 verification requires an explicit same-origin POST and strict public and internal DTOs',
    async () => {
      for (const { action, data } of [
        { action: 'resend', data: { email } },
        { action: 'confirm', data: { token: randomToken() } },
      ]) {
        const path = publicRoute + action;
        await check(await post(path, data, {}), 403, 'ORIGIN_FORBIDDEN');
        await check(await post(path, data, { Origin: 'https://other.example.test' }), 403, 'ORIGIN_FORBIDDEN');
        await check(await post(path, { ...data, extra: true }), 400, 'INVALID_REQUEST');
        assert.equal((await fetch(path)).status, 404);
      }
      await check(await post(publicRoute + 'resend', { email: 'invalid' }), 400, 'INVALID_REQUEST');
      await check(await post(publicRoute + 'confirm', { token: 'bad' }), 400, 'INVALID_REQUEST');
      for (const action of ['issue', 'confirm']) {
        const path = internalRoute + action;
        await check(await post(path, {}), 401, 'AUTH_REQUIRED');
        await check(await post(path, { token: randomToken() }, internal), 400, 'INVALID_REQUEST');
        await check(await post(path, { token_hash: randomToken() }, internal), 400, 'INVALID_REQUEST');
      }
      assert.equal(messages.length, 0);
    },
  );

  await t.test(
    'BE-14.8 neutral resend with signup closed, stored digest, cooldown, expiry, rotation and atomic redemption',
    async () => {
      const resend = (value: string) => post(publicRoute + 'resend', { email: value });
      const redeem = (token: string) => post(publicRoute + 'confirm', { token });
      await check(await resend('unknown@example.test'), 204);
      assert.equal(messages.length, 0);
      for (const response of await Promise.all([resend(' ' + email.toUpperCase() + ' '), resend(email)]))
        await check(response, 204);
      const first = takeVerification(messages, email, browserOrigin);
      const sql =
        "SELECT token_hash=$1 AS matches,expires_at-issued_at=interval '24 hours' AS lifetime FROM app.email_verifications WHERE user_id=$2";
      assert.deepEqual(await usersAdmin.query(sql, [digest(first), userId]), [{ matches: true, lifetime: true }]);
      await usersAdmin.query(
        "UPDATE app.email_verifications SET issued_at=issued_at-interval '61 seconds' WHERE user_id=$1",
        [userId],
      );
      await check(await resend(email), 204);
      const second = takeVerification(messages, email, browserOrigin);
      assert.ok(second !== first);
      await check(await redeem(first), 410, 'EMAIL_VERIFICATION_INVALID');
      await usersAdmin.query(
        "UPDATE app.email_verifications SET issued_at=issued_at-interval '25 hours',expires_at=expires_at-interval '25 hours' WHERE user_id=$1",
        [userId],
      );
      await check(await redeem(second), 410, 'EMAIL_VERIFICATION_INVALID');
      await check(await resend(email), 204);
      const current = takeVerification(messages, email, browserOrigin);
      await check(await resend(email), 429, 'EMAIL_VERIFICATION_RATE_LIMITED');
      const [one, two] = await Promise.all([redeem(current), redeem(current)]);
      await check(one.status === 204 ? one : two, 204);
      await check(one.status === 410 ? one : two, 410, 'EMAIL_VERIFICATION_INVALID');
      await check(await redeem(current), 410, 'EMAIL_VERIFICATION_INVALID');
      await check(await redeem(randomToken()), 429, 'EMAIL_VERIFICATION_RATE_LIMITED');
      assert.deepEqual(await usersAdmin.query('SELECT 1 FROM app.email_verifications WHERE user_id=$1', [userId]), []);
      assert.deepEqual(
        await usersAdmin.query('SELECT email_verified_at IS NOT NULL AS verified FROM app.users WHERE id=$1', [userId]),
        [{ verified: true }],
      );
      for (const invalid of [{ avatar_color: 'yellow' }, { display_name: 'a\nb' }, { display_name: '😀'.repeat(21) }]) {
        await assert.rejects(usersAdmin.query('SELECT * FROM app.update_profile($1,$2,0)', [userId, invalid]), {
          code: '23514',
        });
      }
    },
  );
}
