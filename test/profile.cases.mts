import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

import { z } from 'zod';

import { assertResponse, readOpenApi, responseSchema } from './openapi-response.mjs';

type Credentials = { email: string; password: string };
interface Settings {
  authOrigin: string;
  usersOrigin: string;
  browserOrigin: string;
  credentials: Credentials;
  otherCredentials: Credentials;
  internalToken: string;
}

export async function verifyProfile(
  t: TestContext,
  { authOrigin, usersOrigin, browserOrigin, credentials, otherCredentials, internalToken }: Settings,
) {
  const auth = authOrigin + '/api/v1/auth/';
  const paths = await readOpenApi(authOrigin);
  const cookies = new Set<string>();
  const post = (url: string, body: object, headers: Record<string, string>) =>
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  async function check(response: Response, route: 'profile' | 'session' | 'login') {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    if (route === 'profile') assert.equal(response.headers.get('set-cookie'), null);
    const body: unknown = await response.json();
    assertResponse(responseSchema(paths, '/api/v1/auth/' + route, route === 'session' ? 'get' : 'post', 200), body);
    return z
      .object({
        user: z.strictObject({
          id: z.uuid(),
          username: z.string(),
          email: z.string(),
          display_name: z.string().optional(),
          avatar_color: z.string().optional(),
        }),
        capabilities: z.looseObject({ profile_editing: z.literal(true), history: z.literal(true) }),
      })
      .parse(body);
  }
  async function login({ email, password }: Credentials) {
    const response = await post(auth + 'login', { email, password }, { Origin: browserOrigin });
    const cookie = response.headers.get('set-cookie')?.split(';')[0];
    assert.ok(cookie);
    cookies.add(cookie);
    return { cookie, session: await check(response, 'login') };
  }
  async function logout(cookie: string) {
    assert.equal((await post(auth + 'logout', {}, { Cookie: cookie, Origin: browserOrigin })).status, 204);
    cookies.delete(cookie);
  }
  async function reject(response: Response, status: number, code: string) {
    assert.equal(response.status, status);
    z.object({ error: z.object({ code: z.literal(code) }) }).parse(await response.json());
  }
  try {
    const owner = await login(credentials);
    const other = await login(otherCredentials);
    const { user, capabilities } = owner.session;
    assert.notEqual(user.id, other.session.user.id);
    const read = async (Cookie: string) => check(await fetch(auth + 'session', { headers: { Cookie } }), 'session');
    const write = (body: object, Cookie = owner.cookie) =>
      post(auth + 'profile', body, { Origin: browserOrigin, Cookie });
    const update = async (body: object, cookie = owner.cookie) => check(await write(body, cookie), 'profile');

    await t.test('BE-14.5 rejects invalid, foreign and unauthenticated profile writes', async () => {
      const valid = { display_name: 'New name' };
      await reject(await write(valid, ''), 401, 'AUTH_REQUIRED');
      for (const Origin of ['', 'https://other.example.test']) {
        await reject(await post(auth + 'profile', valid, { Cookie: owner.cookie, Origin }), 403, 'ORIGIN_FORBIDDEN');
      }
      for (const invalid of [
        {},
        { ...valid, id: other.session.user.id },
        { ...valid, email: otherCredentials.email },
        { ...valid, username: 'other' },
        { ...valid, password: 'forbidden' },
        { ...valid, avatar_color: '#abcdef' },
        { avatar_color: 1 },
        ...['', '  ', 'a\nb', 'a\0b', '\ud800', '😀'.repeat(20) + 'x', 123].map((display_name) => ({ display_name })),
      ]) {
        await reject(await write(invalid), 400, 'INVALID_REQUEST');
      }
      const internal = usersOrigin + '/internal/v1/users/' + user.id + '/profile';
      await reject(await post(internal, valid, {}), 401, 'AUTH_REQUIRED');
      await reject(
        await post(
          internal,
          { ...valid, id: other.session.user.id },
          { Authorization: 'Bearer ' + internalToken, 'X-Credential-Version': '0' },
        ),
        400,
        'INVALID_REQUEST',
      );
      assert.deepEqual(await read(owner.cookie), owner.session);
      assert.deepEqual(await read(other.cookie), other.session);
    });

    await t.test('BE-14.5 preserves concurrent partial edits across sessions, login and separate resets', async () => {
      const second = await login(credentials);
      for (const avatar_color of ['blue', 'amber', 'rose', 'gray']) {
        assert.deepEqual((await update({ avatar_color })).user, { ...user, avatar_color });
      }
      const name = 'Андрей 🚀';
      const saved = await update({ display_name: '  ' + name + '  ', avatar_color: 'mint' });
      assert.deepEqual(saved, { user: { ...user, display_name: name, avatar_color: 'mint' }, capabilities });
      assert.deepEqual(await read(second.cookie), saved);
      const display_name = '😀'.repeat(20);
      await Promise.all([update({ display_name }), update({ avatar_color: 'violet' }, second.cookie)]);
      const expected = { user: { ...user, display_name, avatar_color: 'violet' }, capabilities };
      assert.deepEqual(await read(owner.cookie), expected);
      assert.deepEqual((await login(credentials)).session, expected);
      assert.deepEqual(await read(other.cookie), other.session);
      assert.deepEqual(await update({ display_name: null }), {
        user: { ...user, avatar_color: 'violet' },
        capabilities,
      });
      assert.deepEqual(await update({ avatar_color: null }), owner.session);
      assert.deepEqual(await read(second.cookie), owner.session);
      await logout(second.cookie);
      await reject(await write({ avatar_color: 'blue' }, second.cookie), 401, 'AUTH_REQUIRED');
      assert.deepEqual(await read(owner.cookie), owner.session);
    });
  } finally {
    for (const cookie of cookies) await logout(cookie);
  }
}
