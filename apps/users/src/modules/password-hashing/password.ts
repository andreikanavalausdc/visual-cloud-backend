import { pbkdf2, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(pbkdf2);
const iterations = 600_000;
const dummySalt = Buffer.alloc(16);
const dummyDigest = Buffer.alloc(32);
const encodedHash = /^\$pbkdf2-sha256\$600000\$([A-Za-z0-9+/]{22}==)\$([A-Za-z0-9+/]{43}=)$/;

export async function verifyPassword(password: string, stored: string | undefined): Promise<boolean> {
  const [, salt, digest] = encodedHash.exec(stored ?? '') ?? [];
  const expected = digest === undefined ? dummyDigest : Buffer.from(digest, 'base64');
  const actual = await derive(
    password,
    salt === undefined ? dummySalt : Buffer.from(salt, 'base64'),
    iterations,
    32,
    'sha256',
  );
  const matches = timingSafeEqual(actual, expected);
  return digest !== undefined && matches;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const digest = await derive(password, salt, iterations, 32, 'sha256');
  return ['$pbkdf2-sha256', iterations, salt.toString('base64'), digest.toString('base64')].join('$');
}
