import { z } from 'zod';

import type { UserProfile, VerifyCredentialsInput } from './user-profile';

export const accountEmail = z.string().trim().toLowerCase().pipe(z.email().max(254));
export const accountId = z.uuid();

export const credentialsSchema = z.strictObject({
  email: accountEmail,
  password: z.string().min(1).max(1024),
}) satisfies z.ZodType<VerifyCredentialsInput>;

export const registrationSchema = credentialsSchema.extend({
  username: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.string().regex(/^[a-z0-9][a-z0-9_.-]{2,31}$/)),
  password: z
    .string()
    .max(1024)
    .refine((value) => [...value].length >= 15),
});

export type RegistrationInput = z.infer<typeof registrationSchema>;

export const publicUserSchema = z.strictObject({
  id: accountId,
  email: z.string().min(1),
  username: z.string().min(1).max(100),
}) satisfies z.ZodType<UserProfile>;

export const userReplySchema = z.strictObject({ user: publicUserSchema.nullable() });

export type UserReply = z.infer<typeof userReplySchema>;
