import { z } from 'zod';

import type { UserProfile, VerifyCredentialsInput } from './user-profile';

export const accountEmail = z.string().trim().toLowerCase().pipe(z.email().max(254));
export const accountId = z.uuid();

export const credentialsSchema = z.strictObject({
  email: accountEmail,
  password: z.string().min(1).max(1024),
}) satisfies z.ZodType<VerifyCredentialsInput>;

export const publicUserSchema = z.strictObject({
  id: accountId,
  email: z.string().min(1),
  username: z.string().min(1).max(100),
}) satisfies z.ZodType<UserProfile>;

export const userReplySchema = z.strictObject({ user: publicUserSchema.nullable() });

export type UserReply = z.infer<typeof userReplySchema>;
