// Mission 24 (V-04) : l'interface ne propose les actions sur une alerte qu'à l'analyste affecté et
// aux administrateurs (le serveur applique la même règle et reste seul juge).
import { describe, expect, it } from 'vitest';
import { assignmentChoices, canCommentAlert, canModifyAlert, type AlertAssignee } from './alertsApi';

const admin = { id: 'admin-1', role: 'admin' as const };
const analystA = { id: 'analyst-a', role: 'analyst' as const };
const viewer = { id: 'viewer-1', role: 'viewer' as const };
const assignees: AlertAssignee[] = [
  { id: 'analyst-a', displayName: 'A', role: 'analyst' },
  { id: 'analyst-b', displayName: 'B', role: 'analyst' },
];

describe('V-04 — actions proposées sur une alerte', () => {
  it('administrateur : toute alerte ; analyste : alerte libre ou à lui ; viewer et anonyme : aucune', () => {
    for (const assignedTo of [null, 'analyst-a', 'analyst-b']) {
      expect(canModifyAlert(admin, { assignedTo })).toBe(true);
      expect(canModifyAlert(viewer, { assignedTo })).toBe(false);
      expect(canModifyAlert(null, { assignedTo })).toBe(false);
    }
    expect(canModifyAlert(analystA, { assignedTo: null })).toBe(true);
    expect(canModifyAlert(analystA, { assignedTo: 'analyst-a' })).toBe(true);
    expect(canModifyAlert(analystA, { assignedTo: 'analyst-b' })).toBe(false);
  });

  it('affectation : tous les analystes pour un administrateur, soi-même seulement pour un analyste', () => {
    expect(assignmentChoices(admin, assignees)).toEqual(assignees);
    expect(assignmentChoices(analystA, assignees).map((item) => item.id)).toEqual(['analyst-a']);
    expect(assignmentChoices(viewer, assignees)).toEqual([]);
  });

  it('commentaire : tout analyste et administrateur, quelle que soit l’affectation ; jamais un viewer', () => {
    expect(canCommentAlert(admin)).toBe(true);
    expect(canCommentAlert(analystA)).toBe(true);
    expect(canCommentAlert(viewer)).toBe(false);
    expect(canCommentAlert(null)).toBe(false);
    // Pouvoir commenter ne donne aucun autre droit sur l'alerte d'un collègue.
    expect(canModifyAlert(analystA, { assignedTo: 'analyst-b' })).toBe(false);
  });
});
