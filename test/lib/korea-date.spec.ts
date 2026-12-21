import { KoreaDate } from '@/lib/korea-date.js';

describe('KoreaDate', () => {
  const at = (iso: string): KoreaDate => new KoreaDate(() => new Date(iso));

  it('[when]:23:59 Korean time before the UTC day change, [then]:returns that Korean day', () => {
    expect(at('2026-12-21T14:59:00Z').today()).toBe('2026-12-21');
  });

  it('[when]:00:00 Korean time after the UTC day change, [then]:returns the next Korean day', () => {
    expect(at('2026-12-21T15:00:00Z').today()).toBe('2026-12-22');
  });

  it('[when]:the Korean year changes while UTC is still in the old year, [then]:returns the new year', () => {
    expect(at('2026-12-31T15:00:00Z').today()).toBe('2027-01-01');
  });

  it('[when]:describing a Monday, [then]:appends the Korean weekday', () => {
    expect(at('2026-12-21T03:00:00Z').describe()).toBe('2026-12-21 (월)');
  });

  it('[when]:describing across the UTC day change, [then]:the weekday follows the Korean day', () => {
    expect(at('2026-12-21T15:00:00Z').describe()).toBe('2026-12-22 (화)');
  });

  it('[when]:the clock moves, [then]:today reads the clock on every call', () => {
    let now = new Date('2026-12-21T00:00:00Z');
    const korea = new KoreaDate(() => now);
    now = new Date('2026-12-25T00:00:00Z');
    expect(korea.today()).toBe('2026-12-25');
  });
});
