import { Router } from 'express';
import { z } from 'zod';
import type { UserStore } from '../../db/users.js';
import { requireAuthentication, requireRole } from '../../middleware/auth.js';
import { validateBody } from '../../shared/http.js';
import { logSecurityEvent, requestContext } from '../../shared/security-log.js';
import { newPasswordSchema } from '../auth/auth.schemas.js';
import { hashPassword } from '../auth/passwords.js';

const roleSchema = z.enum(['admin', 'analyst', 'viewer']);
const createUserSchema = z.object({
  email: z.string().trim().email().max(254),
  displayName: z.string().trim().min(1).max(100),
  password: z.string().min(12).max(128),
  role: roleSchema,
}).strict();
const userIdSchema = z.object({ userId: z.string().regex(/^[a-f\d]{24}$/i) }).strict();
const updateUserSchema = z.object({
  role: roleSchema.optional(),
  active: z.boolean().optional(),
}).strict().refine((value) => value.role !== undefined || value.active !== undefined);
/** Mission 24C (M24A-05) : réinitialisation par un administrateur (même politique qu'à la création). */
const resetPasswordSchema = z.object({ password: newPasswordSchema }).strict();

export function createAdminRouter(users: UserStore) {
  const router = Router();
  router.use(requireAuthentication(users), requireRole('admin'));

  router.get(
    '/status',
    async (_req, res, next) => {
      try {
        res.status(200).json({
          status: 'ok',
          userCount: await users.count(),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get('/users', async (_req, res, next) => {
    try {
      if (!users.listUsers) throw new Error('User listing unavailable');
      res.status(200).json({ users: await users.listUsers() });
    } catch (error) {
      next(error);
    }
  });

  router.post('/users', validateBody(createUserSchema), async (req, res, next) => {
    try {
      if (!users.createManaged) throw new Error('User creation unavailable');
      const input = req.body as z.infer<typeof createUserSchema>;
      const normalizedEmail = input.email.trim().toLowerCase();
      if (await users.findByEmail(normalizedEmail)) {
        sendEmailAlreadyExists();
        return;
      }
      const passwordHash = await hashPassword(input.password);
      const user = await users.createManaged({
        email: normalizedEmail,
        displayName: input.displayName,
        passwordHash,
        role: input.role,
      });
      logSecurityEvent('admin.user.created', {
        level: 'info',
        ...requestContext(req),
        actorId: res.locals.currentUser!.id,
        targetId: user.id,
        role: user.role,
      });
      res.status(201).json({ user });
    } catch (error) {
      // La vérification findByEmail ci-dessus n'est pas atomique : deux créations simultanées
      // la passent toutes les deux et l'index unique emailNormalized rejette la seconde.
      if (isEmailDuplicateKeyError(error)) {
        sendEmailAlreadyExists();
        return;
      }
      next(error);
    }

    function sendEmailAlreadyExists(): void {
      res.status(409).json({
        error: { code: 'EMAIL_ALREADY_EXISTS', message: 'Cette adresse email est déjà utilisée.' },
      });
    }
  });

  router.patch('/users/:userId', async (req, res, next) => {
    const params = userIdSchema.safeParse(req.params);
    const body = updateUserSchema.safeParse(req.body);
    if (!params.success || !body.success) {
      res.status(400).json({
        error: { code: 'INVALID_USER_UPDATE', message: 'La modification utilisateur est invalide.' },
      });
      return;
    }
    const actorId = res.locals.currentUser!.id;
    const targetId = params.data.userId;
    try {
      // État avant modification, pour le journal de sécurité (Mission 24C, M24A-08).
      const before = await users.findById(targetId);
      let updated = null;
      if (body.data.role !== undefined) {
        if (!users.updateRole) throw new Error('Role update unavailable');
        updated = await users.updateRole(params.data.userId, body.data.role);
        if (updated && before && before.role !== updated.role) {
          logSecurityEvent('admin.user.role_changed', {
            level: 'warn', ...requestContext(req), actorId, targetId, previousRole: before.role, role: updated.role,
          });
        }
      }
      if (body.data.active !== undefined) {
        if (!users.setActive) throw new Error('Account state update unavailable');
        updated = await users.setActive(params.data.userId, body.data.active);
        if (updated && before?.pendingApproval) {
          logSecurityEvent('admin.user.signup_reviewed', {
            level: 'warn', ...requestContext(req), actorId, targetId, role: updated.role, active: updated.active,
          });
        }
        if (updated && before && before.active !== updated.active) {
          logSecurityEvent('admin.user.active_changed', {
            level: 'warn', ...requestContext(req), actorId, targetId, previousActive: before.active, active: updated.active,
          });
        }
      }
      if (!updated) {
        res.status(404).json({
          error: { code: 'USER_NOT_FOUND', message: 'Utilisateur introuvable.' },
        });
        return;
      }
      res.status(200).json({ user: updated });
    } catch (error) {
      if (error instanceof Error && error.message === 'LAST_ACTIVE_ADMIN') {
        logSecurityEvent('admin.user.update_refused', { level: 'warn', ...requestContext(req), actorId, targetId, reason: 'last_active_admin' });
        res.status(409).json({
          error: { code: 'LAST_ACTIVE_ADMIN', message: 'Le dernier administrateur actif ne peut pas être rétrogradé ou désactivé.' },
        });
        return;
      }
      next(error);
    }
  });

  /**
   * Mission 24C (M24A-05) : un administrateur remplace le mot de passe d'un autre compte (mot de
   * passe oublié ou compromis). Toutes les sessions du compte visé deviennent invalides (l'empreinte
   * du mot de passe enregistrée dans chaque session ne correspond plus). Pour son propre compte,
   * un administrateur utilise POST /auth/password, qui exige l'ancien mot de passe.
   */
  router.put('/users/:userId/password', async (req, res, next) => {
    const params = userIdSchema.safeParse(req.params);
    const body = resetPasswordSchema.safeParse(req.body);
    if (!params.success || !body.success) {
      res.status(400).json({
        error: { code: 'INVALID_PASSWORD_RESET', message: 'La réinitialisation du mot de passe est invalide.' },
      });
      return;
    }
    const actorId = res.locals.currentUser!.id;
    const targetId = params.data.userId.toLowerCase();
    if (targetId === actorId) {
      res.status(409).json({
        error: { code: 'SELF_PASSWORD_RESET', message: 'Utilise le changement de mot de passe de ton propre compte.' },
      });
      return;
    }
    try {
      if (!users.updatePassword) throw new Error('Password update unavailable');
      const updated = await users.updatePassword(targetId, await hashPassword(body.data.password));
      if (!updated) {
        res.status(404).json({
          error: { code: 'USER_NOT_FOUND', message: 'Utilisateur introuvable.' },
        });
        return;
      }
      logSecurityEvent('admin.user.password_reset', { level: 'warn', ...requestContext(req), actorId, targetId });
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  return router;
}

/** Collision E11000 sur l'index unique users.emailNormalized uniquement (les autres ne sont pas masquées). */
function isEmailDuplicateKeyError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 11000) return false;
  const keyPattern = 'keyPattern' in error ? error.keyPattern : undefined;
  return typeof keyPattern === 'object' && keyPattern !== null && Object.hasOwn(keyPattern, 'emailNormalized');
}
