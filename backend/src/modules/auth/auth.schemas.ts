import { z } from 'zod';

export const loginSchema = z
  .object({
    email: z.email().max(254),
    password: z.string().min(1).max(128),
  })
  .strict();

export type LoginInput = z.infer<typeof loginSchema>;

/** Mission AUTH-01 : code à usage unique, exactement 6 chiffres. */
export const otpCodeSchema = z.object({ code: z.string().regex(/^[0-9]{6}$/) }).strict();

export type OtpCodeInput = z.infer<typeof otpCodeSchema>;

/** Mission 24C (M24A-05) : même politique qu'à la création d'un compte (12 à 128 caractères). */
export const newPasswordSchema = z.string().min(12).max(128);

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(128),
    newPassword: newPasswordSchema,
  })
  .strict();

export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
