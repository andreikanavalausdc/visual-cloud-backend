import { z } from 'zod';

export const accountEmail = z.string().trim().toLowerCase().pipe(z.email().max(254));
export const accountId = z.uuid();

export const credentialsSchema = z.strictObject({
  email: accountEmail,
  password: z.string().min(1).max(1024),
});

export const publicUserSchema = z.strictObject({
  id: accountId,
  email: z.string().min(1),
  username: z.string().min(1).max(100),
});

export const userReplySchema = z.strictObject({ user: publicUserSchema.nullable() });

export type Credentials = z.infer<typeof credentialsSchema>;
export type PublicUser = z.infer<typeof publicUserSchema>;
export type UserReply = z.infer<typeof userReplySchema>;
