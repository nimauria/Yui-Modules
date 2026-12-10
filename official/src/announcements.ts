import type { ModuleContext, YuiModule } from '@nimauria/yui-sdk';
import { COLOR_ROSE, errorText, OFFICIAL, OFFICIAL_VERSION } from './shared.ts';

interface Announcement {
  id: string;
  enabled: boolean;
  channelId: string | null;
  message: string;
  embed: boolean;
  mode: string;
  intervalMinutes: number;
  time: string;
  weekday: string;
  timezone: string;
}

export interface AnnouncementsConfig {
  announcements: Announcement[];
  maxLatenessMinutes: number;
}

type Ctx = ModuleContext<AnnouncementsConfig>;

const WEEKDAYS = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
];

/** Local wall-clock parts in an IANA timezone; null for an unknown zone. */
export function localParts(
  date: Date,
  timeZone: string,
): { date: string; minutes: number; weekday: string } | null {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'long',
      hourCycle: 'h23',
    }).formatToParts(date);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
    return {
      date: `${get('year')}-${get('month')}-${get('day')}`,
      minutes: Number(get('hour')) * 60 + Number(get('minute')),
      weekday: get('weekday').toLowerCase(),
    };
  } catch {
    return null;
  }
}

/**
 * The slot an announcement is due for at `now`, or null when not due.
 * Each slot is claimed atomically, so it is sent at most once even with
 * several gateway instances or overlapping ticks.
 */
export function dueSlot(
  a: Announcement,
  now: Date,
  maxLatenessMinutes: number,
): string | null {
  if (!a.enabled) return null;
  if (a.mode === 'interval') {
    const minutes = Math.max(5, a.intervalMinutes);
    return `i${minutes}:${Math.floor(now.getTime() / 60_000 / minutes)}`;
  }
  const local = localParts(now, a.timezone);
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(a.time);
  if (!local || !m) return null;
  const target = Number(m[1]) * 60 + Number(m[2]);
  if (local.minutes < target || local.minutes - target > maxLatenessMinutes)
    return null;
  if (a.mode === 'weekly' && local.weekday !== a.weekday) return null;
  return `${a.mode}:${local.date}:${a.time}`;
}

export const announcementsModule: YuiModule<AnnouncementsConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.announcements',
    name: 'Scheduled announcements',
    description:
      'Recurring and timezone-aware scheduled messages. Each run is claimed once across all Yui instances.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['discord', 'teamspeak', 'twitch', 'youtube'],
    permissions: ['platform.message.send', 'core.storage'],
    events: [],
    commands: [],
    config: {
      fields: {
        announcements: {
          type: 'object-list',
          label: 'Announcements',
          default: [],
          maxItems: 50,
          fields: {
            id: {
              type: 'string',
              label: 'Name',
              default: 'announcement',
              maxLength: 40,
            },
            enabled: { type: 'boolean', label: 'Enabled', default: true },
            channelId: {
              type: 'id',
              idKind: 'channel',
              label: 'Channel',
              description:
                'TeamSpeak: leave empty for a server-wide message. Twitch and YouTube: leave empty to post in the live chat.',
              default: null,
            },
            message: {
              type: 'string',
              label: 'Message',
              default: '',
              multiline: true,
              maxLength: 2000,
              template: true,
            },
            embed: { type: 'boolean', label: 'As embed', default: false },
            mode: {
              type: 'string',
              label: 'Repeat',
              default: 'daily',
              enum: ['interval', 'daily', 'weekly'],
            },
            intervalMinutes: {
              type: 'integer',
              label: 'Every (minutes, interval mode)',
              default: 60,
              min: 5,
              max: 10080,
            },
            time: {
              type: 'string',
              label: 'Time (HH:MM)',
              default: '18:00',
              maxLength: 5,
            },
            weekday: {
              type: 'string',
              label: 'Weekday (weekly mode)',
              default: 'monday',
              enum: WEEKDAYS,
            },
            timezone: {
              type: 'string',
              label: 'Timezone',
              default: 'Europe/London',
              maxLength: 64,
            },
          },
        },
        maxLatenessMinutes: {
          type: 'integer',
          label: 'Skip if more than this late (minutes)',
          default: 30,
          min: 1,
          max: 720,
        },
      },
    },
    limits: [{ field: 'announcements', limit: 'automation.announcements' }],
    tickIntervalSeconds: 60,
    tier: 'mixed',
  },
  async onTick(ctx: Ctx) {
    const now = ctx.now();
    for (const a of ctx.config.announcements) {
      const slot = dueSlot(a, now, ctx.config.maxLatenessMinutes);
      if (!slot || !a.message.trim()) continue;
      if (
        !(await ctx.storage.claim(`run:${a.id}:${slot}`, {
          ttlSeconds: 8 * 86400,
        }))
      )
        continue;
      const text = ctx.render(a.message, {
        server: { display: ctx.connection.name, name: ctx.connection.name },
      });
      const target = a.channelId
        ? { channelId: a.channelId }
        : { server: true as const };
      await ctx.platform
        .sendMessage(
          target,
          a.embed && ctx.has('actions.message.embed')
            ? { embeds: [{ description: text, color: COLOR_ROSE }] }
            : { content: text },
        )
        .then(() =>
          ctx.log.info('Announcement sent.', { announcement: a.id, slot }),
        )
        .catch((e: unknown) =>
          ctx.log.warn('Announcement failed.', {
            announcement: a.id,
            error: errorText(e),
          }),
        );
    }
  },
};
