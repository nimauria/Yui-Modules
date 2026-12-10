import type {
  CommandInvocation,
  EventOf,
  ModuleContext,
  YuiModule,
} from '@nimauria/yui-sdk';
import { localParts } from './announcements.ts';
import { card } from './creator-alerts.ts';
import {
  errorText,
  isLiveChat,
  OFFICIAL,
  OFFICIAL_VERSION,
  safeViewerName,
  safeViewerText,
  str,
} from './shared.ts';

/**
 * Promotion for streamers and communities: a go-live notice, social links, the
 * stream schedule, shoutouts and timed reminders while a stream is running.
 * It only posts in the community's own connected chats.
 */
export interface PromoConfig {
  links: { label: string; url: string }[];
  announcements: {
    connection: string | null;
    channelId: string | null;
    roleId: string | null;
  }[];
  announceCard: string;
  announceMessage: string;
  announceCooldown: number;
  schedule: { day: string; time: string; title: string }[];
  timezone: string;
  shoutoutMessage: string;
  shoutRaids: boolean;
  shoutRaidMinViewers: number;
  timerMessages: string[];
  timerMinutes: number;
  timerMinChat: number;
  timerOnlyLive: boolean;
  timerChannelId: string | null;
}

type Ctx = ModuleContext<PromoConfig>;

const DAYS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];
const PLATFORM_NAME: Record<string, string> = {
  twitch: 'Twitch',
  youtube: 'YouTube',
};
const LIVE_TTL_SECONDS = 48 * 3600;
const WEB_ADDRESS = /^https?:\/\/[^\s<>]+$/i;

const liveKey = (ctx: Ctx) => `live:${ctx.connection.id}`;
const timerKey = (ctx: Ctx) => `timer:${ctx.connection.id}`;

interface TimerState {
  last: string;
  next: number;
}

/** Chat messages since the last timed post. Kept in memory: a restart only delays one reminder. */
const chatter = new Map<string, number>();
const chatterKey = (ctx: Ctx) => `${ctx.workspaceId}|${ctx.connection.id}`;

/** How much fits in one message. */
function room(platform: string): number {
  if (platform === 'youtube') return 200;
  if (platform === 'twitch') return 500;
  return platform === 'teamspeak' ? 1000 : 2000;
}

/** As many whole items as fit in one message. */
export function fit(
  items: readonly string[],
  separator: string,
  max: number,
): string {
  let out = '';
  for (const item of items) {
    const next = out ? `${out}${separator}${item}` : item;
    if (next.length > max) break;
    out = next;
  }
  return out;
}

const tidy = (text: string) => text.replace(/[^\S\n]{2,}/g, ' ').trim();

// -------------------------------------------------------------- schedule

/** How far `timeZone` is ahead of UTC at an instant, in milliseconds. */
function offsetAt(instant: number, timeZone: string): number {
  const local = localParts(new Date(instant), timeZone)!;
  const wall = Date.parse(`${local.date}T00:00:00Z`) + local.minutes * 60_000;
  return wall - Math.floor(instant / 60_000) * 60_000;
}

/** The coming streams, soonest first. An unknown time zone is read as UTC. */
export function upcoming(
  schedule: PromoConfig['schedule'],
  timezone: string,
  now: Date,
  count = 3,
): { at: Date; title: string }[] {
  const zone = localParts(now, timezone) ? timezone : 'UTC';
  const today = Date.parse(`${localParts(now, zone)!.date}T00:00:00Z`);
  const out: { at: Date; title: string }[] = [];
  for (const slot of schedule) {
    const time = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(slot.time.trim());
    if (!time) continue;
    // A fortnight, so that each weekly slot is found at least once.
    for (let ahead = 0; ahead <= 14; ahead++) {
      const day = today + ahead * 86_400_000;
      if (DAYS[new Date(day).getUTCDay()] !== slot.day) continue;
      const wall = day + (Number(time[1]) * 60 + Number(time[2])) * 60_000;
      // Twice, so a clock change between the guess and the answer is allowed for.
      const guess = wall - offsetAt(wall, zone);
      const at = wall - offsetAt(guess, zone);
      if (at > now.getTime()) out.push({ at: new Date(at), title: slot.title });
    }
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime()).slice(0, count);
}

function when(at: Date, platform: string, timezone: string): string {
  if (platform === 'discord') {
    const unix = Math.floor(at.getTime() / 1000);
    return `<t:${unix}:F> (<t:${unix}:R>)`;
  }
  const zone = localParts(at, timezone) ? timezone : 'UTC';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(at);
}

// -------------------------------------------------------------- shoutouts

/** Where to send people for a channel name; null when the name cannot be an address. */
export function channelAddress(name: string, platform: string): string | null {
  if (platform === 'youtube')
    return /^[A-Za-z0-9_-]{3,30}$/.test(name)
      ? `https://www.youtube.com/@${name}`
      : null;
  return /^[A-Za-z0-9_]{3,25}$/.test(name)
    ? `https://twitch.tv/${name.toLowerCase()}`
    : null;
}

function shoutout(ctx: Ctx, name: string, url: string | null): string {
  const shown = safeViewerName(name, 40);
  return tidy(
    ctx.render(ctx.config.shoutoutMessage, {
      name: { display: shown, name: shown },
      url: url ?? '',
    }),
  ).slice(0, room(ctx.connection.platform));
}

async function say(ctx: Ctx, content: string, channelId?: string | null) {
  if (!content) return;
  await ctx.platform.sendMessage(channelId ? { channelId } : { server: true }, {
    content,
    allowedMentions: {},
  });
}

// ----------------------------------------------------------------- go live

async function announce(ctx: Ctx, event: EventOf<'stream.event'>) {
  const cfg = ctx.config;
  const destinations = cfg.announcements.filter((a) => a.connection);
  if (!destinations.length) return;
  // A stream that drops and comes back is announced once.
  if (
    cfg.announceCooldown > 0 &&
    !(await ctx.storage.claim(`announced:${ctx.connection.id}`, {
      ttlSeconds: cfg.announceCooldown,
    }))
  )
    return;
  const channel = safeViewerName(ctx.connection.name, 60, 'The channel');
  const url = event.url && WEB_ADDRESS.test(event.url) ? event.url : '';
  const variables = {
    channel: { display: channel, name: channel },
    heading: channel.toUpperCase(),
    title: safeViewerText(event.title, 150),
    url,
    platform: PLATFORM_NAME[ctx.connection.platform] ?? ctx.connection.platform,
  };
  const peers = await ctx.connections.list();
  for (const destination of destinations) {
    const peer = peers.find((p) => p.id === destination.connection);
    if (!peer) {
      ctx.log.warn('Go-live notice: that connection is no longer here.', {
        destination: destination.connection,
      });
      continue;
    }
    const discord = peer.platform === 'discord';
    if (discord && !destination.channelId) {
      ctx.log.warn('Go-live notice not posted: choose a Discord channel.', {
        destination: peer.id,
      });
      continue;
    }
    // Discord gets the boxed card; chats get one line.
    const template = discord ? cfg.announceCard : cfg.announceMessage;
    if (!template.trim()) continue;
    const text = tidy(ctx.render(template, variables));
    const role = discord ? destination.roleId : null;
    const content = `${role ? `<@&${role}>\n` : ''}${text}`;
    await ctx.connections
      .send(
        peer.id,
        { content: content.slice(0, room(peer.platform)) },
        {
          ...(discord ? { channelId: destination.channelId! } : {}),
          ...(role ? { pingRoleIds: [role] } : {}),
        },
      )
      .catch((error: unknown) =>
        ctx.log.warn('Go-live notice could not be posted.', {
          destination: peer.id,
          error: errorText(error),
        }),
      );
  }
}

async function onStream(ctx: Ctx, event: EventOf<'stream.event'>) {
  if (ctx.counters.hit(`event:${event.id}`, 600) > 1) return;
  if (event.kind === 'online') {
    await ctx.storage.set(
      liveKey(ctx),
      { since: ctx.now().toISOString() },
      { ttlSeconds: LIVE_TTL_SECONDS },
    );
    // The first timed message waits a full interval after the stream starts.
    const timer = await ctx.storage.get<TimerState>(timerKey(ctx));
    await ctx.storage.set(timerKey(ctx), {
      last: ctx.now().toISOString(),
      next: timer?.next ?? 0,
    });
    chatter.delete(chatterKey(ctx));
    await announce(ctx, event);
    return;
  }
  if (event.kind === 'offline') {
    await ctx.storage.delete(liveKey(ctx));
    return;
  }
  const cfg = ctx.config;
  if (
    event.kind !== 'raid' ||
    !cfg.shoutRaids ||
    !event.member?.displayName ||
    (event.amount ?? 0) < cfg.shoutRaidMinViewers
  )
    return;
  const name = event.member.displayName;
  await say(
    ctx,
    shoutout(ctx, name, channelAddress(name, ctx.connection.platform)),
  );
}

// ------------------------------------------------------------------ timers

async function onTick(ctx: Ctx) {
  const cfg = ctx.config;
  const platform = ctx.connection.platform;
  const messages = cfg.timerMessages.filter((m) => m.trim());
  if (!messages.length) return;
  if (platform === 'discord' && !cfg.timerChannelId) return;
  if (
    cfg.timerOnlyLive &&
    isLiveChat(platform) &&
    !(await ctx.storage.get(liveKey(ctx)))
  )
    return;
  const now = ctx.now();
  const state = await ctx.storage.get<TimerState>(timerKey(ctx));
  if (!state) {
    await ctx.storage.set(timerKey(ctx), { last: now.toISOString(), next: 0 });
    return;
  }
  if (now.getTime() - Date.parse(state.last) < cfg.timerMinutes * 60_000)
    return;
  // Reminders wait for company, so Yui is not left talking to itself.
  if ((chatter.get(chatterKey(ctx)) ?? 0) < cfg.timerMinChat) return;
  const template = messages[state.next % messages.length]!;
  // Recorded first: a failed post is skipped rather than retried every minute.
  await ctx.storage.set(timerKey(ctx), {
    last: now.toISOString(),
    next: (state.next + 1) % messages.length,
  });
  chatter.delete(chatterKey(ctx));
  const channel = safeViewerName(ctx.connection.name, 60, 'this channel');
  const text = tidy(
    ctx.render(template, { channel: { display: channel, name: channel } }),
  ).slice(0, room(platform));
  await say(
    ctx,
    text,
    platform === 'discord' ? cfg.timerChannelId : null,
  ).catch((error: unknown) =>
    ctx.log.warn('Timed message failed.', { error: errorText(error) }),
  );
}

// ---------------------------------------------------------------- commands

async function socials(ctx: Ctx, inv: CommandInvocation) {
  const platform = ctx.connection.platform;
  const links = ctx.config.links
    .filter((l) => WEB_ADDRESS.test(l.url.trim()))
    .map((l) =>
      l.label.trim() ? `${l.label.trim()}: ${l.url.trim()}` : l.url.trim(),
    );
  const text = fit(links, isLiveChat(platform) ? ' | ' : '\n', room(platform));
  await inv.reply({
    content: text || 'No links have been added yet.',
    allowedMentions: {},
  });
}

async function nextStream(ctx: Ctx, inv: CommandInvocation) {
  const platform = ctx.connection.platform;
  const lines = upcoming(
    ctx.config.schedule,
    ctx.config.timezone,
    ctx.now(),
  ).map(
    (s) =>
      `${when(s.at, platform, ctx.config.timezone)}${s.title.trim() ? ` · ${s.title.trim()}` : ''}`,
  );
  const text = fit(lines, isLiveChat(platform) ? ' | ' : '\n', room(platform));
  await inv.reply({
    content: text || 'No streams are on the schedule yet.',
    allowedMentions: {},
  });
}

async function shout(ctx: Ctx, inv: CommandInvocation) {
  const name = (str(inv, 'name') ?? '').trim().replace(/^@/, '');
  const url = channelAddress(name, ctx.connection.platform);
  if (!url) {
    await inv.reply({
      content: 'Give a channel name, for example: so rin_plays',
      ephemeral: true,
    });
    return;
  }
  await inv.reply({ content: shoutout(ctx, name, url), allowedMentions: {} });
}

export const promoModule: YuiModule<PromoConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.promo',
    name: 'Promotion tools',
    description:
      'Go-live notices with an optional role ping, social links, the stream schedule, shoutouts and timed reminders.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['discord', 'teamspeak', 'twitch', 'youtube'],
    permissions: [
      'platform.message.send',
      'core.connections',
      'core.connections.mention',
      'core.storage',
    ],
    events: ['stream.event', 'message.create'],
    commands: [
      {
        name: 'socials',
        description: 'Where else to find this channel or community',
        cooldownSeconds: 30,
      },
      {
        name: 'nextstream',
        description: 'When the next streams are',
        cooldownSeconds: 30,
      },
      {
        name: 'so',
        description: 'Shout out another channel',
        requires: 'moderate',
        options: [
          {
            name: 'name',
            type: 'string',
            description: 'Channel name',
            required: true,
            maxLength: 40,
          },
        ],
        cooldownSeconds: 5,
      },
    ],
    config: {
      fields: {
        links: {
          type: 'object-list',
          label: 'Links',
          default: [],
          maxItems: 20,
          fields: {
            label: {
              type: 'string',
              label: 'Name',
              default: '',
              maxLength: 30,
            },
            url: {
              type: 'string',
              label: 'Address (https://…)',
              default: '',
              maxLength: 200,
            },
          },
        },
        announcements: {
          type: 'object-list',
          label: 'Announce going live to',
          default: [],
          maxItems: 5,
          fields: {
            connection: {
              type: 'id',
              idKind: 'connection',
              label: 'Connection',
              default: null,
            },
            channelId: {
              type: 'id',
              idKind: 'channel',
              label: 'Channel (needed for Discord)',
              default: null,
            },
            roleId: {
              type: 'id',
              idKind: 'role',
              label: 'Role to ping (Discord, optional)',
              description:
                'The role must allow mentions. Everyone and here are never pinged.',
              default: null,
            },
          },
        },
        announceCard: {
          type: 'string',
          label: 'Go-live message on Discord',
          description:
            'Placeholders: {channel}, {heading}, {title}, {url}, {platform}.',
          default: card(
            '{heading} IS LIVE',
            '🔴 **{channel} is live on {platform}!**\n{title}',
            'Watch it here:',
          ),
          template: true,
          multiline: true,
          maxLength: 1000,
        },
        announceMessage: {
          type: 'string',
          label: 'Go-live message in chats',
          description: 'Placeholders: {channel}, {title}, {url}, {platform}.',
          default: '🔴 {channel} is live on {platform}! {title} {url}',
          template: true,
          multiline: true,
          maxLength: 500,
        },
        announceCooldown: {
          type: 'duration',
          label: 'Do not announce again within',
          default: 3600,
          min: 0,
          max: 86400,
        },
        schedule: {
          type: 'object-list',
          label: 'Weekly schedule',
          default: [],
          maxItems: 21,
          fields: {
            day: {
              type: 'string',
              label: 'Day',
              default: 'friday',
              enum: [...DAYS.slice(1), DAYS[0]!],
            },
            time: {
              type: 'string',
              label: 'Time (HH:MM)',
              default: '19:00',
              maxLength: 5,
            },
            title: {
              type: 'string',
              label: 'What',
              default: '',
              maxLength: 80,
            },
          },
        },
        timezone: {
          type: 'string',
          label: 'Time zone of the schedule',
          default: 'Europe/London',
          maxLength: 64,
        },
        shoutoutMessage: {
          type: 'string',
          label: 'Shoutout message',
          description: 'Placeholders: {name}, {url}.',
          default: 'Go and show {name} some love: {url}',
          template: true,
          maxLength: 200,
        },
        shoutRaids: {
          type: 'boolean',
          label: 'Shout out raiders automatically',
          default: false,
        },
        shoutRaidMinViewers: {
          type: 'integer',
          label: 'For raids of at least',
          default: 5,
          min: 1,
          max: 1_000_000,
        },
        timerMessages: {
          type: 'string-list',
          label: 'Timed messages (one per line, taken in turn)',
          default: [],
          maxItems: 20,
          maxLength: 400,
        },
        timerMinutes: {
          type: 'integer',
          label: 'Every (minutes)',
          default: 15,
          min: 5,
          max: 240,
        },
        timerMinChat: {
          type: 'integer',
          label: 'Only after this many chat messages',
          default: 5,
          min: 0,
          max: 500,
        },
        timerOnlyLive: {
          type: 'boolean',
          label: 'On Twitch and YouTube, only while live',
          default: true,
        },
        timerChannelId: {
          type: 'id',
          idKind: 'channel',
          label: 'Channel for timed messages (needed on Discord)',
          default: null,
        },
      },
      sections: [
        {
          title: 'Going live',
          description:
            'Set this on a Twitch or YouTube connection. Yui announces the stream starts it sees.',
          fields: [
            'announcements',
            'announceCard',
            'announceMessage',
            'announceCooldown',
          ],
        },
        { title: 'Links', fields: ['links'] },
        { title: 'Schedule', fields: ['schedule', 'timezone'] },
        {
          title: 'Shoutouts',
          fields: ['shoutoutMessage', 'shoutRaids', 'shoutRaidMinViewers'],
        },
        {
          title: 'Timed messages',
          fields: [
            'timerMessages',
            'timerMinutes',
            'timerMinChat',
            'timerOnlyLive',
            'timerChannelId',
          ],
        },
      ],
    },
    tickIntervalSeconds: 60,
    tier: 'free',
  },
  onTick,
  events: {
    'stream.event': onStream,
    'message.create': async (ctx, e: EventOf<'message.create'>) => {
      const { author, channel, isDirect } = e.message;
      if (author.isBot || isDirect) return;
      if (
        ctx.connection.platform === 'discord' &&
        channel.externalId !== ctx.config.timerChannelId
      )
        return;
      if (chatter.size > 5000) chatter.clear();
      const key = chatterKey(ctx);
      chatter.set(key, Math.min(500, (chatter.get(key) ?? 0) + 1));
    },
  },
  commands: { socials, nextstream: nextStream, so: shout },
};
