import 'dotenv/config';
import { createInterface } from 'node:readline';
import { MongoClient } from 'mongodb';
import { z } from 'zod';
import { readConfig } from '../config/env.js';
import { UserRepository, normalizeEmail } from '../db/users.js';
import { hashPassword } from '../modules/auth/passwords.js';

const bootstrapIdentitySchema = z.object({
  email: z.string().trim().pipe(z.email().max(254)),
  displayName: z.string().trim().min(1).max(100),
});

function ask(question: string): Promise<string> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    terminal.question(question, (answer) => {
      terminal.close();
      resolve(answer.trim());
    });
  });
}

function askSecret(question: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stdin.setRawMode) {
    return Promise.reject(new Error('Laisse ce script ouvert dans un terminal interactif.'));
  }

  return new Promise((resolve, reject) => {
    const input = process.stdin;
    let value = '';
    const finish = (error?: Error) => {
      input.off('data', onData);
      input.setRawMode(false);
      input.pause();
      process.stdout.write('\n');
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (chunk: Buffer) => {
      for (const character of chunk.toString('utf8')) {
        if (character === '\u0003') {
          finish(new Error('Création annulée.'));
          return;
        }
        if (character === '\r' || character === '\n') {
          finish();
          return;
        }
        if (character === '\u007f' || character === '\b') {
          value = value.slice(0, -1);
          continue;
        }
        value += character;
      }
    };

    process.stdout.write(question);
    input.setRawMode(true);
    input.resume();
    input.on('data', onData);
  });
}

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
    const password = await askSecret('Mot de passe (saisie masquée) : ');
    if (password.length < 12 || password.length > 128) {
      throw new Error('Le mot de passe doit contenir entre 12 et 128 caractères.');
    }
    const confirmation = await askSecret('Confirme le mot de passe : ');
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
  console.error(error instanceof Error ? error.message : 'Échec de création du compte.');
  process.exitCode = 1;
});
