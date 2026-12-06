import { EntitySchema } from 'typeorm';

export interface User {
  id: string;
  email: string;
  username: string;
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
    username: { type: 'text' },
    passwordHash: { name: 'password_hash', type: 'text', select: false },
    isActive: { name: 'is_active', type: 'boolean' },
  },
});
