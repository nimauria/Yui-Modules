import {
  manifestProblems,
  resolveDependencies,
  validateConfig,
  defaultConfig,
  type ModuleContext,
  type ModerationRequest,
  type ModerationCase,
  renderTemplate,
} from '@nimauria/yui-sdk';
import { describe, expect, it, vi } from 'vitest';
import { dueSlot, localParts } from '../src/announcements.ts';
import {
  evaluateMessage,
  isLookalike,
  automodModule,
  type AutomodConfig,
} from '../src/automod.ts';
import {
  officialModules,
  moderationModule,
  levelingModule,
} from '../src/index.ts';

function automodConfig(overrides: Partial<AutomodConfig> = {}): AutomodConfig {
  return {
    ...(defaultConfig(
      automodModule.manifest.config,
    ) as unknown as AutomodConfig),
    ...overrides,
  };
}

const noMentions = { users: 0, roles: 0, everyone: false };

describe('official manifests', () => {
  it('are all valid and resolvable', () => {
    for (const m of officialModules)
      expect(manifestProblems(m.manifest), m.manifest.id).toEqual([]);
    const r = resolveDependencies(officialModules.map((m) => m.manifest));
    expect(r.problems).toEqual([]);
    expect(r.order).toHaveLength(officialModules.length);
  });

  it('have handlers for every declared command and event', () => {
    for (const m of officialModules) {
      for (const c of m.manifest.commands)
        expect(m.commands?.[c.name], `${m.manifest.id}/${c.name}`).toBeTypeOf(
          'function',
        );
      for (const e of m.manifest.events)
        expect(m.events?.[e], `${m.manifest.id}/${e}`).toBeTypeOf('function');
    }
  });

  it('defaults validate against their own schemas', () => {
    for (const m of officialModules)
      expect(validateConfig(m.manifest.config, {}).ok, m.manifest.id).toBe(
        true,
      );
  });
});

describe('automod rules', () => {
  it('flags mention spam with an explanation', () => {
    const v = evaluateMessage(
      automodConfig(),
      'hi',
      { users: 9, roles: 0, everyone: false },
      { recent: 1, duplicates: 0 },
    );
    expect(v?.trace.ruleType).toBe('mention-spam');
    expect(v?.trace.observed).toBe(9);
    expect(v?.trace.explanation).toMatch(/limit is 5/);
  });

  it('flags blocked, scam and lookalike links but not legitimate ones', () => {
    expect(
      evaluateMessage(
        automodConfig(),
        'free nitro https://discord-nitro.gift/x',
        noMentions,
        { recent: 1, duplicates: 0 },
      )?.trace.ruleType,
    ).toBe('malicious-link');
    expect(
      evaluateMessage(automodConfig(), 'https://dlscord.com/gift', noMentions, {
        recent: 1,
        duplicates: 0,
      })?.trace.ruleType,
    ).toBe('phishing');
    expect(
      evaluateMessage(
        automodConfig(),
        'https://discord.com/channels/1',
        noMentions,
        { recent: 1, duplicates: 0 },
      ),
    ).toBeNull();
    expect(isLookalike('steamcommunlty.com')).toBe('steamcommunity.com');
    expect(isLookalike('example.org')).toBeNull();
  });

  it('enforces allow-lists and invites without punishment', () => {
    const cfg = automodConfig({
      linksMode: 'allowlist',
      allowedDomains: ['nimauria.co.uk'],
      blockInvites: true,
    });
    expect(
      evaluateMessage(cfg, 'see https://yui.nimauria.co.uk', noMentions, {
        recent: 1,
        duplicates: 0,
      }),
    ).toBeNull();
    const v = evaluateMessage(cfg, 'see https://other.example', noMentions, {
      recent: 1,
      duplicates: 0,
    });
    expect(v?.punish).toBe(false);
    expect(v?.deleteMessage).toBe(true);
    expect(
      evaluateMessage(cfg, 'join discord.gg/abc', noMentions, {
        recent: 1,
        duplicates: 0,
      })?.trace.ruleType,
    ).toBe('invite-link');
  });

  it('matches prohibited words on word boundaries with obfuscation', () => {
    const cfg = automodConfig({ wordsEnabled: true, words: ['scam'] });
    expect(
      evaluateMessage(cfg, 'this is a $CAM', noMentions, {
        recent: 1,
        duplicates: 0,
      })?.trace.ruleType,
    ).toBe('prohibited-word');
    expect(
      evaluateMessage(cfg, 'scampi is tasty', noMentions, {
        recent: 1,
        duplicates: 0,
      }),
    ).toBeNull();
  });

  it('flags floods and repeats only past thresholds', () => {
    const cfg = automodConfig();
    expect(
      evaluateMessage(cfg, 'hi', noMentions, { recent: 6, duplicates: 0 }),
    ).toBeNull();
    expect(
      evaluateMessage(cfg, 'hi', noMentions, { recent: 7, duplicates: 0 })
        ?.trace.ruleType,
    ).toBe('message-flood');
    expect(
      evaluateMessage(cfg, 'hi', noMentions, { recent: 1, duplicates: 3 })
        ?.trace.ruleType,
    ).toBe('repeated-message');
  });
});

describe('announcement scheduling', () => {
  const base = {
    id: 'a',
    enabled: true,
    channelId: '1',
    message: 'hi',
    embed: false,
    mode: 'daily',
    intervalMinutes: 60,
    time: '18:00',
    weekday: 'monday',
    timezone: 'Europe/London',
  };

  it('computes local time across DST', () => {
    expect(
      localParts(new Date('2026-07-01T17:00:00Z'), 'Europe/London')?.minutes,
    ).toBe(18 * 60);
    expect(
      localParts(new Date('2026-12-01T18:00:00Z'), 'Europe/London')?.minutes,
    ).toBe(18 * 60);
    expect(localParts(new Date(), 'Not/AZone')).toBeNull();
  });

  it('is due only inside the lateness window and yields stable slots', () => {
    expect(dueSlot(base, new Date('2026-07-01T16:59:00Z'), 30)).toBeNull();
    const slot = dueSlot(base, new Date('2026-07-01T17:00:00Z'), 30);
    expect(slot).toBe('daily:2026-07-01:18:00');
    expect(dueSlot(base, new Date('2026-07-01T17:20:00Z'), 30)).toBe(slot);
    expect(dueSlot(base, new Date('2026-07-01T17:31:00Z'), 30)).toBeNull();
    expect(
      dueSlot(
        { ...base, mode: 'weekly', weekday: 'tuesday' },
        new Date('2026-07-01T17:00:00Z'),
        30,
      ),
    ).toBeNull();
    expect(
      dueSlot(
        { ...base, mode: 'weekly', weekday: 'wednesday' },
        new Date('2026-07-01T17:00:00Z'),
        30,
      ),
    ).not.toBeNull();
    expect(
      dueSlot(
        { ...base, enabled: false },
        new Date('2026-07-01T17:00:00Z'),
        30,
      ),
    ).toBeNull();
  });
});

function fakeContext<C>(
  config: C,
  overrides: Partial<ModuleContext<C>> = {},
): ModuleContext<C> {
  const fail = () => {
    throw new Error('not expected');
  };
  return {
    workspaceId: 'w1',
    module: { id: 'test', version: '0.0.0' },
    connection: {
      id: 'c1',
      platform: 'discord',
      name: 'Sakura',
      capabilities: [
        'actions.message.send',
        'actions.member.roles',
        'presence.voice-snapshot',
      ],
      commandPrefix: '!',
    },
    config,
    has: () => true,
    entitled: () => false,
    limit: () => Infinity,
    platform: {
      sendMessage: vi.fn(async () => ({ messageId: null })),
      addRole: vi.fn(async () => undefined),
      removeRole: vi.fn(async () => undefined),
    } as never,
    moderation: {
      act: fail,
      history: fail,
      getCase: fail,
      activeWarnings: fail,
    } as never,
    leveling: {} as never,
    tickets: {} as never,
    storage: {} as never,
    counters: { hit: () => 1, repeat: () => 1 },
    schedule: { at: vi.fn(async () => undefined) },
    connections: {
      list: vi.fn(async () => []),
      send: vi.fn(async () => undefined),
      setChatModes: vi.fn(async () => undefined),
    },
    chat: { search: vi.fn(async () => []) },
    feeds: { latest: vi.fn(async () => []) },
    log: {
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    },
    render: (t, v) => renderTemplate(t, v),
    now: () => new Date('2026-11-28T12:00:00Z'),
    dashboardUrl: (p) => `https://yui.example${p}`,
    ...overrides,
  };
}

describe('moderation escalation', () => {
  it('escalates to the configured action when the warning threshold is reached', async () => {
    const acts: ModerationRequest[] = [];
    const config = {
      ...(defaultConfig(moderationModule.manifest.config) as never as Record<
        string,
        unknown
      >),
      escalationEnabled: true,
      logChannelId: null,
    };
    let n = 0;
    const ctx = fakeContext(config as never, {
      moderation: {
        act: async (r: ModerationRequest): Promise<ModerationCase> => {
          acts.push(r);
          return {
            id: `c${++n}`,
            number: n,
            action: r.action,
            subjectId: r.subject.externalId,
            subjectName: null,
            reason: r.reason,
            moderatorId: null,
            automated: !!r.rule,
            status: 'applied',
            expiresAt: null,
            createdAt: '',
            error: null,
          };
        },
        activeWarnings: async () => 3,
        history: async () => [],
        getCase: async () => null,
      },
    });
    const replies: unknown[] = [];
    await moderationModule.commands!.warn!(ctx as never, {
      command: 'warn',
      options: {
        member: { externalId: 'u2', displayName: 'Spammer' },
        reason: 'spam',
      },
      actor: { externalId: 'mod', permissions: ['moderate'] },
      channel: null,
      reply: async (m) => void replies.push(m),
    });
    expect(acts.map((a) => a.action)).toEqual(['warn', 'timeout']);
    expect(acts[1]!.rule?.ruleType).toBe('escalation');
    expect(acts[1]!.durationSeconds).toBe(3600);
    expect(acts[0]!.notice).toMatch(/You received a warn in Sakura: spam/);
  });
});

describe('leveling voice tick', () => {
  it('awards only eligible voice participants', async () => {
    const awarded: string[] = [];
    const config = defaultConfig(levelingModule.manifest.config);
    const ctx = fakeContext(config as never, {
      platform: {
        voiceSnapshot: async () => [
          {
            userId: 'a',
            channelId: 'v1',
            selfMuted: false,
            selfDeafened: false,
            idleSeconds: null,
            isBot: false,
          },
          {
            userId: 'b',
            channelId: 'v1',
            selfMuted: true,
            selfDeafened: false,
            idleSeconds: null,
            isBot: false,
          },
          {
            userId: 'c',
            channelId: 'v2',
            selfMuted: false,
            selfDeafened: false,
            idleSeconds: null,
            isBot: false,
          },
          {
            userId: 'd',
            channelId: 'v1',
            selfMuted: false,
            selfDeafened: false,
            idleSeconds: 5000,
            isBot: false,
          },
          {
            userId: 'bot',
            channelId: 'v2',
            selfMuted: false,
            selfDeafened: false,
            idleSeconds: null,
            isBot: true,
          },
        ],
      } as never,
      leveling: {
        awardVoice: async (m: { externalId: string }) => (
          awarded.push(m.externalId),
          null
        ),
      } as never,
    });
    await levelingModule.onTick!(ctx as never);
    // a: eligible; b: muted; c: alone (bots do not count); d: idle beyond the limit.
    expect(awarded).toEqual(['a']);
  });
});
