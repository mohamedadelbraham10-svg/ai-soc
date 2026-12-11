import { describe, expect, it } from 'vitest';
import { formatFileSize, formatInteger } from './format';

// Intl insère une espace fine insécable (U+202F) comme séparateur de milliers en français.
const nnbsp = '\u202f';

describe('formatage des nombres (fr-FR)', () => {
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
});
