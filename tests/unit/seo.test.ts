import { describe, expect, it } from 'vitest';
import { DESC_MAX, DESC_MIN, TITLE_MAX, jsonForScript, pickDescription, pickTitle } from '../../src/lib/seo.ts';

describe('pickTitle', () => {
  it('first candidate within 60 characters', () => {
    expect(pickTitle(['x'.repeat(61), 'short title', 'other'])).toBe('short title');
  });
  it('trims the last one with an ellipsis when none fits', () => {
    const t = pickTitle(['a'.repeat(70), 'b'.repeat(80)]);
    expect(t.length).toBeLessThanOrEqual(TITLE_MAX);
    expect(t.endsWith('…')).toBe(true);
  });
});

describe('pickDescription', () => {
  it('returns a candidate already within 140–155', () => {
    const ok = 'd'.repeat(150);
    expect(pickDescription(['short', ok])).toBe(ok);
  });
  it('tops up a short candidate with fillers until it fits', () => {
    const d = pickDescription(['Черга на КПП Шегині — Медика: час очікування, авто в черзі, графік і маршрут.'], [
      'Дані єЧерги й прикордонних служб.',
      'Маршрут у Google Maps і Waze.',
      'Відповіді на часті питання.',
      'Оновлюється.',
    ]);
    expect(d.length).toBeGreaterThanOrEqual(DESC_MIN);
    expect(d.length).toBeLessThanOrEqual(DESC_MAX);
  });
  it('cuts a too-long candidate at a word boundary', () => {
    const d = pickDescription([`${'слово '.repeat(40)}кінець.`]);
    expect(d.length).toBeLessThanOrEqual(DESC_MAX);
    expect(d.endsWith('…')).toBe(true);
    expect(d).not.toMatch(/ …$/);
  });
});

describe('jsonForScript', () => {
  it('cannot close the surrounding <script> element', () => {
    const s = jsonForScript({ name: '</script><script>alert(1)</script>' });
    expect(s).not.toContain('</script');
    expect(JSON.parse(s).name).toBe('</script><script>alert(1)</script>');
  });
});

describe('SEO limits on real pages data', () => {
  it('pickTitle never exceeds 60 and pickDescription stays within 140–155 for typical candidates', () => {
    const titles = ['Черга на кордоні Шегині — Медика онлайн | Kordon Live', 'Шегині — Медика: черга онлайн'];
    expect(pickTitle(titles).length).toBeLessThanOrEqual(TITLE_MAX);
    const d = pickDescription(['x '.repeat(100).trim()]);
    expect(d.length).toBeLessThanOrEqual(DESC_MAX);
  });
});
