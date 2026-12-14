// Mission AUTH-01 — contrat commun du stockage OTP. Il est exécuté sur le double en mémoire ET sur
// le vrai dépôt MongoDB : les tests unitaires s'appuient ainsi sur un double au comportement vérifié.
import { ObjectId } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { generateChallengeId } from '../../src/modules/auth/otp.code.js';
import type { OtpChallenge, OtpStore } from '../../src/modules/auth/otp.repository.js';

// Horloge future : l'index TTL de MongoDB (qui suit l'heure réelle) n'intervient pas.
const start = Date.now() + 60 * 60 * 1000;
export const at = (ms: number) => new Date(start + ms);
const minute = 60_000;

export function makeChallenge(overrides: Partial<OtpChallenge> = {}): OtpChallenge {
  return {
    _id: generateChallengeId(), userId: new ObjectId(), credentialTag: 'tag', codeHash: 'aa', codeSource: 'email',
    codeExpiresAt: at(5 * minute), expiresAt: at(15 * minute), attempts: 0, sendCount: 1, lastSentAt: at(0), createdAt: at(0),
    ...overrides,
  };
}

export function otpStoreContract(getStore: () => OtpStore): void {
  describe('contrat du stockage OTP', () => {
    it('ne compte que 5 essais, même simultanés', async () => {
      const store = getStore();
      const challenge = makeChallenge();
      await store.createChallenge(challenge);
      const results = await Promise.all(Array.from({ length: 20 }, () => store.registerAttempt(challenge._id, at(1))));
      expect(results.filter(Boolean)).toHaveLength(5);
      expect(await store.findActive(challenge._id, at(1))).toBeNull();
    });

    it('consomme un code une seule fois, même en simultané', async () => {
      const store = getStore();
      const challenge = makeChallenge();
      await store.createChallenge(challenge);
      const results = await Promise.all(Array.from({ length: 10 }, () => store.consume(challenge._id, 'aa', at(1))));
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(await store.registerAttempt(challenge._id, at(1))).toBeNull();
    });

    it('refuse un code expiré, remplacé, ou dont le défi est expiré', async () => {
      const store = getStore();
      const challenge = makeChallenge();
      await store.createChallenge(challenge);
      expect(await store.consume(challenge._id, 'aa', at(5 * minute))).toBe(false);
      expect(await store.consume(challenge._id, 'bb', at(1))).toBe(false);
      expect(await store.findActive(challenge._id, at(15 * minute))).toBeNull();
      expect(await store.registerAttempt(challenge._id, at(15 * minute))).toBeNull();
    });

    it('renvoi : délai de 60 s, 3 renvois au plus, ancien code invalidé, essais conservés', async () => {
      const store = getStore();
      const challenge = makeChallenge();
      await store.createChallenge(challenge);
      await store.registerAttempt(challenge._id, at(1));
      expect(await store.replaceCode(challenge._id, 'b1', at(minute - 1))).toBeNull();
      const replaced = await store.replaceCode(challenge._id, 'b1', at(minute));
      expect(replaced).toMatchObject({ codeHash: 'b1', sendCount: 2, attempts: 1 });
      expect(await store.consume(challenge._id, 'aa', at(minute))).toBe(false);
      expect(await store.replaceCode(challenge._id, 'b2', at(2 * minute))).not.toBeNull();
      expect(await store.replaceCode(challenge._id, 'b3', at(3 * minute))).not.toBeNull();
      expect(await store.replaceCode(challenge._id, 'b4', at(4 * minute))).toBeNull();
    });

    it('renvois simultanés : un seul remplacement ; le code ne dépasse jamais le défi', async () => {
      const store = getStore();
      const challenge = makeChallenge();
      await store.createChallenge(challenge);
      const results = await Promise.all(Array.from({ length: 8 }, (_, index) => store.replaceCode(challenge._id, `c${index}`, at(12 * minute))));
      const winners = results.filter((result) => result !== null);
      expect(winners).toHaveLength(1);
      expect(winners[0]!.codeExpiresAt).toEqual(at(15 * minute));
    });

    it('plafond par compte : 10 échecs par 15 min, fenêtre glissante, réservation libérable', async () => {
      const store = getStore();
      const userId = new ObjectId();
      const results = await Promise.all(Array.from({ length: 25 }, () => store.reserveFailure(userId, at(0))));
      const granted = results.filter((result) => result !== null);
      expect(granted).toHaveLength(10);
      expect(await store.isFailureLocked(userId, at(1))).toBe(true);
      await store.releaseFailure(userId, granted[0]!);
      expect(await store.isFailureLocked(userId, at(1))).toBe(false);
      expect(await store.reserveFailure(userId, at(1))).not.toBeNull();
      expect(await store.reserveFailure(userId, at(2))).toBeNull();
      // Un autre compte n'est pas touché.
      expect(await store.reserveFailure(new ObjectId(), at(2))).not.toBeNull();
      expect(await store.isFailureLocked(userId, at(15 * minute + 2))).toBe(false);
    });

    it('plafond par compte : 20 échecs par 24 h', async () => {
      const store = getStore();
      const userId = new ObjectId();
      for (let index = 0; index < 20; index += 1) {
        expect(await store.reserveFailure(userId, at(index < 10 ? index : 20 * minute + index))).not.toBeNull();
      }
      expect(await store.reserveFailure(userId, at(60 * minute))).toBeNull();
      expect(await store.isFailureLocked(userId, at(60 * minute))).toBe(true);
      expect(await store.reserveFailure(userId, at(24 * 60 * minute + minute))).not.toBeNull();
    });

    it('plafond des envois : 10 par heure, sans effet sur les échecs', async () => {
      const store = getStore();
      const userId = new ObjectId();
      const results = await Promise.all(Array.from({ length: 15 }, () => store.reserveSend(userId, at(0))));
      expect(results.filter(Boolean)).toHaveLength(10);
      expect(await store.isFailureLocked(userId, at(1))).toBe(false);
      expect(await store.reserveSend(userId, at(60 * minute + 1))).not.toBeNull();
    });
  });
}
