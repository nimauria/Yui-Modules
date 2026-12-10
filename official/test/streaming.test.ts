import {
  defaultConfig,
  renderTemplate,
  validateConfig,
  type StreamEvent,
} from '@nimauria/yui-sdk';
import { describe, expect, it } from 'vitest';
import {
  evaluateMessage,
  automodModule,
  type AutomodConfig,
} from '../src/automod.ts';
import { applyModes, presetModes, releaseModes } from '../src/chat-modes.ts';
import { parseModeValue, parseSwitch } from '../src/chat-control.ts';
import { safeViewerName, safeViewerText } from '../src/shared.ts';
import {
  alertText,
  matchingRules,
  streamAlertsModule,
  type AlertRule,
  type StreamAlertsConfig,
} from '../src/stream-alerts.ts';

const noMentions = { users: 0, roles: 0, everyone: false };
const quiet = { recent: 1, duplicates: 0 };

function automodConfig(overrides: Partial<AutomodConfig> = {}): AutomodConfig {
  return {
    ...(defaultConfig(
      automodModule.manifest.config,
    ) as unknown as AutomodConfig),
    ...overrides,
  };
}

describe('automod message style rules', () => {
  const check = (config: AutomodConfig, text: string) =>
    evaluateMessage(config, text, noMentions, quiet, { bareLinks: true });

  it('are off until enabled', () => {
    for (const text of [
      'STOP SHOUTING AT EVERYONE',
      '!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!',
      'a'.repeat(1000),
    ])
      expect(check(automodConfig(), text)).toBeNull();
  });

  it('explain what was observed and only remove by default', () => {
    const caps = check(
      automodConfig({ capsEnabled: true }),
      'STOP SHOUTING AT me NOW PLEASE',
    );
    expect(caps).toMatchObject({
      deleteMessage: true,
      punish: false,
      trace: { ruleType: 'excessive-capitals', threshold: 75 },
    });
    expect(check(automodConfig({ capsEnabled: true }), 'OK GG')).toBeNull();
    expect(
      check(
        automodConfig({ symbolsEnabled: true }),
        'hey !!!???###$$$%%%^^^&&&',
      )?.trace.ruleType,
    ).toBe('excessive-symbols');
    expect(
      check(
        automodConfig({ symbolsEnabled: true }),
        'https://example.com/?a=1&b=2&c=3&d=4',
      ),
    ).toBeNull();
    expect(
      check(
        automodConfig({ repeatedEnabled: true, repeatedLimit: 5 }),
        'nooOOOOo',
      )?.trace,
    ).toMatchObject({ ruleType: 'repeated-characters', observed: 7 });
    expect(
      check(
        automodConfig({ repeatedEnabled: true, repeatedLimit: 5 }),
        'a          b',
      ),
    ).toBeNull();
    expect(
      check(
        automodConfig({ lengthEnabled: true, maxLength: 20 }),
        'x y '.repeat(10),
      )?.trace,
    ).toMatchObject({ ruleType: 'message-too-long', observed: 40 });
    expect(
      check(
        automodConfig({
          lengthEnabled: true,
          maxLength: 20,
          stylePunish: true,
        }),
        'x y '.repeat(10),
      )?.punish,
    ).toBe(true);
  });

  it('let a permit lift link restrictions but never malicious-link rules', () => {
    const config = automodConfig({
      linksMode: 'allowlist',
      blockInvites: true,
      blockedDomains: ['bad.example.com'],
    });
    const permitted = (text: string) =>
      evaluateMessage(config, text, noMentions, quiet, {
        bareLinks: true,
        linksPermitted: true,
      });
    expect(permitted('see cheap-views.shop and discord.gg/abc')).toBeNull();
    expect(
      permitted('see cheap-views.shop then https://discord-nitro.gift/x')?.trace
        .ruleType,
    ).toBe('malicious-link');
    expect(permitted('https://bad.example.com/x')?.trace.ruleType).toBe(
      'malicious-link',
    );
    expect(permitted('https://dlscord.com/gift')?.trace.ruleType).toBe(
      'phishing',
    );
  });
});

describe('viewer text', () => {
  it('cannot become a mention, command, markup or link', () => {
    expect(safeViewerText('/ban everyone')).toBe('ban everyone');
    expect(safeViewerText('!so @someone <@123> [x](y)')).toBe(
      'so someone 123 x y',
    );
    expect(safeViewerText('go to https://evil.example/x now')).toBe(
      'go to (link removed) now',
    );
    expect(safeViewerText('evil​.com and evil。com and 10.0.0.1')).toBe(
      '(link removed) and (link removed) and (link removed)',
    );
    expect(safeViewerText('evil.<>com')).not.toMatch(/evil\.com/);
    expect(safeViewerText('line one\nline two, 3.5 stars')).toBe(
      'line one line two, 3.5 stars',
    );
  });

  it('keeps names readable', () => {
    expect(safeViewerName('@Sakura_Fan')).toBe('Sakura_Fan');
    expect(safeViewerName('cheapviews.shop')).toBe('cheapviews shop');
    expect(safeViewerName('https://x.y')).toBe('someone');
    expect(safeViewerName('...')).toBe('someone');
  });
});

describe('stream alerts', () => {
  const config = defaultConfig(
    streamAlertsModule.manifest.config,
  ) as unknown as StreamAlertsConfig;
  const event = (extra: Partial<StreamEvent>): StreamEvent => ({
    id: 'e1',
    type: 'stream.event',
    connectionId: 'c1',
    platform: 'twitch',
    occurredAt: '2026-12-01T12:00:00Z',
    kind: 'follow',
    member: { externalId: '1', displayName: 'Viewer' },
    amount: null,
    unit: null,
    tier: null,
    message: null,
    reward: null,
    ...extra,
  });
  const ctx = {
    render: (t: string, v: Parameters<typeof renderTemplate>[1]) =>
      renderTemplate(t, v),
    connection: {
      id: 'c1',
      platform: 'twitch' as const,
      name: 'Sakura',
      capabilities: [],
      commandPrefix: '!',
    },
  };

  it('has complete default rules that thank follows, subscriptions, gifts, tips and raids', () => {
    const saved = validateConfig(streamAlertsModule.manifest.config, {
      rules: config.rules,
    });
    expect(saved.ok && saved.value.rules).toEqual(config.rules);
    for (const kind of [
      'follow',
      'subscription',
      'gift',
      'tip',
      'raid',
    ] as const)
      expect(matchingRules(config.rules, event({ kind }))).toHaveLength(1);
    expect(matchingRules(config.rules, event({ kind: 'online' }))).toHaveLength(
      0,
    );
    expect(config).toMatchObject({
      raidWelcomeEnabled: false,
      raidModeEnabled: false,
    });
  });

  it('filters by amount, unit and reward, and can stop at a rule', () => {
    const base = config.rules[0]!;
    const rules: AlertRule[] = [
      {
        ...base,
        name: 'big',
        event: 'tip',
        minAmount: 500,
        unit: 'bits',
        stopAfter: true,
      },
      { ...base, name: 'any', event: 'tip' },
      { ...base, name: 'water', event: 'redemption', rewardTitle: 'Hydrate' },
    ];
    const names = (e: Partial<StreamEvent>) =>
      matchingRules(rules, event(e)).map((r) => r.name);
    expect(names({ kind: 'tip', amount: 600, unit: 'bits' })).toEqual(['big']);
    expect(names({ kind: 'tip', amount: 600, unit: 'GBP' })).toEqual(['any']);
    expect(names({ kind: 'tip', amount: null })).toEqual(['any']);
    expect(
      names({ kind: 'redemption', reward: { id: 'r', title: 'hydrate' } }),
    ).toEqual(['water']);
    expect(
      names({ kind: 'redemption', reward: { id: 'r', title: 'Other' } }),
    ).toEqual([]);
  });

  it('repeats a viewer message only when the rule opts in, and never as a command', () => {
    const e = event({
      message: '/ban x www.evil.com',
      member: { externalId: '1', displayName: '!so' },
    });
    expect(alertText(ctx, '{user}: {message}', e, false)).toBe('so:');
    expect(alertText(ctx, '{user}: {message}', e, true)).toBe(
      'so: ban x (link removed)',
    );
    expect(alertText(ctx, '{message}', e, true)).toBe('ban x (link removed)');
    expect(
      alertText(
        ctx,
        '@{user}',
        event({ member: { externalId: '1', displayName: 'everyone' } }),
        false,
      ),
    ).toBe('@​everyone');
    expect(
      alertText(
        ctx,
        '{tip} from {user}',
        event({ kind: 'tip', amount: 4.99, unit: 'GBP', member: null }),
        false,
      ),
    ).toBe('4.99 GBP from an anonymous viewer');
  });
});

describe('chat modes', () => {
  it('reads command values', () => {
    expect(parseSwitch(undefined)).toBe(true);
    expect(parseSwitch('OFF')).toBe(false);
    expect(parseSwitch('maybe')).toBeNull();
    expect(parseModeValue(undefined, 30, 1)).toBe(30);
    expect(parseModeValue('2m', 30, 1)).toBe(120);
    expect(parseModeValue('1h', 10, 60)).toBe(60);
    expect(parseModeValue('off', 10, 60)).toBeNull();
    expect(parseModeValue('soon', 10, 60)).toBeUndefined();
  });

  it('builds and releases only the preset settings', () => {
    const modes = presetModes(
      {
        shield: true,
        slowSeconds: 30,
        followersOnlyMinutes: -1,
        subscribersOnly: false,
        emoteOnly: false,
        uniqueMessages: true,
      },
      false,
    );
    expect(modes).toEqual({ slowSeconds: 30, uniqueMessages: true });
    expect(releaseModes(modes)).toEqual({
      slowSeconds: null,
      uniqueMessages: false,
    });
  });

  it('applies what a platform can when it rejects the combination', async () => {
    const unsupported = Object.assign(new Error('no'), { code: 'unsupported' });
    const outcome = await applyModes(
      async (m) => {
        if ('emoteOnly' in m) throw unsupported;
      },
      { slowSeconds: 5, emoteOnly: true },
    );
    expect(outcome).toEqual({
      applied: { slowSeconds: 5 },
      failed: [{ key: 'emoteOnly', code: 'unsupported' }],
    });
    await expect(
      applyModes(async () => Promise.reject(unsupported), {
        slowSeconds: 5,
        emoteOnly: true,
      }),
    ).rejects.toBe(unsupported);
  });
});
