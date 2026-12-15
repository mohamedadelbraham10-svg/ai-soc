import { randomUUID } from 'node:crypto';
import { Collection, Db, ObjectId } from 'mongodb';

export type UserRole = 'admin' | 'analyst' | 'viewer';

/** Mission AUTH-02 : `subject` identifie le compte Google ; `email` ne sert qu'à l'affichage. */
export interface GoogleLink {
  subject: string;
  email?: string;
  linkedAt: Date;
}

export interface UserDocument {
  _id: ObjectId;
  emailNormalized: string;
  displayName: string;
  passwordHash: string;
  /** Mission AUTH-03 : renouvelé à chaque changement d'adresse ; invalide les sessions ouvertes. */
  sessionEpoch?: string;
  googleLink?: GoogleLink;
  /** Mission AUTH-04 : inscription Google en attente d'une décision d'un administrateur. */
  pendingApproval?: true;
  /** Mission AUTH-06 : compte créé avec Google, dont le mot de passe aléatoire n'est connu de personne. */
  passwordless?: true;
  role: UserRole;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
  lastLoginAt?: Date;
}

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  lastLoginAt?: string;
  pendingApproval?: true;
  passwordless?: true;
}

export interface UserStore {
  ensureIndexes(): Promise<void>;
  findByEmail(email: string): Promise<UserDocument | null>;
  findById(id: string): Promise<UserDocument | null>;
  create(input: {
    email: string;
    displayName: string;
    passwordHash: string;
    role: UserRole;
  }): Promise<UserDocument>;
  touchLastLogin(id: ObjectId): Promise<void>;
  count(): Promise<number>;
  countAdmins(): Promise<number>;
  listUsers?(): Promise<PublicUser[]>;
  createManaged?(input: {
    email: string;
    displayName: string;
    passwordHash: string;
    role: UserRole;
  }): Promise<PublicUser>;
  updateRole?(id: string, role: UserRole): Promise<PublicUser | null>;
  setActive?(id: string, active: boolean): Promise<PublicUser | null>;
  /**
   * Mission 24C (M24A-05) : remplace le hachage du mot de passe. Avec `expectedCurrentHash`, la
   * mise à jour n'a lieu que si le hachage n'a pas changé entre-temps (pas d'écrasement entre deux
   * changements simultanés). Renvoie false si le compte est introuvable ou le hachage différent.
   * Mission AUTH-02 : retire aussi le compte Google lié. Un mot de passe est souvent changé après un
   * accès suspect : une liaison faite par un tiers ne doit pas y survivre.
   */
  updatePassword?(id: string, passwordHash: string, expectedCurrentHash?: string): Promise<boolean>;
  /**
   * Mission AUTH-03 : remplace l'adresse si le compte n'a pas changé depuis la lecture de `current`.
   * L'index unique tranche entre deux demandes simultanées de la même adresse.
   */
  updateEmail?(current: UserDocument, newEmail: string): Promise<UserDocument | 'email_taken' | 'stale'>;
  findByGoogleSubject?(subject: string): Promise<UserDocument | null>;
  /** Refuse si le compte a changé, a déjà une liaison, ou si ce compte Google sert déjà ailleurs. */
  linkGoogle?(current: UserDocument, link: GoogleLink): Promise<'linked' | 'taken' | 'stale'>;
  /** Retire la liaison et invalide les sessions ; null s'il n'y en avait pas. */
  unlinkGoogle?(id: string): Promise<UserDocument | null>;
  /**
   * Mission AUTH-04 : compte inactif, en consultation seule, lié à Google. « taken » : l'adresse ou le
   * compte Google sert déjà. « full » : trop de demandes attendent une décision.
   */
  createGoogleSignup?(input: { email: string; passwordHash: string; subject: string; at: Date }): Promise<UserDocument | 'taken' | 'full'>;
  /**
   * Mission AUTH-06 : premier mot de passe d'un compte créé avec Google. La liaison Google est
   * conservée. Null si le compte a déjà un mot de passe ou n'est plus actif.
   */
  setFirstPassword?(id: string, passwordHash: string): Promise<UserDocument | null>;
  /** Mission AUTH-05 : même demande, avec le nom et le mot de passe choisis par le visiteur. */
  createPasswordSignup?(input: { email: string; displayName: string; passwordHash: string; at: Date }): Promise<UserDocument | 'taken' | 'full'>;
}

/** Mission AUTH-04 : demandes en attente au maximum, pour que personne ne puisse remplir la base. */
export const MAX_PENDING_SIGNUPS = 50;

export class UserRepository implements UserStore {
  private readonly collection: Collection<UserDocument>;

  constructor(db: Db) {
    this.collection = db.collection<UserDocument>('users');
  }

  async ensureIndexes(): Promise<void> {
    await this.collection.createIndex({ emailNormalized: 1 }, { unique: true });
  }

  findByEmail(email: string): Promise<UserDocument | null> {
    return this.collection.findOne({ emailNormalized: normalizeEmail(email) });
  }

  findById(id: string): Promise<UserDocument | null> {
    if (!ObjectId.isValid(id)) {
      return Promise.resolve(null);
    }
    return this.collection.findOne({ _id: new ObjectId(id) });
  }

  async create(input: {
    email: string;
    displayName: string;
    passwordHash: string;
    role: UserRole;
  }): Promise<UserDocument> {
    const now = new Date();
    const user: UserDocument = {
      _id: new ObjectId(),
      emailNormalized: normalizeEmail(input.email),
      displayName: input.displayName.trim(),
      passwordHash: input.passwordHash,
      role: input.role,
      active: true,
      createdAt: now,
      updatedAt: now,
    };
    await this.collection.insertOne(user);
    return user;
  }

  async touchLastLogin(id: ObjectId): Promise<void> {
    await this.collection.updateOne(
      { _id: id },
      { $set: { lastLoginAt: new Date(), updatedAt: new Date() } },
    );
  }

  count(): Promise<number> {
    return this.collection.countDocuments();
  }

  async countAdmins(): Promise<number> {
    return this.collection.countDocuments({ role: 'admin', active: true });
  }

  async listUsers(): Promise<PublicUser[]> {
    const users = await this.collection
      .find({})
      .sort({ createdAt: -1, _id: -1 })
      .project({
        _id: 1,
        emailNormalized: 1,
        displayName: 1,
        role: 1,
        active: 1,
        createdAt: 1,
        updatedAt: 1,
        lastLoginAt: 1,
        pendingApproval: 1,
        passwordless: 1,
      })
      .toArray() as UserDocument[];
    return users.map(toPublicUserDetails);
  }

  async createManaged(input: {
    email: string;
    displayName: string;
    passwordHash: string;
    role: UserRole;
  }): Promise<PublicUser> {
    const user = await this.create(input);
    return toPublicUserDetails(user);
  }

  async updateRole(id: string, role: UserRole): Promise<PublicUser | null> {
    if (!ObjectId.isValid(id)) return null;
    const userId = new ObjectId(id);
    const current = await this.collection.findOne({ _id: userId });
    if (!current) return null;
    const removesActiveAdmin = current.role === 'admin' && role !== 'admin' && current.active;
    if (removesActiveAdmin) {
      const activeAdmins = await this.countAdmins();
      if (activeAdmins <= 1) throw new Error('LAST_ACTIVE_ADMIN');
    }
    await this.collection.updateOne(
      { _id: userId },
      { $set: { role, updatedAt: new Date() } },
    );
    if (removesActiveAdmin) await this.ensureAnActiveAdminRemains(userId);
    const updated = await this.collection.findOne({ _id: userId });
    return updated ? toPublicUserDetails(updated) : null;
  }

  async setActive(id: string, active: boolean): Promise<PublicUser | null> {
    if (!ObjectId.isValid(id)) return null;
    const userId = new ObjectId(id);
    const current = await this.collection.findOne({ _id: userId });
    if (!current) return null;
    const removesActiveAdmin = current.role === 'admin' && current.active && !active;
    if (removesActiveAdmin) {
      const activeAdmins = await this.countAdmins();
      if (activeAdmins <= 1) throw new Error('LAST_ACTIVE_ADMIN');
    }
    await this.collection.updateOne(
      { _id: userId },
      // Mission AUTH-04 : accepter ou refuser met fin à l'attente.
      { $set: { active, updatedAt: new Date() }, $unset: { pendingApproval: '' } },
    );
    if (removesActiveAdmin) await this.ensureAnActiveAdminRemains(userId);
    const updated = await this.collection.findOne({ _id: userId });
    return updated ? toPublicUserDetails(updated) : null;
  }

  async updatePassword(id: string, passwordHash: string, expectedCurrentHash?: string): Promise<boolean> {
    if (!ObjectId.isValid(id)) return false;
    const filter = expectedCurrentHash === undefined
      ? { _id: new ObjectId(id) }
      : { _id: new ObjectId(id), passwordHash: expectedCurrentHash };
    const result = await this.collection.updateOne(filter, { $set: { passwordHash, updatedAt: new Date() }, $unset: { googleLink: '', passwordless: '' } });
    return result.matchedCount === 1;
  }

  async updateEmail(current: UserDocument, newEmail: string): Promise<UserDocument | 'email_taken' | 'stale'> {
    try {
      const updated = await this.collection.findOneAndUpdate(
        { _id: current._id, emailNormalized: current.emailNormalized, passwordHash: current.passwordHash, active: true },
        { $set: { emailNormalized: normalizeEmail(newEmail), sessionEpoch: randomUUID(), updatedAt: new Date() } },
        { returnDocument: 'after' },
      );
      return updated ?? 'stale';
    } catch (error) {
      if (isDuplicateKey(error)) return 'email_taken';
      throw error;
    }
  }

  /** Mission AUTH-02 : créé seulement si la connexion Google est activée. */
  async ensureGoogleIndex(): Promise<void> {
    await this.collection.createIndex(
      { 'googleLink.subject': 1 },
      { unique: true, partialFilterExpression: { 'googleLink.subject': { $type: 'string' } } },
    );
  }

  findByGoogleSubject(subject: string): Promise<UserDocument | null> {
    return this.collection.findOne({ 'googleLink.subject': subject });
  }

  async linkGoogle(current: UserDocument, link: GoogleLink): Promise<'linked' | 'taken' | 'stale'> {
    const first = await this.tryLinkGoogle(current, link);
    if (first !== 'taken') return first;
    // Mission AUTH-04 : un clic sur le bouton Google avant la liaison a pu créer une demande
    // d'inscription. Son auteur, qui vient de prouver qu'il détient ce compte Google, y renonce.
    const dropped = await this.collection.deleteOne({ 'googleLink.subject': link.subject, pendingApproval: true, active: false });
    return dropped.deletedCount === 1 ? this.tryLinkGoogle(current, link) : 'taken';
  }

  async createGoogleSignup({ email, passwordHash, subject, at }: {
    email: string; passwordHash: string; subject: string; at: Date;
  }): Promise<UserDocument | 'taken' | 'full'> {
    const emailNormalized = normalizeEmail(email);
    return this.insertSignup({
      emailNormalized, displayName: emailNormalized.split('@')[0]!.slice(0, 100), passwordHash, googleLink: { subject, email, linkedAt: at }, passwordless: true,
    }, at);
  }

  async setFirstPassword(id: string, passwordHash: string): Promise<UserDocument | null> {
    if (!ObjectId.isValid(id)) return null;
    return this.collection.findOneAndUpdate(
      { _id: new ObjectId(id), passwordless: true, active: true },
      { $set: { passwordHash, updatedAt: new Date() }, $unset: { passwordless: '' } },
      { returnDocument: 'after' },
    );
  }

  createPasswordSignup({ email, displayName, passwordHash, at }: {
    email: string; displayName: string; passwordHash: string; at: Date;
  }): Promise<UserDocument | 'taken' | 'full'> {
    return this.insertSignup({ emailNormalized: normalizeEmail(email), displayName: displayName.trim(), passwordHash }, at);
  }

  /** Demande d'inscription : compte inactif, en consultation seule, jusqu'à la décision d'un administrateur. */
  private async insertSignup(
    fields: Pick<UserDocument, 'emailNormalized' | 'displayName' | 'passwordHash'> & { googleLink?: GoogleLink; passwordless?: true },
    at: Date,
  ): Promise<UserDocument | 'taken' | 'full'> {
    if (await this.collection.countDocuments({ pendingApproval: true }) >= MAX_PENDING_SIGNUPS) return 'full';
    const user: UserDocument = {
      _id: new ObjectId(),
      ...fields,
      pendingApproval: true,
      role: 'viewer',
      active: false,
      createdAt: at,
      updatedAt: at,
    };
    try {
      await this.collection.insertOne(user);
      return user;
    } catch (error) {
      if (isDuplicateKey(error)) return 'taken';
      throw error;
    }
  }

  private async tryLinkGoogle(current: UserDocument, link: GoogleLink): Promise<'linked' | 'taken' | 'stale'> {
    try {
      const result = await this.collection.updateOne(
        { _id: current._id, passwordHash: current.passwordHash, active: true, googleLink: { $exists: false } },
        { $set: { googleLink: link, updatedAt: new Date() } },
      );
      return result.matchedCount === 1 ? 'linked' : 'stale';
    } catch (error) {
      if (isDuplicateKey(error)) return 'taken';
      throw error;
    }
  }

  async unlinkGoogle(id: string): Promise<UserDocument | null> {
    if (!ObjectId.isValid(id)) return null;
    return this.collection.findOneAndUpdate(
      { _id: new ObjectId(id), googleLink: { $exists: true } },
      { $unset: { googleLink: '' }, $set: { sessionEpoch: randomUUID(), updatedAt: new Date() } },
      { returnDocument: 'after' },
    );
  }

  /**
   * Le contrôle « compter puis modifier » n'est pas atomique (MongoDB autonome, sans transaction) :
   * deux retraits simultanés d'administrateurs peuvent tous deux voir 2 administrateurs actifs.
   * Après l'écriture, on recompte ; s'il ne reste aucun administrateur actif, on rétablit cet
   * utilisateur comme administrateur actif (son état d'avant) et on refuse la demande.
   * Invariant : à la fin de chaque demande, au moins un administrateur actif existe.
   */
  private async ensureAnActiveAdminRemains(userId: ObjectId): Promise<void> {
    if (await this.countAdmins() > 0) return;
    await this.collection.updateOne(
      { _id: userId },
      { $set: { role: 'admin', active: true, updatedAt: new Date() } },
    );
    throw new Error('LAST_ACTIVE_ADMIN');
  }
}

function isDuplicateKey(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function toPublicUserDetails(user: UserDocument): PublicUser {
  return {
    id: user._id.toHexString(),
    email: user.emailNormalized,
    displayName: user.displayName,
    role: user.role,
    active: user.active,
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
    ...(user.lastLoginAt ? { lastLoginAt: user.lastLoginAt.toISOString() } : {}),
    ...(user.pendingApproval ? { pendingApproval: true } : {}),
    ...(user.passwordless ? { passwordless: true } : {}),
  };
}

export function toPublicUser(user: UserDocument): PublicUser {
  return toPublicUserDetails(user);
}
