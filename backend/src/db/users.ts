import { Collection, Db, ObjectId } from 'mongodb';

export type UserRole = 'admin' | 'analyst' | 'viewer';

export interface UserDocument {
  _id: ObjectId;
  emailNormalized: string;
  displayName: string;
  passwordHash: string;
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
}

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
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function toPublicUser(user: UserDocument): PublicUser {
  return {
    id: user._id.toHexString(),
    email: user.emailNormalized,
    displayName: user.displayName,
    role: user.role,
  };
}
