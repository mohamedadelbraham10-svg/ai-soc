// Mission AUTH-03 — `npm run auth:reset-admin` : mot de passe oublié d'un administrateur. À lancer
// sur le serveur, dans un terminal. Voir admin-password-reset.ts.
import 'dotenv/config';
import { hostname, userInfo } from 'node:os';
import { MongoClient } from 'mongodb';
import { readConfig } from '../config/env.js';
import { UserRepository } from '../db/users.js';
import { runAdminPasswordReset } from '../modules/auth/admin-password-reset.js';
import { OtpRepository } from '../modules/auth/otp.repository.js';
import { describeFatalError } from '../shared/fatal-error.js';
import { ask, askSecret } from './prompts.js';

async function main(): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('Cette commande doit être lancée dans un terminal interactif, sans redirection.');
  }
  const config = readConfig();
  const mongoClient = new MongoClient(config.mongoUri);
  await mongoClient.connect();
  try {
    const db = mongoClient.db(config.mongoDb);
    console.info(`Base : ${config.mongoDb}`);
    const outcome = await runAdminPasswordReset(
      { users: new UserRepository(db), otp: new OtpRepository(db), osUser: userInfo().username, host: hostname() },
      { ask, askSecret: (question) => askSecret(question), print: (line) => console.info(line) },
    );
    if (outcome !== 'reset') process.exitCode = 1;
  } finally {
    await mongoClient.close();
  }
}

main().catch((error: unknown) => {
  console.error(describeFatalError(error, 'Échec de la réinitialisation.'));
  process.exitCode = 1;
});
