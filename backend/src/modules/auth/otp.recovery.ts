// Mission AUTH-01 — récupération d'urgence d'un administrateur quand les e-mails n'arrivent pas.
//
// Exécutée uniquement par la commande locale `npm run auth:recover` : aucune route HTTP n'y mène.
// Elle ne contourne pas la double authentification : le mot de passe est vérifié, une connexion
// doit déjà être en attente dans le navigateur, et le code affiché (6 chiffres, 5 minutes, usage
// unique, 5 essais) ne sert qu'à terminer cette connexion-là. Aucun secret permanent n'existe.
import type { ObjectId } from 'mongodb';
import type { UserStore } from '../../db/users.js';
import { credentialTagFor } from '../../middleware/auth.js';
import { logSecurityEvent } from '../../shared/security-log.js';
import { generateOtpCode, hashOtpCode } from './otp.code.js';
import type { OtpRepository } from './otp.repository.js';
import { verifyPassword } from './passwords.js';

export type RecoveryDependencies = {
  users: UserStore;
  otp: OtpRepository;
  hmacKey: string;
  /** Hachage factice : durée de vérification comparable pour un compte inexistant. */
  dummyPasswordHash: () => Promise<string>;
  osUser: string;
  host: string;
  now?: () => Date;
};

export type RecoveryIo = {
  ask(question: string): Promise<string>;
  askSecret(question: string): Promise<string>;
  print(line: string): void;
};

export type RecoveryOutcome = 'issued' | 'refused_credentials' | 'refused_no_pending_login' | 'refused_not_confirmed' | 'refused_login_closed';

export async function runRecovery(dependencies: RecoveryDependencies, io: RecoveryIo): Promise<RecoveryOutcome> {
  const { users, otp, hmacKey, dummyPasswordHash, osUser, host } = dependencies;
  const now = dependencies.now ?? (() => new Date());

  const record = async (outcome: 'issued' | 'refused', userId?: ObjectId, reason?: string): Promise<void> => {
    await otp.recordRecoveryEvent({ at: now(), outcome, osUser, host, ...(userId ? { userId } : {}), ...(reason ? { reason } : {}) });
    logSecurityEvent(outcome === 'issued' ? 'auth.recovery.issued' : 'auth.recovery.refused', {
      level: 'warn', ...(userId ? { userId: userId.toHexString() } : {}), ...(reason ? { reason } : {}),
    });
  };

  const user = await users.findByEmail(await io.ask('Adresse email de l’administrateur : '));
  const password = await io.askSecret('Mot de passe (saisie masquée) : ');
  const passwordIsValid = await verifyPassword(user?.passwordHash ?? await dummyPasswordHash(), password);
  if (!user || !passwordIsValid || !user.active || user.role !== 'admin') {
    await record('refused', user?._id, !user ? 'unknown_account' : !passwordIsValid ? 'invalid_password' : !user.active ? 'inactive_account' : 'not_admin');
    io.print('Récupération refusée : identifiants invalides, ou compte qui n’est pas un administrateur actif.');
    return 'refused_credentials';
  }

  // Un tiers peut avoir épuisé les plafonds du compte : l'administrateur doit pouvoir se reconnecter.
  await otp.clearLimits(user._id);

  const pending = await otp.findLatestForUser(user._id, credentialTagFor(user.passwordHash), now());
  if (!pending) {
    await record('refused', user._id, 'no_pending_login');
    io.print('Aucune connexion en attente pour ce compte. Les limites du compte ont été remises à zéro.');
    io.print('Connecte-toi d’abord dans le navigateur (email et mot de passe), laisse l’écran du code ouvert, puis relance cette commande.');
    return 'refused_no_pending_login';
  }

  const total = await otp.countActiveForUser(user._id, now());
  io.print(`Connexion en attente, commencée le ${pending.createdAt.toLocaleString('fr-FR')}.`);
  if (total > 1) io.print(`Attention : ${total} connexions sont en attente ; le code ne servira qu’à la plus récente.`);
  const confirmation = await io.ask('Est-ce bien la tienne ? Écris « oui » pour obtenir un code : ');
  if (confirmation.trim().toLowerCase() !== 'oui') {
    await record('refused', user._id, 'not_confirmed');
    io.print('Récupération annulée.');
    return 'refused_not_confirmed';
  }

  const code = generateOtpCode();
  if (!(await otp.installRecoveryCode(pending._id, hashOtpCode(hmacKey, pending._id, user._id.toHexString(), code), now()))) {
    await record('refused', user._id, 'login_closed');
    io.print('Cette connexion n’est plus en attente. Recommence dans le navigateur.');
    return 'refused_login_closed';
  }
  // La trace est écrite avant l'affichage : aucun code n'est donné sans être journalisé.
  await record('issued', user._id);
  io.print(`Code de récupération : ${code}`);
  io.print('Saisis-le dans le navigateur. Il est valable 5 minutes, une seule fois.');
  return 'issued';
}
