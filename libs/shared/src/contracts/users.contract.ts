import { z } from 'zod';

import type { UserProfile, VerifyCredentialsInput } from './user-profile';
import { avatarColor } from './user-profile';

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

const displayName = z
  .string()
  .trim()
  .min(1)
  // Match HTML maxlength, which counts supplementary characters as two UTF-16 units.
  .refine((value) => value.length <= 40)
  .refine((value) => !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value));

export const profileUpdateSchema = z
  .strictObject({
    display_name: displayName.nullable().optional(),
    avatar_color: avatarColor.nullable().optional(),
  })
  .refine((input) => input.display_name !== undefined || input.avatar_color !== undefined);

export type ProfileUpdate = z.infer<typeof profileUpdateSchema>;

export const publicUserSchema = z.strictObject({
  id: accountId,
  email: z.string().min(1),
  username: z.string().min(1).max(100),
  display_name: displayName.optional(),
  avatar_color: avatarColor.optional(),
}) satisfies z.ZodType<UserProfile>;

export const userReplySchema = z.strictObject({ user: publicUserSchema.nullable() });

export type UserReply = z.infer<typeof userReplySchema>;
