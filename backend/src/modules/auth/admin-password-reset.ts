// Mission AUTH-03 — nouveau mot de passe pour un administrateur qui a oublié le sien.
//
// Exécuté uniquement par la commande locale `npm run auth:reset-admin` : aucune route HTTP n'y
// mène. La preuve d'identité est l'accès au serveur et à sa configuration, comme pour la création
// du premier administrateur. La double authentification reste exigée à la connexion suivante.
import type { ObjectId } from 'mongodb';
import type { UserStore } from '../../db/users.js';
import { logSecurityEvent } from '../../shared/security-log.js';
import type { RecoveryIo } from './otp.recovery.js';
import type { OtpRepository } from './otp.repository.js';
import { hashPassword } from './passwords.js';

export type AdminResetDependencies = {
  users: UserStore;
  otp: Pick<OtpRepository, 'recordRecoveryEvent' | 'clearLimits'>;
  osUser: string;
  host: string;
};

export type AdminResetOutcome = 'reset' | 'refused_account' | 'refused_password' | 'refused_not_confirmed' | 'refused_concurrent';

export async function runAdminPasswordReset({ users, otp, osUser, host }: AdminResetDependencies, io: RecoveryIo): Promise<AdminResetOutcome> {
  const record = async (outcome: 'password_reset' | 'refused', userId?: ObjectId, reason?: string): Promise<void> => {
    await otp.recordRecoveryEvent({ at: new Date(), outcome, osUser, host, ...(userId ? { userId } : {}), ...(reason ? { reason } : {}) });
    logSecurityEvent(outcome === 'password_reset' ? 'auth.recovery.password_reset' : 'auth.recovery.refused', {
      level: 'warn', ...(userId ? { userId: userId.toHexString() } : {}), ...(reason ? { reason } : {}),
    });
  };

  const user = await users.findByEmail(await io.ask('Adresse email de l’administrateur : '));
  if (!user || !user.active || user.role !== 'admin' || !users.updatePassword) {
    await record('refused', user?._id, !user ? 'unknown_account' : !user.active ? 'inactive_account' : 'not_admin');
    io.print('Refusé : ce compte n’est pas un administrateur actif. Pour les autres comptes, un administrateur peut agir depuis l’application.');
    return 'refused_account';
  }
  const password = await io.askSecret('Nouveau mot de passe (saisie masquée) : ');
  if (password.length < 12 || password.length > 128) {
    await record('refused', user._id, 'invalid_new_password');
    io.print('Le mot de passe doit contenir entre 12 et 128 caractères. Rien n’a été modifié.');
    return 'refused_password';
  }
  if (password !== await io.askSecret('Confirme le nouveau mot de passe : ')) {
    await record('refused', user._id, 'password_mismatch');
    io.print('Les mots de passe ne correspondent pas. Rien n’a été modifié.');
    return 'refused_password';
  }
  const confirmation = await io.ask(`Remplacer le mot de passe de ${user.displayName} et fermer toutes ses sessions ? Écris « oui » : `);
  if (confirmation.trim().toLowerCase() !== 'oui') {
    await record('refused', user._id, 'not_confirmed');
    io.print('Opération annulée. Rien n’a été modifié.');
    return 'refused_not_confirmed';
  }
  if (!(await users.updatePassword(user._id.toHexString(), await hashPassword(password), user.passwordHash))) {
    await record('refused', user._id, 'concurrent_change');
    io.print('Le compte a été modifié entre-temps. Recommence.');
    return 'refused_concurrent';
  }
  // Un tiers peut avoir épuisé les plafonds du compte : l'administrateur doit pouvoir se reconnecter.
  await otp.clearLimits(user._id);
  await record('password_reset', user._id);
  io.print('Mot de passe remplacé. Toutes les sessions de ce compte sont fermées : reconnecte-toi.');
  return 'reset';
}
