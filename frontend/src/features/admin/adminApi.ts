import { apiRequest } from '../../lib/api';

export type ManagedRole = 'admin' | 'analyst' | 'viewer';

export type ManagedUser = {
  id: string;
  email: string;
  displayName: string;
  role: ManagedRole;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  lastLoginAt?: string;
  /** Mission AUTH-04 : inscription avec Google qui attend une décision. */
  pendingApproval?: true;
};

export async function fetchManagedUsers(): Promise<ManagedUser[]> {
  const response = await apiRequest<{ users: ManagedUser[] }>('/admin/users');
  return response.users;
}

export async function createManagedUser(input: {
  email: string;
  displayName: string;
  password: string;
  role: ManagedRole;
}): Promise<ManagedUser> {
  const response = await apiRequest<{ user: ManagedUser }>('/admin/users', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return response.user;
}

export async function updateManagedUser(
  userId: string,
  update: { role?: ManagedRole; active?: boolean },
): Promise<ManagedUser> {
  const response = await apiRequest<{ user: ManagedUser }>(`/admin/users/${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    body: JSON.stringify(update),
  });
  return response.user;
}

/** Mission 24C (M24A-05) : nouveau mot de passe d'un autre compte ; ses sessions sont fermées. */
export async function resetManagedUserPassword(userId: string, password: string): Promise<void> {
  await apiRequest<void>(`/admin/users/${encodeURIComponent(userId)}/password`, {
    method: 'PUT',
    body: JSON.stringify({ password }),
  });
}
