import 'dotenv/config';
import { MongoClient } from 'mongodb';
import { z } from 'zod';
import { readConfig } from '../config/env.js';
import { UserRepository, normalizeEmail } from '../db/users.js';
import { hashPassword } from '../modules/auth/passwords.js';
import { describeFatalError } from '../shared/fatal-error.js';
import { ask, askSecret } from './prompts.js';

const bootstrapIdentitySchema = z.object({
  email: z.string().trim().pipe(z.email().max(254)),
  displayName: z.string().trim().min(1).max(100),
});

async function main(): Promise<void> {
  const config = readConfig();
  const mongoClient = new MongoClient(config.mongoUri);
  await mongoClient.connect();
  const users = new UserRepository(mongoClient.db(config.mongoDb));

  try {
    await users.ensureIndexes();
    if ((await users.countAdmins()) > 0) {
      throw new Error('Un administrateur actif existe déjà.');
    }

    const identity = bootstrapIdentitySchema.safeParse({
      email: await ask('Adresse email : '),
      displayName: await ask('Nom affiché : '),
    });
    if (!identity.success) {
      throw new Error('Adresse email ou nom affiché invalide.');
    }
    const email = normalizeEmail(identity.data.email);
    const displayName = identity.data.displayName;
    const password = await askSecret('Mot de passe (saisie masquée) : ', 'Création annulée.');
    if (password.length < 12 || password.length > 128) {
      throw new Error('Le mot de passe doit contenir entre 12 et 128 caractères.');
    }
    const confirmation = await askSecret('Confirme le mot de passe : ', 'Création annulée.');
    if (password !== confirmation) {
      throw new Error('Les mots de passe ne correspondent pas.');
    }

    await users.create({
      email,
      displayName,
      passwordHash: await hashPassword(password),
      role: 'admin',
    });
    console.info(`Administrateur créé pour ${email}.`);
  } finally {
    await mongoClient.close();
  }
}

main().catch((error: unknown) => {
  console.error(describeFatalError(error, 'Échec de création du compte.'));
  process.exitCode = 1;
});
