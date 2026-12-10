import type {
  ChatModes,
  EventOf,
  ModuleContext,
  PeerConnection,
  StreamEvent,
  StreamEventKind,
  YuiModule,
} from '@nimauria/yui-sdk';
import {
  applyModes,
  describeModes,
  presetModes,
  releaseModes,
} from './chat-modes.ts';
import {
  errorText,
  OFFICIAL,
  OFFICIAL_VERSION,
  safeViewerName,
  safeViewerText,
} from './shared.ts';

/**
 * Alerts for stream events: a list of "when this happens, say that, there"
 * rules. Everything a viewer supplied is sanitised before Yui repeats it, and
 * bursts (follow floods, many gifts at once) are cut short.
 */
export interface AlertRule {
  name: string;
  enabled: boolean;
  event: string;
  minAmount: number;
  unit: string;
  rewardTitle: string;
  message: string;
  includeMessage: boolean;
  thisChat: boolean;
  connections: string[];
  discordChannelId: string | null;
  stopAfter: boolean;
}

export interface StreamAlertsConfig {
  rules: AlertRule[];
  burstLimit: number;
  burstWindow: number;
  burstMessage: string;
  maxPerMinute: number;
  statusCooldown: number;
  raidWelcomeEnabled: boolean;
  raidWelcomeMinViewers: number;
  raidWelcomeMessage: string;
  raidModeEnabled: boolean;
  raidModeMinViewers: number;
  raidModeDuration: number;
  raidModeShield: boolean;
  raidModeSlowSeconds: number;
  raidModeFollowersMinutes: number;
  raidModeSubscribersOnly: boolean;
  raidModeEmoteOnly: boolean;
  raidModeUniqueMessages: boolean;
  raidModeMessage: string;
}

type Ctx = ModuleContext<StreamAlertsConfig>;
type Destination = Pick<
  AlertRule,
  'thisChat' | 'connections' | 'discordChannelId'
>;

const EVENT_KINDS: readonly StreamEventKind[] = [
  'online',
  'offline',
  'follow',
  'subscription',
  'gift',
  'tip',
  'raid',
  'redemption',
];
const PLATFORM_NAME: Record<string, string> = {
  twitch: 'Twitch',
  youtube: 'YouTube',
};
const MAX_ALERT_LENGTH = 400;
const HERE: Destination = {
  thisChat: true,
  connections: [],
  discordChannelId: null,
};

function rule(
  event: StreamEventKind,
  name: string,
  message: string,
): AlertRule {
  return {
    name,
    enabled: true,
    event,
    minAmount: 0,
    unit: '',
    rewardTitle: '',
    message,
    includeMessage: false,
    thisChat: true,
    connections: [],
    discordChannelId: null,
    stopAfter: false,
  };
}

const DEFAULT_RULES: readonly AlertRule[] = [
  rule('follow', 'New follower', 'Thank you for the follow, {user}!'),
  rule(
    'subscription',
    'Subscriber or member',
    'Thank you for supporting the channel, {user}!',
  ),
  rule(
    'gift',
    'Gifts',
    'Thank you for the community gifts, {user}! Gifts this time: {amount}.',
  ),
  rule('tip', 'Tip', 'Thank you for the {tip}, {user}!'),
  rule(
    'raid',
    'Incoming raid',
    '{user} is raiding with {amount} viewers. Welcome in, everyone!',
  ),
];

/** The rules an event fires, in order. A rule marked `stopAfter` ends the list. */
export function matchingRules(
  rules: readonly AlertRule[],
  event: Pick<StreamEvent, 'kind' | 'amount' | 'unit' | 'reward'>,
): AlertRule[] {
  const same = (a: string, b: string | null | undefined) =>
    a.trim().toLowerCase() === (b ?? '').trim().toLowerCase();
  const out: AlertRule[] = [];
  for (const r of rules) {
    if (!r.enabled || r.event !== event.kind || !r.message.trim()) continue;
    if (
      r.minAmount > 0 &&
      (event.amount === null || event.amount < r.minAmount)
    )
      continue;
    if (r.unit.trim() && !same(r.unit, event.unit)) continue;
    if (
      event.kind === 'redemption' &&
      r.rewardTitle.trim() &&
      !same(r.rewardTitle, event.reward?.title)
    )
      continue;
    out.push(r);
    if (r.stopAfter) break;
  }
  return out;
}

/** Renders a template for an event, with every viewer-supplied value made inert. */
export function alertText(
  ctx: Pick<Ctx, 'render' | 'connection'>,
  template: string,
  event: StreamEvent,
  includeMessage: boolean,
): string {
  const channel = ctx.connection.name;
  const aboutChannel = event.kind === 'online' || event.kind === 'offline';
  const user = event.member
    ? safeViewerName(event.member.displayName)
    : aboutChannel
      ? channel
      : 'an anonymous viewer';
  const amount =
    event.amount === null
      ? ''
      : Number.isInteger(event.amount)
        ? String(event.amount)
        : event.amount.toFixed(2);
  const unit = safeViewerName(event.unit, 8, '');
  const rendered = ctx
    .render(template, {
      user: { display: user, name: user },
      amount,
      unit,
      tip: amount ? `${amount} ${unit}`.trim() : 'support',
      tier: safeViewerName(event.tier, 40, ''),
      reward: safeViewerName(event.reward?.title, 60, ''),
      message: includeMessage ? safeViewerText(event.message, 200) : '',
      channel: { display: channel, name: channel },
      platform:
        PLATFORM_NAME[ctx.connection.platform] ?? ctx.connection.platform,
    })
    .replace(/\s+/g, ' ')
    .trim()
    // Alerts never ping a whole server, however the words got there.
    .replace(/@(?=everyone|here)/gi, '@​');
  const command = ['/', '.', ctx.connection.commandPrefix].some(
    (p) => p && rendered.startsWith(p),
  );
  const safe =
    command && template.trimStart().startsWith('{')
      ? `› ${rendered}`
      : rendered;
  const chars = Array.from(safe);
  return chars.length <= MAX_ALERT_LENGTH
    ? safe
    : `${chars.slice(0, MAX_ALERT_LENGTH - 1).join('')}…`;
}

async function post(
  ctx: Ctx,
  destination: Destination,
  text: string,
  peers: () => Promise<PeerConnection[]>,
) {
  if (!text) return;
  const send = async (to: string, deliver: () => Promise<unknown>) => {
    if (ctx.counters.hit('sent', 60) > ctx.config.maxPerMinute) {
      ctx.log.warn('Alert dropped: too many alerts in a minute.', {
        destination: to,
      });
      return;
    }
    await deliver().catch((error: unknown) =>
      ctx.log.warn('Alert could not be posted.', {
        destination: to,
        error: errorText(error),
      }),
    );
  };
  const others = destination.connections.filter(
    (id) => id !== ctx.connection.id,
  );
  if (destination.thisChat || others.length < destination.connections.length)
    await send(ctx.connection.id, () =>
      ctx.platform.sendMessage(
        { server: true },
        { content: text, allowedMentions: {} },
      ),
    );
  if (!others.length) return;
  const known = await peers();
  for (const id of others) {
    const peer = known.find((p) => p.id === id);
    if (!peer) {
      ctx.log.warn(
        'Alert destination is no longer connected to this community.',
        { destination: id },
      );
      continue;
    }
    const channelId =
      peer.platform === 'discord' ? destination.discordChannelId : null;
    if (peer.platform === 'discord' && !channelId) {
      ctx.log.warn(
        'Alert not posted to Discord: the rule has no Discord channel.',
        { destination: id },
      );
      continue;
    }
    await send(id, () =>
      ctx.connections.send(
        id,
        { content: text },
        channelId ? { channelId } : undefined,
      ),
    );
  }
}

// ------------------------------------------------------- raid chat modes

const raidModeKey = (ctx: Ctx) => `raidmode:${ctx.connection.id}`;

interface RaidModeState {
  token: string;
  modes: ChatModes;
}

/** Restricts this chat for a while after a large raid, then lifts what it set. */
async function raidMode(
  ctx: Ctx,
  event: StreamEvent,
  peers: () => Promise<PeerConnection[]>,
) {
  const cfg = ctx.config;
  if (!cfg.raidModeEnabled || (event.amount ?? 0) < cfg.raidModeMinViewers)
    return;
  if (!ctx.has('actions.chat.modes')) {
    ctx.log.info(
      'Raid chat mode skipped: this connection cannot change chat modes.',
    );
    return;
  }
  const modes = presetModes(
    {
      shield: cfg.raidModeShield,
      slowSeconds: cfg.raidModeSlowSeconds,
      followersOnlyMinutes: cfg.raidModeFollowersMinutes,
      subscribersOnly: cfg.raidModeSubscribersOnly,
      emoteOnly: cfg.raidModeEmoteOnly,
      uniqueMessages: cfg.raidModeUniqueMessages,
    },
    ctx.has('actions.chat.shield'),
  );
  if (!Object.keys(modes).length) return;
  const key = raidModeKey(ctx);
  const earlier = await ctx.storage.get<RaidModeState>(key);
  const state: RaidModeState = {
    token: event.id.slice(0, 150),
    modes: { ...earlier?.modes, ...modes },
  };
  const until = new Date(ctx.now().getTime() + cfg.raidModeDuration * 1000);
  // The end is arranged before the start, so a failure cannot leave chat restricted for good.
  await ctx.storage.set(key, state, {
    ttlSeconds: cfg.raidModeDuration + 86400,
  });
  await ctx.schedule.at(
    until,
    'raid-mode-end',
    { token: state.token },
    `raid-mode:${ctx.connection.id}:${state.token}`,
  );
  try {
    const outcome = await applyModes(
      (m) => ctx.platform.setChatModes(m),
      modes,
    );
    ctx.log.info('Raid chat mode on.', {
      viewers: event.amount,
      modes: outcome.applied,
    });
    if (cfg.raidModeMessage.trim())
      await post(
        ctx,
        HERE,
        alertText(ctx, cfg.raidModeMessage, event, false),
        peers,
      );
  } catch (error) {
    ctx.log.warn('Raid chat mode could not be applied.', {
      error: errorText(error),
      modes: describeModes(modes),
    });
  }
}

async function endRaidMode(
  ctx: Ctx,
  payload: Readonly<Record<string, unknown>>,
) {
  const key = raidModeKey(ctx);
  const state = await ctx.storage.get<RaidModeState>(key);
  // A later raid replaces the token and brings its own end.
  if (!state || state.token !== payload.token || !ctx.has('actions.chat.modes'))
    return;
  const outcome = await applyModes(
    (m) => ctx.platform.setChatModes(m),
    releaseModes(state.modes),
  );
  // Throwing makes the queue try again.
  if (outcome.failed.some((f) => f.code !== 'unsupported'))
    throw new Error('Some chat modes could not be lifted yet.');
  await ctx.storage.delete(key);
}

// --------------------------------------------------------------- events

async function onStream(ctx: Ctx, event: EventOf<'stream.event'>) {
  const cfg = ctx.config;
  if (ctx.counters.hit(`event:${event.id}`, 600) > 1) return;
  let cached: Promise<PeerConnection[]> | null = null;
  const peers = () => (cached ??= ctx.connections.list());

  if (event.kind === 'raid') await raidMode(ctx, event, peers);
  const rules = matchingRules(cfg.rules, event);
  const welcome =
    event.kind === 'raid' &&
    cfg.raidWelcomeEnabled &&
    (event.amount ?? 0) >= cfg.raidWelcomeMinViewers;
  if (!rules.length && !welcome) return;

  if (event.kind === 'online' || event.kind === 'offline') {
    // Streams that drop and reconnect are announced once.
    if (
      cfg.statusCooldown > 0 &&
      !(await ctx.storage.claim(`status:${ctx.connection.id}:${event.kind}`, {
        ttlSeconds: cfg.statusCooldown,
      }))
    )
      return;
  } else {
    // Following, unfollowing and following again is thanked once.
    if (
      event.kind === 'follow' &&
      event.member &&
      ctx.counters.hit(`follow:${event.member.externalId}`, 3600) > 1
    )
      return;
    if (
      ctx.counters.hit(`burst:${event.kind}`, cfg.burstWindow) > cfg.burstLimit
    ) {
      if (
        cfg.burstMessage.trim() &&
        ctx.counters.hit(
          `burst-notice:${event.kind}`,
          Math.max(cfg.burstWindow * 4, 120),
        ) === 1
      )
        // The notice names nobody.
        await post(
          ctx,
          rules[0] ?? HERE,
          alertText(
            ctx,
            cfg.burstMessage,
            {
              ...event,
              member: null,
              message: null,
              reward: null,
              amount: null,
            },
            false,
          ),
          peers,
        );
      return;
    }
  }

  for (const r of rules)
    await post(
      ctx,
      r,
      alertText(ctx, r.message, event, r.includeMessage),
      peers,
    );
  if (welcome && cfg.raidWelcomeMessage.trim())
    await post(
      ctx,
      HERE,
      alertText(ctx, cfg.raidWelcomeMessage, event, false),
      peers,
    );
}

export const streamAlertsModule: YuiModule<StreamAlertsConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.stream-alerts',
    name: 'Stream alerts',
    description:
      'Messages for follows, subscriptions, gifts, tips, raids, redemptions and going live, in chat or elsewhere.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['twitch', 'youtube'],
    permissions: [
      'platform.message.send',
      'platform.chat.modes',
      'core.connections',
      'core.storage',
      'core.schedule',
    ],
    events: ['stream.event'],
    commands: [],
    config: {
      fields: {
        rules: {
          type: 'object-list',
          label: 'Alert rules',
          maxItems: 50,
          default: DEFAULT_RULES as unknown as Record<string, unknown>[],
          fields: {
            name: {
              type: 'string',
              label: 'Name',
              default: 'Alert',
              maxLength: 40,
            },
            enabled: { type: 'boolean', label: 'Enabled', default: true },
            event: {
              type: 'string',
              label: 'When',
              default: 'follow',
              enum: EVENT_KINDS,
            },
            minAmount: {
              type: 'number',
              label: 'At least (amount, viewers, gifts or months; 0: any)',
              default: 0,
              min: 0,
              max: 1_000_000_000,
            },
            unit: {
              type: 'string',
              label: 'Only this unit (bits or a currency code; empty: any)',
              default: '',
              maxLength: 8,
            },
            rewardTitle: {
              type: 'string',
              label: 'Only this reward (redemptions; empty: any)',
              default: '',
              maxLength: 100,
            },
            message: {
              type: 'string',
              label: 'Message',
              description:
                'Placeholders: {user}, {amount}, {unit}, {tip}, {tier}, {reward}, {message}, {channel}, {platform}.',
              default: '',
              template: true,
              maxLength: 400,
            },
            includeMessage: {
              type: 'boolean',
              label:
                "Allow {message}: repeat the viewer's message (links removed)",
              default: false,
            },
            thisChat: {
              type: 'boolean',
              label: 'Post in the chat where it happened',
              default: true,
            },
            connections: {
              type: 'id-list',
              idKind: 'connection',
              label: 'Also post to these connections',
              default: [],
              maxItems: 5,
            },
            discordChannelId: {
              type: 'id',
              idKind: 'channel',
              label: 'Discord channel (for Discord connections)',
              default: null,
            },
            stopAfter: {
              type: 'boolean',
              label: 'Skip later rules when this one matches',
              default: false,
            },
          },
        },
        burstLimit: {
          type: 'integer',
          label: 'Alerts of one kind allowed',
          default: 5,
          min: 1,
          max: 50,
        },
        burstWindow: {
          type: 'duration',
          label: 'Within',
          default: 30,
          min: 5,
          max: 600,
        },
        burstMessage: {
          type: 'string',
          label: 'Said once when alerts are cut short (empty: nothing)',
          default: 'Lots happening at once. Thank you, everyone!',
          template: true,
          maxLength: 200,
        },
        maxPerMinute: {
          type: 'integer',
          label: 'Most alert messages per minute',
          default: 20,
          min: 1,
          max: 60,
        },
        statusCooldown: {
          type: 'duration',
          label: 'Do not repeat going live or offline within',
          default: 600,
          min: 0,
          max: 86400,
        },
        raidWelcomeEnabled: {
          type: 'boolean',
          label: 'Raid welcome',
          default: false,
        },
        raidWelcomeMinViewers: {
          type: 'integer',
          label: 'For raids of at least',
          default: 5,
          min: 1,
          max: 1_000_000,
        },
        raidWelcomeMessage: {
          type: 'string',
          label: 'Welcome message',
          default:
            'Welcome, everyone arriving with {user}! Make yourselves at home.',
          template: true,
          maxLength: 400,
        },
        raidModeEnabled: {
          type: 'boolean',
          label: 'Restrict chat during large raids',
          default: false,
        },
        raidModeMinViewers: {
          type: 'integer',
          label: 'For raids of at least (viewers)',
          default: 100,
          min: 2,
          max: 1_000_000,
        },
        raidModeDuration: {
          type: 'duration',
          label: 'For',
          default: 300,
          min: 60,
          max: 3600,
        },
        raidModeShield: {
          type: 'boolean',
          label: 'Shield mode where available',
          default: false,
        },
        raidModeSlowSeconds: {
          type: 'integer',
          label: 'Slow mode (seconds, 0: leave as is)',
          default: 10,
          min: 0,
          max: 600,
        },
        raidModeFollowersMinutes: {
          type: 'integer',
          label: 'Followers-only age (minutes, -1: leave as is)',
          default: -1,
          min: -1,
          max: 129_600,
        },
        raidModeSubscribersOnly: {
          type: 'boolean',
          label: 'Subscribers only',
          default: false,
        },
        raidModeEmoteOnly: {
          type: 'boolean',
          label: 'Emotes only',
          default: false,
        },
        raidModeUniqueMessages: {
          type: 'boolean',
          label: 'Unique messages',
          default: true,
        },
        raidModeMessage: {
          type: 'string',
          label: 'Message when restrictions start (empty: nothing)',
          default:
            'Chat is restricted for a few minutes while the raid settles in.',
          template: true,
          maxLength: 200,
        },
      },
      sections: [
        { title: 'Rules', fields: ['rules'] },
        {
          title: 'Bursts',
          fields: [
            'burstLimit',
            'burstWindow',
            'burstMessage',
            'maxPerMinute',
            'statusCooldown',
          ],
        },
        {
          title: 'Raid welcome',
          fields: [
            'raidWelcomeEnabled',
            'raidWelcomeMinViewers',
            'raidWelcomeMessage',
          ],
        },
        {
          title: 'Raid chat restrictions',
          description:
            'When they end, the settings listed here are turned off, even if they were on before the raid.',
          fields: [
            'raidModeEnabled',
            'raidModeMinViewers',
            'raidModeDuration',
            'raidModeShield',
            'raidModeSlowSeconds',
            'raidModeFollowersMinutes',
            'raidModeSubscribersOnly',
            'raidModeEmoteOnly',
            'raidModeUniqueMessages',
            'raidModeMessage',
          ],
        },
      ],
    },
    limits: [{ field: 'rules', limit: 'automation.alert-rules' }],
    tier: 'free',
  },
  events: { 'stream.event': onStream },
  jobs: { 'raid-mode-end': endRaidMode },
};
