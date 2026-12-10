import type {
  MemberRef,
  ModuleContext,
  PlatformEvent,
  YuiModule,
} from '@nimauria/yui-sdk';
import { inTurn, keyPart } from './keys.ts';
import {
  COLOR_ROSE,
  displayName,
  errorText,
  isLiveChat,
  isMember,
  num,
  OFFICIAL,
  OFFICIAL_VERSION,
  safeViewerName,
  safeViewerText,
  str,
} from './shared.ts';

type MessageEvent = Extract<PlatformEvent, { type: 'message.create' }>;

// -------------------------------------------------------------------- away

export type AfkConfig = Record<string, never>;
type AfkCtx = ModuleContext<AfkConfig>;

interface Away {
  name: string;
  reason: string;
  since: string;
}

const awayKey = (ctx: AfkCtx, userId: string) =>
  `a:${ctx.connection.id}:${keyPart(userId)}`;
const nameKey = (ctx: AfkCtx, name: string) =>
  `n:${ctx.connection.id}:${keyPart(name.toLowerCase())}`;
const AWAY_TTL = 30 * 86400;

/** Who a message calls on: Discord mentions carry ids, live chats carry @names. */
async function calledOn(ctx: AfkCtx, content: string): Promise<string[]> {
  if (ctx.connection.platform === 'discord')
    return [...content.matchAll(/<@!?(\d{5,25})>/g)]
      .slice(0, 3)
      .map((m) => m[1]!);
  if (!isLiveChat(ctx.connection.platform)) return [];
  const ids: string[] = [];
  for (const match of [...content.matchAll(/@([\p{L}\p{N}_]{3,30})/gu)].slice(
    0,
    3,
  )) {
    const id = await ctx.storage.get<string>(nameKey(ctx, match[1]!));
    if (id) ids.push(id);
  }
  return ids;
}

export const afkModule: YuiModule<AfkConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.afk',
    name: 'Away status',
    description:
      'Members set themselves away; Yui tells whoever mentions them and welcomes them back.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['discord', 'teamspeak', 'twitch', 'youtube'],
    permissions: ['platform.message.send', 'core.storage'],
    events: ['message.create'],
    commands: [
      {
        name: 'afk',
        description: 'Say that you are away',
        cooldownSeconds: 10,
        options: [
          {
            name: 'reason',
            type: 'string',
            description: 'Why',
            maxLength: 150,
            rest: true,
          },
        ],
      },
    ],
    config: { fields: {} },
    resources: { storageKeys: 5000 },
    tier: 'free',
  },
  commands: {
    afk: async (ctx, inv) => {
      const name = safeViewerName(displayName(inv.actor));
      const away: Away = {
        name,
        reason: safeViewerText(str(inv, 'reason'), 150),
        since: ctx.now().toISOString(),
      };
      await ctx.storage.set(awayKey(ctx, inv.actor.externalId), away, {
        ttlSeconds: AWAY_TTL,
      });
      if (isLiveChat(ctx.connection.platform))
        await ctx.storage.set(
          nameKey(ctx, displayName(inv.actor)),
          inv.actor.externalId,
          { ttlSeconds: AWAY_TTL },
        );
      await inv.reply({
        content: `${name} is now away${away.reason ? `: ${away.reason}` : ''}.`,
      });
    },
  },
  events: {
    'message.create': async (ctx, e: MessageEvent) => {
      const { author, channel, content, isDirect } = e.message;
      if (author.isBot || isDirect) return;
      const say = (text: string) =>
        ctx.platform
          .sendMessage({ channelId: channel.externalId }, { content: text })
          .catch((error: unknown) =>
            ctx.log.warn('Away notice failed.', { error: errorText(error) }),
          );
      const own = await ctx.storage.get<Away>(awayKey(ctx, author.externalId));
      // A moment's grace: the command that set the status may arrive as a message too.
      if (own && ctx.now().getTime() - Date.parse(own.since) > 10_000) {
        await ctx.storage.delete(awayKey(ctx, author.externalId));
        await ctx.storage.delete(nameKey(ctx, displayName(author)));
        await say(`Welcome back, ${own.name}.`);
      }
      for (const id of await calledOn(ctx, content)) {
        if (id === author.externalId) continue;
        const away = await ctx.storage.get<Away>(awayKey(ctx, id));
        if (away && ctx.counters.hit(`away:${id}`, 60) === 1)
          await say(
            `${away.name} is away${away.reason ? `: ${away.reason}` : ''}.`,
          );
      }
    },
  },
};

// --------------------------------------------------------------- birthdays

export interface BirthdaysConfig {
  channelId: string | null;
  hourUtc: number;
  message: string;
}

type BirthdayCtx = ModuleContext<BirthdaysConfig>;

/** Day and month only: no year, so no ages are stored. */
interface Birthday {
  userId: string;
  name: string;
  day: number;
  month: number;
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const DAYS_IN = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const birthdayKey = (ctx: BirthdayCtx, userId: string) =>
  `b:${ctx.connection.id}:${keyPart(userId)}`;
const birthdays = async (ctx: BirthdayCtx) =>
  (await ctx.storage.list(`b:${ctx.connection.id}:`, 10_000)).map(
    (r) => r.value as Birthday,
  );

/** Whether a birthday is celebrated on this date; 29 February moves to the 28th outside leap years. */
export function isBirthday(
  b: { day: number; month: number },
  date: Date,
): boolean {
  const day = date.getUTCDate();
  const month = date.getUTCMonth() + 1;
  if (b.day === day && b.month === month) return true;
  const leap =
    new Date(Date.UTC(date.getUTCFullYear(), 1, 29)).getUTCMonth() === 1;
  return !leap && b.month === 2 && b.day === 29 && month === 2 && day === 28;
}

function nextOccurrence(b: Birthday, from: Date): number {
  const today = Date.UTC(
    from.getUTCFullYear(),
    from.getUTCMonth(),
    from.getUTCDate(),
  );
  const thisYear = Date.UTC(from.getUTCFullYear(), b.month - 1, b.day);
  return thisYear >= today
    ? thisYear
    : Date.UTC(from.getUTCFullYear() + 1, b.month - 1, b.day);
}

export const birthdaysModule: YuiModule<BirthdaysConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.birthdays',
    name: 'Birthdays',
    description:
      'Members add their birthday (day and month only) and Yui wishes them well on the day.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['discord', 'teamspeak'],
    permissions: ['platform.message.send', 'core.storage'],
    events: [],
    commands: [
      {
        name: 'birthday',
        description: 'Add or change your birthday',
        cooldownSeconds: 10,
        options: [
          {
            name: 'day',
            type: 'integer',
            description: 'Day',
            required: true,
            min: 1,
            max: 31,
          },
          {
            name: 'month',
            type: 'integer',
            description: 'Month (1-12)',
            required: true,
            min: 1,
            max: 12,
          },
        ],
      },
      {
        name: 'forgetbirthday',
        description: 'Remove your birthday',
        cooldownSeconds: 10,
      },
      {
        name: 'birthdays',
        description: 'Show upcoming birthdays',
        cooldownSeconds: 30,
      },
    ],
    config: {
      fields: {
        channelId: {
          type: 'id',
          idKind: 'channel',
          label: 'Birthday channel',
          description:
            'Discord needs one. TeamSpeak posts to the server chat when empty.',
          default: null,
        },
        hourUtc: {
          type: 'integer',
          label: 'Hour to post (UTC)',
          default: 9,
          min: 0,
          max: 23,
        },
        message: {
          type: 'string',
          label: 'Message',
          default: '🎂 Happy birthday, {user}!',
          template: true,
          maxLength: 300,
        },
      },
    },
    resources: { storageKeys: 10_000 },
    tickIntervalSeconds: 300,
    tier: 'free',
  },
  commands: {
    birthday: async (ctx, inv) => {
      const day = num(inv, 'day') ?? 0;
      const month = num(inv, 'month') ?? 0;
      if (month < 1 || month > 12 || day < 1 || day > DAYS_IN[month - 1]!)
        return inv.reply({ content: 'That is not a date.', ephemeral: true });
      const record: Birthday = {
        userId: inv.actor.externalId,
        name: safeViewerName(displayName(inv.actor)),
        day,
        month,
      };
      await ctx.storage.set(birthdayKey(ctx, inv.actor.externalId), record);
      await inv.reply({
        content: `Saved: ${day} ${MONTHS[month - 1]}. Use forgetbirthday to remove it.`,
        ephemeral: true,
      });
    },
    forgetbirthday: async (ctx, inv) => {
      await ctx.storage.delete(birthdayKey(ctx, inv.actor.externalId));
      await inv.reply({
        content: 'Your birthday has been removed.',
        ephemeral: true,
      });
    },
    birthdays: async (ctx, inv) => {
      const now = ctx.now();
      const next = (await birthdays(ctx))
        .sort((a, b) => nextOccurrence(a, now) - nextOccurrence(b, now))
        .slice(0, 5);
      await inv.reply({
        content: next.length
          ? `Coming up: ${next.map((b) => `${b.name} (${b.day} ${MONTHS[b.month - 1]})`).join(', ')}`
          : 'No birthdays saved yet.',
      });
    },
  },
  onTick: async (ctx) => {
    const now = ctx.now();
    if (now.getUTCHours() < ctx.config.hourUtc) return;
    if (ctx.connection.platform === 'discord' && !ctx.config.channelId) return;
    const today = (await birthdays(ctx))
      .filter((b) => isBirthday(b, now))
      .slice(0, 20);
    for (const b of today) {
      if (
        !(await ctx.storage.claim(
          `w:${ctx.connection.id}:${now.toISOString().slice(0, 10)}:${keyPart(b.userId)}`,
          { ttlSeconds: 3 * 86400 },
        ))
      )
        continue;
      const member: MemberRef = { externalId: b.userId, displayName: b.name };
      const discord = ctx.connection.platform === 'discord';
      const content = ctx.render(ctx.config.message, {
        user: {
          display: discord ? `<@${b.userId}>` : b.name,
          name: displayName(member),
          id: b.userId,
        },
      });
      await ctx.platform
        .sendMessage(
          ctx.config.channelId
            ? { channelId: ctx.config.channelId }
            : { server: true },
          {
            content,
            allowedMentions: { users: [b.userId] },
          },
        )
        .catch((error: unknown) =>
          ctx.log.warn('Birthday message failed.', { error: errorText(error) }),
        );
    }
  },
};

// ----------------------------------------------------------------- points

export interface EconomyConfig {
  currency: string;
  dailyAmount: number;
  allowGifts: boolean;
}

type EconomyCtx = ModuleContext<EconomyConfig>;

interface Wallet {
  name: string;
  points: number;
}

const MAX_POINTS = 1_000_000_000;
const walletKey = (ctx: EconomyCtx, userId: string) =>
  `w:${ctx.connection.id}:${keyPart(userId)}`;
const walletLock = (ctx: EconomyCtx) =>
  `wallet:${ctx.workspaceId}:${ctx.connection.id}`;

async function credit(
  ctx: EconomyCtx,
  member: MemberRef,
  amount: number,
): Promise<number> {
  const current = await ctx.storage.get<Wallet>(
    walletKey(ctx, member.externalId),
  );
  const points = Math.min(MAX_POINTS, (current?.points ?? 0) + amount);
  await ctx.storage.set(walletKey(ctx, member.externalId), {
    name: safeViewerName(displayName(member)),
    points,
  });
  return points;
}

export const economyModule: YuiModule<EconomyConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.economy',
    name: 'Community points',
    description:
      'A daily reward, balances, gifts and a rich list. Points have no money value and cannot be bought.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['discord', 'teamspeak', 'twitch', 'youtube'],
    permissions: ['platform.message.send', 'core.storage'],
    events: [],
    commands: [
      {
        name: 'daily',
        description: 'Collect your daily points',
        cooldownSeconds: 10,
      },
      {
        name: 'balance',
        description: 'Show a balance',
        cooldownSeconds: 5,
        options: [{ name: 'member', type: 'user', description: 'Member' }],
      },
      {
        name: 'pay',
        description: 'Give some of your points to someone',
        cooldownSeconds: 10,
        options: [
          { name: 'member', type: 'user', description: 'Who', required: true },
          {
            name: 'amount',
            type: 'integer',
            description: 'How many',
            required: true,
            min: 1,
            max: 1_000_000,
          },
        ],
      },
      {
        name: 'rich',
        description: 'Show who has the most points',
        cooldownSeconds: 30,
      },
    ],
    config: {
      fields: {
        currency: {
          type: 'string',
          label: 'What points are called',
          default: 'petals',
          maxLength: 20,
        },
        dailyAmount: {
          type: 'integer',
          label: 'Daily reward',
          default: 100,
          min: 1,
          max: 10_000,
        },
        allowGifts: {
          type: 'boolean',
          label: 'Members can give points',
          default: true,
        },
      },
    },
    resources: { storageKeys: 20_000 },
    tier: 'free',
  },
  commands: {
    daily: async (ctx, inv) => {
      const day = ctx.now().toISOString().slice(0, 10);
      const total = await inTurn(walletLock(ctx), async () =>
        (await ctx.storage.claim(
          `d:${ctx.connection.id}:${keyPart(inv.actor.externalId)}:${day}`,
          { ttlSeconds: 2 * 86400 },
        ))
          ? credit(ctx, inv.actor, ctx.config.dailyAmount)
          : null,
      );
      await inv.reply({
        content:
          total === null
            ? 'You have already collected today. Come back after midnight UTC.'
            : `${safeViewerName(displayName(inv.actor))} collected ${ctx.config.dailyAmount} ${ctx.config.currency} and now has ${total}.`,
      });
    },
    balance: async (ctx, inv) => {
      const member = isMember(inv.options.member)
        ? inv.options.member
        : inv.actor;
      const wallet = await ctx.storage.get<Wallet>(
        walletKey(ctx, member.externalId),
      );
      await inv.reply({
        content: `${safeViewerName(displayName(member))} has ${wallet?.points ?? 0} ${ctx.config.currency}.`,
      });
    },
    pay: async (ctx, inv) => {
      const target = inv.options.member;
      const amount = num(inv, 'amount') ?? 0;
      if (!ctx.config.allowGifts)
        return inv.reply({
          content: 'Giving points is switched off here.',
          ephemeral: true,
        });
      if (
        !isMember(target) ||
        target.externalId === inv.actor.externalId ||
        target.isBot ||
        !Number.isInteger(amount) ||
        amount < 1
      )
        return inv.reply({
          content: 'Choose another member and a whole number of points.',
          ephemeral: true,
        });
      const paid = await inTurn(walletLock(ctx), async () => {
        const mine = await ctx.storage.get<Wallet>(
          walletKey(ctx, inv.actor.externalId),
        );
        if (!mine || mine.points < amount) return false;
        await ctx.storage.set(walletKey(ctx, inv.actor.externalId), {
          ...mine,
          points: mine.points - amount,
        });
        await credit(ctx, target, amount);
        return true;
      });
      await inv.reply({
        content: paid
          ? `${safeViewerName(displayName(inv.actor))} gave ${amount} ${ctx.config.currency} to ${safeViewerName(displayName(target))}.`
          : `You do not have ${amount} ${ctx.config.currency}.`,
      });
    },
    rich: async (ctx, inv) => {
      const top = (await ctx.storage.list(`w:${ctx.connection.id}:`, 10_000))
        .map((r) => r.value as Wallet)
        .sort((a, b) => b.points - a.points)
        .slice(0, 5);
      if (!top.length)
        return inv.reply({ content: 'Nobody has any points yet. Try daily.' });
      const lines = top.map((w, i) => `${i + 1}. ${w.name} (${w.points})`);
      await inv.reply(
        ctx.has('actions.message.embed')
          ? {
              embeds: [
                {
                  title: `Most ${ctx.config.currency}`,
                  description: lines.join('\n'),
                  color: COLOR_ROSE,
                },
              ],
            }
          : { content: lines.join(' · ') },
      );
    },
  },
};
