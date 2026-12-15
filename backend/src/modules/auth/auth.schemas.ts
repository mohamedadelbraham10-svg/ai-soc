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

/** Mission AUTH-06 : premier mot de passe d'un compte créé avec Google. */
export const firstPasswordSchema = z.object({ newPassword: newPasswordSchema }).strict();

export type FirstPasswordInput = z.infer<typeof firstPasswordSchema>;

/** Mission AUTH-03 : changement d'adresse e-mail et mot de passe oublié. */
export const emailChangeSchema = z
  .object({ currentPassword: z.string().min(1).max(128), newEmail: z.email().max(254) })
  .strict();
export const passwordResetRequestSchema = z.object({ email: z.email().max(254) }).strict();
export const passwordResetConfirmSchema = z
  .object({ token: z.string().regex(/^[\w-]{43}$/), newPassword: newPasswordSchema })
  .strict();

export type EmailChangeInput = z.infer<typeof emailChangeSchema>;
export type PasswordResetRequestInput = z.infer<typeof passwordResetRequestSchema>;
export type PasswordResetConfirmInput = z.infer<typeof passwordResetConfirmSchema>;

/** Mission AUTH-05 : demande d'inscription (mêmes limites qu'à la création par un administrateur). */
export const signupSchema = z
  .object({ displayName: z.string().trim().min(1).max(100), email: z.email().max(254), password: newPasswordSchema })
  .strict();

export type SignupInput = z.infer<typeof signupSchema>;

/** Mission AUTH-02 : liaison d'un compte Google. */
export const googleLinkSchema = z.object({ currentPassword: z.string().min(1).max(128) }).strict();

export type GoogleLinkInput = z.infer<typeof googleLinkSchema>;
