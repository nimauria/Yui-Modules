import type {
  ChatModes,
  CommandInvocation,
  MemberRef,
  ModerationRequest,
  ModuleContext,
  PeerConnection,
  RecentMessage,
  RuleTrace,
  YuiModule,
} from '@nimauria/yui-sdk';
import {
  applyModes,
  describeModes,
  everyModeOff,
  modeLabel,
  presetModes,
  releaseModes,
  type ModeOutcome,
  type ModePreset,
} from './chat-modes.ts';
import {
  errorText,
  isChatStaff,
  isLiveChat,
  num,
  OFFICIAL,
  OFFICIAL_VERSION,
  str,
} from './shared.ts';

/**
 * Staff controls for live chats. Everything a moderator can do stays on the
 * chat they typed in; only the broadcaster (or `manage_server`) can restrict
 * the workspace's other chats.
 */
export interface ChatControlConfig {
  slowSeconds: number;
  followersMinutes: number;
  lockdownShield: boolean;
  lockdownSlowSeconds: number;
  lockdownFollowersMinutes: number;
  lockdownSubscribersOnly: boolean;
  lockdownEmoteOnly: boolean;
  lockdownUniqueMessages: boolean;
  nukeWindow: number;
  nukeMaxMessages: number;
  nukeMinLength: number;
  nukeMaxTimeout: number;
  nukeSpareVips: boolean;
}

type Ctx = ModuleContext<ChatControlConfig>;

const PLATFORM_NAME: Record<string, string> = {
  discord: 'Discord',
  teamspeak: 'TeamSpeak',
  twitch: 'Twitch',
  youtube: 'YouTube',
};
const SLOW_MAX = 600;
const FOLLOWERS_MAX_MINUTES = 129_600;
const LOCKDOWN_MEMORY_SECONDS = 30 * 86400;
/** Hierarchy position of live-chat moderators; the broadcaster ranks higher. */
const STAFF_POSITION = 50;
const NUKES_PER_MINUTE = 5;
const NUKE_PARALLEL = 5;
/** Stop starting new actions after this long, so the command can still report back. */
const NUKE_BUDGET_MS = 10_000;

const reply = (inv: CommandInvocation, content: string) =>
  inv.reply({ content, ephemeral: true });

const lockdownKey = (connectionId: string) => `lockdown:${connectionId}`;

function lockdownPreset(config: ChatControlConfig): ModePreset {
  return {
    shield: config.lockdownShield,
    slowSeconds: config.lockdownSlowSeconds,
    followersOnlyMinutes: config.lockdownFollowersMinutes,
    subscribersOnly: config.lockdownSubscribersOnly,
    emoteOnly: config.lockdownEmoteOnly,
    uniqueMessages: config.lockdownUniqueMessages,
  };
}

/**
 * Shield mode is a separate switch on the platform, so a change that includes
 * it can fail half way. Record the intent first, so that lifting still works.
 */
async function rememberIfSplit(
  ctx: Ctx,
  key: string,
  stored: ChatModes | null,
  modes: ChatModes,
) {
  if (modes.shield && Object.keys(modes).length > 1)
    await ctx.storage.set(
      key,
      { ...stored, ...modes },
      { ttlSeconds: LOCKDOWN_MEMORY_SECONDS },
    );
}

function skipped(outcome: ModeOutcome): string {
  return outcome.failed.length
    ? ` Not applied here: ${outcome.failed.map((f) => modeLabel(f.key)).join(', ')}.`
    : '';
}

/** Changes the modes of the chat the command came from. Null when nothing was changed (already explained). */
async function change(
  ctx: Ctx,
  inv: CommandInvocation,
  modes: ChatModes,
  prefix = 'Done',
): Promise<ModeOutcome | null> {
  const platform =
    PLATFORM_NAME[ctx.connection.platform] ?? ctx.connection.platform;
  if (!ctx.has('actions.chat.modes')) {
    await reply(
      inv,
      `This ${platform} connection cannot change chat modes, so nothing was changed.`,
    );
    return null;
  }
  if (modes.shield !== undefined && !ctx.has('actions.chat.shield')) {
    await reply(
      inv,
      `This ${platform} connection has no shield mode, so nothing was changed.`,
    );
    return null;
  }
  try {
    const outcome = await applyModes(
      (m) => ctx.platform.setChatModes(m),
      modes,
    );
    ctx.log.info('Chat modes changed by a command.', {
      command: inv.command,
      by: inv.actor.externalId,
      modes: outcome.applied,
    });
    await reply(
      inv,
      `${prefix}: ${describeModes(outcome.applied)}.${skipped(outcome)}`,
    );
    return outcome;
  } catch (error) {
    await reply(inv, `Could not change chat modes: ${errorText(error)}`);
    return null;
  }
}

/** `on` (also when omitted) or `off`; null for anything else. */
export function parseSwitch(value: string | undefined): boolean | null {
  const v = (value ?? 'on').trim().toLowerCase();
  if (v === 'on' || v === 'yes') return true;
  return v === 'off' || v === 'no' ? false : null;
}

const UNITS: Record<string, number> = {
  s: 1,
  m: 60,
  h: 3600,
  d: 86_400,
  w: 604_800,
};

/**
 * A mode value: `on` (or nothing) gives the default, `off` gives null, and a
 * number is in `bare` seconds unless it has a unit. Returns the value in
 * `bare` units, or undefined when it cannot be read.
 */
export function parseModeValue(
  value: string | undefined,
  fallback: number,
  bare: number,
): number | null | undefined {
  const v = (value ?? 'on').trim().toLowerCase();
  if (v === 'on') return fallback;
  if (v === 'off') return null;
  const match = /^(\d{1,7})([smhdw])?$/.exec(v);
  if (!match) return undefined;
  const amount = Number(match[1]);
  return match[2] ? Math.floor((amount * UNITS[match[2]]!) / bare) : amount;
}

async function slow(ctx: Ctx, inv: CommandInvocation) {
  const seconds = parseModeValue(str(inv, 'value'), ctx.config.slowSeconds, 1);
  if (seconds === undefined || (seconds !== null && seconds > SLOW_MAX))
    return reply(inv, `Give a number of seconds up to ${SLOW_MAX}, or "off".`);
  await change(ctx, inv, { slowSeconds: seconds || null });
}

async function followers(ctx: Ctx, inv: CommandInvocation) {
  const minutes = parseModeValue(
    str(inv, 'value'),
    ctx.config.followersMinutes,
    60,
  );
  if (
    minutes === undefined ||
    (minutes !== null && minutes > FOLLOWERS_MAX_MINUTES)
  )
    return reply(
      inv,
      'Give a follow age such as 10 (minutes), 1h or 7d (at most 90 days), or "off".',
    );
  await change(ctx, inv, { followersOnlyMinutes: minutes });
}

function toggle(
  key: 'subscribersOnly' | 'emoteOnly' | 'uniqueMessages' | 'shield',
) {
  return async (ctx: Ctx, inv: CommandInvocation) => {
    const on = parseSwitch(str(inv, 'state'));
    if (on === null) return reply(inv, 'Say "on" or "off".');
    await change(ctx, inv, { [key]: on });
  };
}

async function lockdown(ctx: Ctx, inv: CommandInvocation) {
  const on = parseSwitch(str(inv, 'state'));
  if (on === null) return reply(inv, 'Say "on" or "off".');
  const key = lockdownKey(ctx.connection.id);
  const preset = presetModes(
    lockdownPreset(ctx.config),
    ctx.has('actions.chat.shield'),
  );
  const stored = await ctx.storage.get<ChatModes>(key);
  const modes = on ? preset : releaseModes(stored ?? preset);
  if (ctx.has('actions.chat.modes') && !Object.keys(modes).length)
    return reply(
      inv,
      'The lockdown preset changes nothing on this chat. Adjust it in the Yui console.',
    );
  if (on && ctx.has('actions.chat.modes'))
    await rememberIfSplit(ctx, key, stored, modes);
  const outcome = await change(
    ctx,
    inv,
    modes,
    on ? 'Lockdown on' : 'Lockdown lifted',
  );
  if (!outcome) return;
  if (on)
    await ctx.storage.set(
      key,
      { ...stored, ...outcome.applied },
      { ttlSeconds: LOCKDOWN_MEMORY_SECONDS },
    );
  else await ctx.storage.delete(key);
}

async function normal(ctx: Ctx, inv: CommandInvocation) {
  const outcome = await change(
    ctx,
    inv,
    everyModeOff(ctx.has('actions.chat.shield')),
    'Chat is back to normal',
  );
  if (outcome) await ctx.storage.delete(lockdownKey(ctx.connection.id));
}

// ------------------------------------------------------------- every chat

/** Restricting other chats is reserved for the broadcaster and `manage_server`, whatever the manifest says. */
function mayControlEveryChat(inv: CommandInvocation): boolean {
  return inv.actor.permissions.includes('manage_server');
}

async function lockOne(
  ctx: Ctx,
  peer: PeerConnection,
  on: boolean,
): Promise<string> {
  const name = `${peer.name} (${PLATFORM_NAME[peer.platform] ?? peer.platform})`;
  if (!peer.capabilities.includes('actions.chat.modes'))
    return `${name}: cannot change chat modes.`;
  const key = lockdownKey(peer.id);
  try {
    const stored = await ctx.storage.get<ChatModes>(key);
    // Lifting only undoes what a Yui lockdown set, so a chat's own settings survive.
    if (!on && !stored) return `${name}: no lockdown to lift.`;
    const modes = on
      ? presetModes(
          lockdownPreset(ctx.config),
          peer.capabilities.includes('actions.chat.shield'),
        )
      : releaseModes(stored!);
    if (!Object.keys(modes).length)
      return `${name}: the preset changes nothing here.`;
    if (on) await rememberIfSplit(ctx, key, stored, modes);
    const outcome = await applyModes(
      (m) => ctx.connections.setChatModes(peer.id, m),
      modes,
    );
    if (on)
      await ctx.storage.set(
        key,
        { ...stored, ...outcome.applied },
        { ttlSeconds: LOCKDOWN_MEMORY_SECONDS },
      );
    else if (outcome.failed.every((f) => f.code === 'unsupported'))
      await ctx.storage.delete(key);
    return `${name}: ${describeModes(outcome.applied)}.${skipped(outcome)}`;
  } catch (error) {
    return `${name}: ${errorText(error)}`;
  }
}

function everyChat(on: boolean) {
  return async (ctx: Ctx, inv: CommandInvocation) => {
    if (!mayControlEveryChat(inv))
      return reply(
        inv,
        'Only the broadcaster or a server manager can lock down every chat.',
      );
    const peers = (await ctx.connections.list()).filter((p) =>
      isLiveChat(p.platform),
    );
    if (!peers.length)
      return reply(inv, 'This community has no live chats connected.');
    const lines = await Promise.all(peers.map((p) => lockOne(ctx, p, on)));
    ctx.log.info('Lockdown across every live chat.', {
      on,
      by: inv.actor.externalId,
      chats: peers.length,
    });
    // Live chats show one line; Discord shows the list.
    await reply(
      inv,
      `${on ? 'Lockdown' : 'Lockdown lifted'}: ${lines.join(isLiveChat(ctx.connection.platform) ? ' ' : '\n')}`,
    );
  };
}

// ----------------------------------------------------------------- nuke

function isProtected(config: ChatControlConfig, member: MemberRef): boolean {
  return (
    isChatStaff(member) ||
    (config.nukeSpareVips && !!member.roleIds?.includes('vip'))
  );
}

/** Badges on a stored message can be out of date, so the platform is asked as well. */
async function currentlyProtected(ctx: Ctx, userId: string): Promise<boolean> {
  const member = await ctx.platform.getMember(userId).catch(() => null);
  return (
    !!member &&
    ((member.hierarchyPosition ?? 0) >= STAFF_POSITION ||
      isProtected(ctx.config, member))
  );
}

async function nuke(ctx: Ctx, inv: CommandInvocation) {
  const cfg = ctx.config;
  const phrase = str(inv, 'phrase')?.trim() ?? '';
  if (str(inv, 'extra')?.trim())
    return reply(
      inv,
      'Put quotes around a phrase of several words, then the optional timeout. Nothing was removed.',
    );
  if (Array.from(phrase.replace(/\s+/g, '')).length < cfg.nukeMinLength)
    return reply(
      inv,
      `The phrase must be at least ${cfg.nukeMinLength} characters long. Nothing was removed.`,
    );
  const timeout = num(inv, 'timeout');
  if (timeout !== undefined && timeout > cfg.nukeMaxTimeout)
    return reply(
      inv,
      `A nuke can time viewers out for at most ${cfg.nukeMaxTimeout} seconds. Nothing was removed.`,
    );
  const canDelete = ctx.has('actions.message.delete');
  if (timeout && !ctx.has('actions.member.timeout'))
    return reply(
      inv,
      'This connection cannot time viewers out. Nothing was removed.',
    );
  if (!timeout && !canDelete)
    return reply(inv, 'This connection cannot delete messages.');
  if (ctx.counters.hit('nuke', 60) > NUKES_PER_MINUTE)
    return reply(inv, 'Too many nukes in a minute. Try again shortly.');

  const found = await ctx.chat.search({
    containing: phrase,
    withinSeconds: cfg.nukeWindow,
    limit: 200,
  });
  const spared = new Set([
    inv.actor.externalId,
    ...found
      .filter((m) => isProtected(cfg, m.author))
      .map((m) => m.author.externalId),
  ]);
  const eligible = found.filter((m) => !spared.has(m.author.externalId));
  const targets = eligible.slice(0, cfg.nukeMaxMessages);
  if (!targets.length) return reply(inv, 'No recent viewer messages matched.');

  const rule: RuleTrace = {
    ruleId: 'chat-control.nuke',
    ruleType: 'phrase-removal',
    explanation: `Message contained a phrase removed with the nuke command (last ${cfg.nukeWindow}s).`,
    observed: targets.length,
    windowSeconds: cfg.nukeWindow,
    matched: phrase,
  };
  const byAuthor = new Map<string, RecentMessage[]>();
  for (const m of targets)
    byAuthor.set(m.author.externalId, [
      ...(byAuthor.get(m.author.externalId) ?? []),
      m,
    ]);
  const queue = [...byAuthor.values()];
  const deadline = ctx.now().getTime() + NUKE_BUDGET_MS;
  const tally = {
    removed: 0,
    timedOut: 0,
    failed: 0,
    staff: 0,
    unfinished: false,
  };

  const act = async (request: ModerationRequest): Promise<boolean> => {
    try {
      const result = await ctx.moderation.act(request);
      if (result.status === 'applied') return true;
    } catch (error) {
      ctx.log.warn('A nuke action failed.', { error: errorText(error) });
    }
    tally.failed++;
    return false;
  };
  const clear = async (messages: RecentMessage[]) => {
    const subject = messages[0]!.author;
    if (await currentlyProtected(ctx, subject.externalId)) {
      tally.staff++;
      return;
    }
    const common = {
      subject,
      moderator: inv.actor,
      rule,
      reason: 'Removed with the nuke command.',
    };
    for (const m of messages) {
      if (!canDelete) break;
      if (ctx.now().getTime() > deadline) {
        tally.unfinished = true;
        return;
      }
      const done = await act({
        ...common,
        action: 'delete_message',
        message: { channelId: m.channelId, messageId: m.messageId },
        evidence: [{ kind: 'message', value: m.content }],
      });
      if (done) tally.removed++;
    }
    if (
      timeout &&
      (await act({
        ...common,
        action: 'timeout',
        durationSeconds: timeout,
        evidence: [{ kind: 'message', value: messages[0]!.content }],
      }))
    )
      tally.timedOut++;
  };
  await Promise.all(
    Array.from({ length: NUKE_PARALLEL }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        if (ctx.now().getTime() > deadline) {
          tally.unfinished = true;
          return;
        }
        await clear(next);
      }
    }),
  );

  // The phrase is not repeated: it may be exactly what should not appear in chat.
  const staff = tally.staff + spared.size - 1;
  await reply(
    inv,
    [
      `Nuke: ${tally.removed} messages removed${timeout ? `, ${tally.timedOut} viewers timed out` : ''}.`,
      staff > 0 ? 'Protected members were left alone.' : '',
      tally.failed
        ? `${tally.failed} actions failed (see the moderation cases).`
        : '',
      tally.unfinished || eligible.length > targets.length
        ? 'More matches remain; run it again.'
        : '',
    ]
      .filter(Boolean)
      .join(' '),
  );
}

// ------------------------------------------------------------- manifest

const stateOption = {
  name: 'state',
  type: 'string',
  description: 'on (default) or off',
  maxLength: 3,
} as const;
const LIVE = ['twitch', 'youtube'] as const;
const MANAGERS = ['twitch', 'youtube', 'discord'] as const;

export const chatControlModule: YuiModule<ChatControlConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.chat-control',
    name: 'Chat control',
    description:
      'Live-chat modes, phrase clean-up and lockdown from chat commands.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: MANAGERS,
    permissions: [
      'platform.chat.modes',
      'platform.member.read',
      'core.moderation',
      'core.feed',
      'core.connections',
      'core.storage',
    ],
    events: [],
    commands: [
      {
        name: 'slow',
        description: 'Set slow mode',
        requires: 'moderate',
        platforms: LIVE,
        options: [
          {
            name: 'value',
            type: 'string',
            description: 'Seconds, or off',
            maxLength: 10,
          },
        ],
      },
      {
        name: 'followers',
        description: 'Set followers-only chat',
        requires: 'moderate',
        platforms: LIVE,
        options: [
          {
            name: 'value',
            type: 'string',
            description: 'Follow age (10, 1h, 7d), or off',
            maxLength: 10,
          },
        ],
      },
      {
        name: 'subonly',
        description: 'Subscribers-only chat',
        requires: 'moderate',
        platforms: LIVE,
        options: [stateOption],
      },
      {
        name: 'emoteonly',
        description: 'Emote-only chat',
        requires: 'moderate',
        platforms: LIVE,
        options: [stateOption],
      },
      {
        name: 'uniquechat',
        description: 'Require unique messages',
        requires: 'moderate',
        platforms: LIVE,
        options: [stateOption],
      },
      {
        name: 'shield',
        description: "The platform's shield mode",
        requires: 'moderate',
        platforms: LIVE,
        options: [stateOption],
      },
      {
        name: 'lockdown',
        description: 'Apply the lockdown preset to this chat',
        requires: 'moderate',
        platforms: LIVE,
        options: [stateOption],
      },
      {
        name: 'normal',
        description: 'Turn every chat restriction off in this chat',
        requires: 'moderate',
        platforms: LIVE,
      },
      {
        name: 'nuke',
        description: 'Remove recent messages containing a phrase',
        requires: 'moderate',
        platforms: LIVE,
        cooldownSeconds: 5,
        options: [
          {
            name: 'phrase',
            type: 'string',
            description: 'Phrase (use quotes for several words)',
            required: true,
            maxLength: 100,
          },
          {
            name: 'timeout',
            type: 'duration',
            description: 'Also time the authors out, e.g. 10m',
          },
          {
            name: 'extra',
            type: 'string',
            description: 'Leave empty',
            maxLength: 200,
            rest: true,
          },
        ],
      },
      {
        name: 'lockdown-all',
        description: 'Lock down every live chat of this community',
        requires: 'manage_server',
        platforms: MANAGERS,
      },
      {
        name: 'unlock-all',
        description: 'Lift the lockdown on every live chat',
        requires: 'manage_server',
        platforms: MANAGERS,
      },
    ],
    config: {
      fields: {
        slowSeconds: {
          type: 'integer',
          label: 'Default slow mode (seconds)',
          default: 30,
          min: 1,
          max: SLOW_MAX,
        },
        followersMinutes: {
          type: 'integer',
          label: 'Default follow age (minutes)',
          default: 10,
          min: 0,
          max: FOLLOWERS_MAX_MINUTES,
        },
        lockdownShield: {
          type: 'boolean',
          label: 'Use shield mode where available',
          default: true,
        },
        lockdownSlowSeconds: {
          type: 'integer',
          label: 'Slow mode (seconds, 0: leave as is)',
          default: 30,
          min: 0,
          max: SLOW_MAX,
        },
        lockdownFollowersMinutes: {
          type: 'integer',
          label: 'Followers-only age (minutes, -1: leave as is)',
          default: 10,
          min: -1,
          max: FOLLOWERS_MAX_MINUTES,
        },
        lockdownSubscribersOnly: {
          type: 'boolean',
          label: 'Subscribers only',
          default: false,
        },
        lockdownEmoteOnly: {
          type: 'boolean',
          label: 'Emotes only',
          default: false,
        },
        lockdownUniqueMessages: {
          type: 'boolean',
          label: 'Unique messages',
          default: true,
        },
        nukeWindow: {
          type: 'duration',
          label: 'Search messages from the last',
          default: 300,
          min: 30,
          max: 3600,
        },
        nukeMaxMessages: {
          type: 'integer',
          label: 'Most messages removed at once',
          default: 40,
          min: 1,
          max: 100,
        },
        nukeMinLength: {
          type: 'integer',
          label: 'Shortest phrase allowed (characters)',
          default: 4,
          min: 3,
          max: 50,
        },
        nukeMaxTimeout: {
          type: 'duration',
          label: 'Longest timeout a nuke may give',
          default: 86400,
          min: 60,
          max: 14 * 86400,
        },
        nukeSpareVips: {
          type: 'boolean',
          label: 'Leave VIPs alone',
          description: 'The broadcaster and moderators are always left alone.',
          default: true,
        },
      },
      sections: [
        { title: 'Defaults', fields: ['slowSeconds', 'followersMinutes'] },
        {
          title: 'Lockdown preset',
          description:
            'Used by lockdown and lockdown-all. For lockdown-all, the preset of the chat or server where it is typed applies.',
          fields: [
            'lockdownShield',
            'lockdownSlowSeconds',
            'lockdownFollowersMinutes',
            'lockdownSubscribersOnly',
            'lockdownEmoteOnly',
            'lockdownUniqueMessages',
          ],
        },
        {
          title: 'Nuke',
          fields: [
            'nukeWindow',
            'nukeMaxMessages',
            'nukeMinLength',
            'nukeMaxTimeout',
            'nukeSpareVips',
          ],
        },
      ],
    },
    tier: 'free',
  },
  commands: {
    slow,
    followers,
    subonly: toggle('subscribersOnly'),
    emoteonly: toggle('emoteOnly'),
    uniquechat: toggle('uniqueMessages'),
    shield: toggle('shield'),
    lockdown,
    normal,
    nuke,
    'lockdown-all': everyChat(true),
    'unlock-all': everyChat(false),
  },
};
