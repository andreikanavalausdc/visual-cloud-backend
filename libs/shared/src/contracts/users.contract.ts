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

export const resendVerificationSchema = z.strictObject({ email: accountEmail });
export const confirmEmailSchema = z.strictObject({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
export const verificationDigestSchema = z.strictObject({ token_hash: z.string().regex(/^[0-9a-f]{64}$/) });
export const internalRegistrationSchema = registrationSchema.extend(verificationDigestSchema.shape);
export type InternalRegistration = z.infer<typeof internalRegistrationSchema>;
export const issueVerificationSchema = verificationDigestSchema.extend({ email: accountEmail });
export const verificationResultSchema = z.strictObject({ success: z.boolean() });

export const credentialVersion = z.int().min(0).max(2147483647);
export const credentialVersionHeader = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,9})$/)
  .transform(Number)
  .pipe(credentialVersion);
export const passwordResetSchema = confirmEmailSchema.extend({ new_password: registrationSchema.shape.password });
export const internalPasswordResetSchema = verificationDigestSchema.extend({
  new_password: registrationSchema.shape.password,
});
export const passwordResetResult = z.strictObject({
  user_id: accountId,
  credential_version: credentialVersion.positive(),
});
export type PasswordResetResult = z.infer<typeof passwordResetResult>;
export const passwordResetReplySchema = z.strictObject({ reset: passwordResetResult.nullable() });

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

export const credentialReplySchema = z.union([
  z.strictObject({ user: publicUserSchema, email_verified: z.literal(true), credential_version: credentialVersion }),
  z.strictObject({ user: z.null(), email_verified: z.literal(false).optional() }),
]);
export type CredentialReply = z.infer<typeof credentialReplySchema>;
