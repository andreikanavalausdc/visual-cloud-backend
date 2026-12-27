import { EntitySchema } from 'typeorm';

import type { AvatarColor } from '../../../../../../libs/shared/src/contracts/user-profile';

export interface User {
  id: string;
  email: string;
  emailVerifiedAt: Date | null;
  credentialVersion: number;
  username: string;
  displayName: string | null;
  avatarColor: AvatarColor | null;
  passwordHash?: string;
  isActive: boolean;
}

export const userSchema = new EntitySchema<User>({
  name: 'User',
  schema: 'app',
  tableName: 'users',
  columns: {
    id: { type: 'uuid', primary: true, generated: 'uuid' },
    email: { type: 'text' },
    emailVerifiedAt: { name: 'email_verified_at', type: 'timestamptz', nullable: true },
    credentialVersion: { name: 'credential_version', type: 'integer', default: 0 },
    username: { type: 'text' },
    displayName: { name: 'display_name', type: 'text', nullable: true },
    avatarColor: { name: 'avatar_color', type: 'text', nullable: true },
    passwordHash: { name: 'password_hash', type: 'text', select: false },
    isActive: { name: 'is_active', type: 'boolean' },
  },
});
