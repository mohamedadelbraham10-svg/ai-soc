// Mission 24C — Lot 3 (M24A-07) : l'interface ne propose pas de page au-delà de la profondeur
// acceptée par l'API (10 000 alertes, soit 500 pages de 20).
import { describe, expect, it } from 'vitest';
import { ALERTS_MAX_PAGE, ALERTS_PAGE_SIZE, hasNextAlertsPage } from './alertsApi';

describe('M24A-07 — pagination des alertes côté interface', () => {
  it('reste dans la limite de l’API', () => {
    expect(ALERTS_PAGE_SIZE).toBe(20);
    expect(ALERTS_MAX_PAGE * ALERTS_PAGE_SIZE).toBe(10_000);
  });

  it('propose la page suivante tant qu’elle existe et reste sous la limite', () => {
    expect(hasNextAlertsPage(1, 3)).toBe(true);
    expect(hasNextAlertsPage(3, 3)).toBe(false);
    expect(hasNextAlertsPage(1, 0)).toBe(false);
    expect(hasNextAlertsPage(499, 1_000)).toBe(true);
    expect(hasNextAlertsPage(500, 1_000)).toBe(false);
  });
});
