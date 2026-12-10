import { describe, expect, it } from 'vitest';
import { channelAddress, fit, upcoming } from '../src/promo.ts';

describe('promotion helpers', () => {
  it('reads the schedule in its own time zone, across a clock change', () => {
    const slots = [{ day: 'sunday', time: '12:00', title: '' }];
    // British Summer Time starts on 28 March 2027.
    const [next, after] = upcoming(
      slots,
      'Europe/London',
      new Date('2027-03-26T12:00:00Z'),
      2,
    );
    expect(next!.at.toISOString()).toBe('2027-03-28T11:00:00.000Z');
    expect(after!.at.toISOString()).toBe('2027-04-04T11:00:00.000Z');
    expect(
      upcoming(
        slots,
        'Not/AZone',
        new Date('2027-03-26T12:00:00Z'),
        1,
      )[0]!.at.toISOString(),
    ).toBe('2027-03-28T12:00:00.000Z');
  });

  it('builds only real channel addresses and whole items', () => {
    expect(channelAddress('someone', 'youtube')).toBe(
      'https://www.youtube.com/@someone',
    );
    expect(channelAddress('a b', 'twitch')).toBeNull();
    expect(channelAddress('a/b', 'youtube')).toBeNull();
    expect(fit(['aaaa', 'bbbb', 'cccc'], ' | ', 11)).toBe('aaaa | bbbb');
  });
});
