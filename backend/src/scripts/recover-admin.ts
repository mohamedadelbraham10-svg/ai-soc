// Mission AUTH-01 — `npm run auth:recover` : code de secours pour un administrateur qui ne reçoit
// plus les e-mails. À lancer sur le serveur, dans un terminal. Voir otp.recovery.ts.
import 'dotenv/config';
import { hostname, userInfo } from 'node:os';
import { MongoClient } from 'mongodb';
import { readConfig } from '../config/env.js';
import { UserRepository } from '../db/users.js';
import { getDummyPasswordHash } from '../modules/auth/auth.routes.js';
import { runRecovery } from '../modules/auth/otp.recovery.js';
import { OtpRepository } from '../modules/auth/otp.repository.js';
import { describeFatalError } from '../shared/fatal-error.js';
import { ask, askSecret } from './prompts.js';

async function main(): Promise<void> {
  // Le code est affiché : la sortie ne doit pas être redirigée vers un fichier ou un autre programme.
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('Cette commande doit être lancée dans un terminal interactif, sans redirection.');
  }
  const config = readConfig();
  if (!config.authOtp) {
    throw new Error('La double authentification est désactivée (AI_SOC_AUTH_OTP) : aucune récupération n’est nécessaire.');
  }
  const mongoClient = new MongoClient(config.mongoUri);
  await mongoClient.connect();
  try {
    const db = mongoClient.db(config.mongoDb);
    const outcome = await runRecovery({
      users: new UserRepository(db),
      otp: new OtpRepository(db),
      hmacKey: config.authOtp.hmacKey,
      dummyPasswordHash: getDummyPasswordHash,
      osUser: userInfo().username,
      host: hostname(),
    }, { ask, askSecret: (question) => askSecret(question), print: (line) => console.info(line) });
    if (outcome !== 'issued') process.exitCode = 1;
  } finally {
    await mongoClient.close();
  }
}

main().catch((error: unknown) => {
  console.error(describeFatalError(error, 'Échec de la récupération.'));
  process.exitCode = 1;
});
