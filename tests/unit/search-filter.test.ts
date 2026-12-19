// Checkpoint search on the home page: the folded query narrows the map / list; «×» resets it to ''.
import { describe, expect, it } from 'vitest';
import { fold, matchesQuery } from '../../src/lib/home-data.ts';

describe('search filter', () => {
  const hay = ` ${fold('Шегині Medyka Медика КПП Шегині — Medyka shehyni-medyka')}`;
  it('folds case, diacritics, ł and apostrophes', () => {
    expect(fold('  Łuków  ')).toBe('lukow');
    expect(fold('Vámosatya')).toBe('vamosatya');
    expect(fold("Дьяково-Хал'мeу")).toBe('дьяково халмeу');
  });
  it('every word must match; the empty query matches everything', () => {
    expect(matchesQuery(hay, fold('шегин'))).toBe(true);
    expect(matchesQuery(hay, fold('MEDYKA шег'))).toBe(true);
    expect(matchesQuery(hay, fold('шегин ягодин'))).toBe(false);
    expect(matchesQuery(hay, fold(''))).toBe(true);
  });
});
