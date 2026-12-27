import { EntitySchema } from 'typeorm';

interface Session {
  tokenHash: string;
  userId: string;
  credentialVersion: number;
  expiresAt: Date;
}

export const sessionSchema = new EntitySchema<Session>({
  name: 'AuthSession',
  tableName: 'auth_sessions',
  columns: {
    tokenHash: { name: 'token_hash', type: 'varchar', length: 64, primary: true },
    userId: { name: 'user_id', type: 'uuid' },
    credentialVersion: { name: 'credential_version', type: 'integer', default: 0 },
    expiresAt: { name: 'expires_at', type: 'timestamptz' },
  },
});
