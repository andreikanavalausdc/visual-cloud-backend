import { z } from 'zod';

export const avatarColor = z.enum(['violet', 'mint', 'blue', 'amber', 'rose', 'gray']);
export type AvatarColor = z.infer<typeof avatarColor>;

export interface VerifyCredentialsInput {
  email: string;
  password: string;
}

export interface UserProfile {
  id: string;
  email: string;
  username: string;
  display_name?: string;
  avatar_color?: AvatarColor;
}
