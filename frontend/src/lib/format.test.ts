import { describe, expect, it } from 'vitest';
import { formatDuration, formatScore, formatDateTime, formatDateTimePrecise, formatFileSize, formatInteger, formatPercent } from './format';

// Intl insère une espace fine insécable (U+202F) comme séparateur de milliers en français.
const nnbsp = ' ';

describe('formatage des nombres (fr-FR)', () => {
  it('arrondit un score à 4 décimales et exprime une durée dans une unité lisible', () => {
    expect(formatScore(0.7057128296168661)).toBe('0,7057');
    expect(formatScore(0.5)).toBe('0,5000');
    expect(formatDuration(82.5)).toBe('82,5 ms');
    expect(formatDuration(12000)).toBe('12 s');
    expect(formatDuration(60000)).toBe('1 min');
    expect(formatDuration(86000)).toBe('1 min 26 s');
  });

  it('sépare les milliers et laisse les petits nombres inchangés', () => {
    expect(formatInteger(0)).toBe('0');
    expect(formatInteger(999)).toBe('999');
    expect(formatInteger(1200)).toBe(`1${nnbsp}200`);
    expect(formatInteger(18452)).toBe(`18${nnbsp}452`);
    expect(formatInteger(100000)).toBe(`100${nnbsp}000`);
  });

  it('formate les tailles de fichier avec une virgule décimale et un séparateur de milliers', () => {
    expect(formatFileSize(0)).toBe('0 Kio');
    expect(formatFileSize(100)).toBe('1 Kio');
    expect(formatFileSize(1024 * 1023)).toBe(`1${nnbsp}023 Kio`);
    expect(formatFileSize(1.5 * 1024 * 1024)).toBe('1,5 Mio');
    expect(formatFileSize(25 * 1024 * 1024)).toBe('25,0 Mio');
  });

  it('formate les pourcentages sans faire disparaître les petites parts', () => {
    // Espace insécable avant « % » : U+00A0 ou U+202F selon la version d'ICU (jamais une espace simple).
    const pct = (text: string) => new RegExp(`^${text}[\\u00a0\\u202f]%$`);
    expect(formatPercent(47, 1311)).toMatch(pct('4'));
    expect(formatPercent(1, 4)).toMatch(pct('25'));
    expect(formatPercent(0, 10)).toMatch(pct('0'));
    expect(formatPercent(10, 10)).toMatch(pct('100'));
    expect(formatPercent(1, 1000)).toMatch(pct('< 1'));
    expect(formatPercent(999, 1000)).toMatch(pct('> 99'));
    expect(formatPercent(3, 0)).toBeNull();
  });

  it('présente les dates en format compact ou précis', () => {
    const value = new Date(2026, 11, 11, 16, 12, 5);
    expect(formatDateTime(value)).toBe('11/12/2026 16:12');
    expect(formatDateTimePrecise(value)).toMatch(/^11 déc\. 2026.*16:12:05$/);
  });
});
