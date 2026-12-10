import type {
  CommandInvocation,
  FeedItem,
  FeedKind,
  ModuleContext,
  YuiModule,
} from '@nimauria/yui-sdk';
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
 * Creator alerts: new videos, clips and posts announced automatically. Only
 * links are posted, so the video stays on YouTube, Twitch or wherever it is
 * hosted. Yui remembers which items it has seen, never the media itself.
 */
export interface CreatorAlertsConfig {
  sources: {
    kind: FeedKind;
    ref: string;
    name: string;
    connection: string | null;
    channelId: string | null;
    roleId: string | null;
  }[];
  videoCard: string;
  clipCard: string;
  postCard: string;
  chatMessage: string;
}

type Ctx = ModuleContext<CreatorAlertsConfig>;
type Source = CreatorAlertsConfig['sources'][number];

/** Never more than this from one source at once, so a burst of uploads cannot flood a channel. */
const MAX_POSTS_PER_CHECK = 3;
/** Sources read in one run; the rest are due again a minute later. */
const MAX_CHECKS_PER_TICK = 16;
/** Older items are never announced, even if a feed shows them again. */
const MAX_AGE_MS = 3 * 86_400_000;
const SEEN_KEPT = 200;
const SEEN_TTL_SECONDS = 90 * 86_400;
const WEB_ADDRESS = /^https?:\/\/[^\s<>"]+$/i;

export const card = (heading: string, line: string, call: string) =>
  [
    `╭──────────── 🌸 ${heading} 🌸 ────────────╮`,
    '',
    line,
    '',
    call,
    '{url}',
    '',
    '╰──────────────────────────────────────────────╯',
  ].join('\n');

const room = (platform: string) =>
  platform === 'youtube'
    ? 200
    : platform === 'twitch'
      ? 500
      : platform === 'teamspeak'
        ? 1000
        : 2000;

/** A short stable key (FNV-1a, twice) for storage, whatever characters the input has. */
export function keyOf(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x85ebca6b);
  }
  return `${(a >>> 0).toString(16)}${(b >>> 0).toString(16)}`;
}

function cardFor(ctx: Ctx, kind: FeedKind): string {
  if (kind === 'youtube') return ctx.config.videoCard;
  return kind === 'twitch-clips' ? ctx.config.clipCard : ctx.config.postCard;
}

async function post(ctx: Ctx, source: Source, item: FeedItem) {
  const peer = (await ctx.connections.list()).find(
    (p) => p.id === source.connection,
  );
  if (!peer) {
    ctx.log.warn('Creator alert: that connection is no longer here.', {
      destination: source.connection,
    });
    return;
  }
  const discord = peer.platform === 'discord';
  const creator = safeViewerName(
    source.name || item.author,
    60,
    'A creator you follow',
  );
  const text = ctx
    .render(discord ? cardFor(ctx, source.kind) : ctx.config.chatMessage, {
      creator: { display: creator, name: creator },
      heading: creator.toUpperCase(),
      title: safeViewerText(item.title, 150),
      url: item.url,
    })
    .replace(/[^\S\n]{2,}/g, ' ')
    .trim();
  const role = discord ? source.roleId : null;
  const content = `${role ? `<@&${role}>\n` : ''}${text}`;
  await ctx.connections.send(
    peer.id,
    { content: content.slice(0, room(peer.platform)) },
    {
      ...(source.channelId && discord ? { channelId: source.channelId } : {}),
      ...(role ? { pingRoleIds: [role] } : {}),
    },
  );
}

async function check(ctx: Ctx, source: Source, key: string) {
  const items = (
    await ctx.feeds.latest({ kind: source.kind, ref: source.ref })
  ).filter((i) => WEB_ADDRESS.test(i.url));
  const seenKey = `seen:${key}`;
  const seen = await ctx.storage.get<string[]>(seenKey);
  const ids = items.map((i) => keyOf(i.id));
  const known = new Set(seen ?? []);
  // Recorded first: a post that fails is skipped rather than repeated for ever.
  await ctx.storage.set(
    seenKey,
    [...new Set([...ids, ...known])].slice(0, SEEN_KEPT),
    { ttlSeconds: SEEN_TTL_SECONDS },
  );
  // The first look only notes what is already there.
  if (!seen) return;
  const oldest = ctx.now().getTime() - MAX_AGE_MS;
  const fresh = items.filter(
    (item, i) => !known.has(ids[i]!) && Date.parse(item.publishedAt) >= oldest,
  );
  // Newest first from the feed; post in the order they happened.
  for (const item of fresh.slice(0, MAX_POSTS_PER_CHECK).reverse())
    await post(ctx, source, item);
}

async function onTick(ctx: Ctx) {
  const perHour = Math.max(1, Math.min(ctx.limit('feeds.checks-per-hour'), 30));
  const interval = Math.floor(3600 / perHour);
  const due: { source: Source; key: string }[] = [];
  for (const source of ctx.config.sources) {
    if (due.length >= MAX_CHECKS_PER_TICK) break;
    if (!source.connection) continue;
    const key = keyOf(
      [source.kind, source.ref, source.connection, source.channelId].join('|'),
    );
    // The claim also stops a second connection checking the same source.
    if (await ctx.storage.claim(`poll:${key}`, { ttlSeconds: interval - 10 }))
      due.push({ source, key });
  }
  await Promise.all(
    due.map(({ source, key }) =>
      check(ctx, source, key).catch((error: unknown) =>
        ctx.log.warn('Creator alert could not be checked or posted.', {
          kind: source.kind,
          error: errorText(error),
        }),
      ),
    ),
  );
}

/** Staff share a link by hand: for sites Yui cannot watch. */
async function share(ctx: Ctx, inv: CommandInvocation) {
  const url = (str(inv, 'link') ?? '').trim();
  if (!WEB_ADDRESS.test(url) || url.length > 400) {
    await inv.reply({
      content: 'Give a full link that starts with https://',
      ephemeral: true,
    });
    return;
  }
  const note = safeViewerText(str(inv, 'note'), 150);
  const platform = ctx.connection.platform;
  const content = isLiveChat(platform)
    ? [note || 'New post', url].join(': ')
    : card(
        'NEW POST',
        note || '📣 **Something new to see!**',
        'Take a look:',
      ).replace('{url}', () => url);
  await inv.reply({
    content: content.slice(0, room(platform)),
    allowedMentions: {},
  });
}

export const creatorAlertsModule: YuiModule<CreatorAlertsConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.creator-alerts',
    name: 'Creator alerts',
    description:
      'Announces new YouTube videos, Twitch clips, Bluesky posts and RSS items automatically, as links.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['discord', 'teamspeak', 'twitch', 'youtube'],
    permissions: [
      'core.connections',
      'core.connections.mention',
      'core.feeds',
      'core.storage',
    ],
    events: [],
    commands: [
      {
        name: 'share',
        description: 'Post a link as an announcement',
        requires: 'moderate',
        options: [
          {
            name: 'link',
            type: 'string',
            description: 'The full link',
            required: true,
            maxLength: 400,
          },
          {
            name: 'note',
            type: 'string',
            description: 'A few words about it',
            maxLength: 150,
          },
        ],
        cooldownSeconds: 5,
      },
    ],
    config: {
      fields: {
        sources: {
          type: 'object-list',
          label: 'Watch and announce',
          description:
            'Free communities can watch 3. YouTube uses the channel id (starts with UC), Bluesky the handle, RSS the feed address. Leave it blank for your own connected YouTube channel or Twitch clips.',
          default: [],
          maxItems: 50,
          fields: {
            kind: {
              type: 'string',
              label: 'What',
              default: 'youtube',
              enum: ['youtube', 'twitch-clips', 'bluesky', 'rss'],
            },
            ref: {
              type: 'string',
              label: 'Channel id, handle or feed address',
              default: '',
              maxLength: 300,
            },
            name: {
              type: 'string',
              label: 'Creator name to show',
              default: '',
              maxLength: 60,
            },
            connection: {
              type: 'id',
              idKind: 'connection',
              label: 'Post to connection',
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
              default: null,
            },
          },
        },
        videoCard: {
          type: 'string',
          label: 'Discord message for a new video',
          description: 'Placeholders: {creator}, {heading}, {title}, {url}.',
          default: card(
            '{heading} UPDATE',
            '📺 **{creator} has uploaded a new video!**',
            'Watch it here:',
          ),
          template: true,
          multiline: true,
          maxLength: 1000,
        },
        clipCard: {
          type: 'string',
          label: 'Discord message for a new clip',
          default: card(
            '{heading} UPDATE',
            '🎬 **New clip from {creator}!**',
            'Watch it here:',
          ),
          template: true,
          multiline: true,
          maxLength: 1000,
        },
        postCard: {
          type: 'string',
          label: 'Discord message for a new post',
          default: card(
            '{heading} UPDATE',
            '📣 **{creator} has posted something new!**',
            'Read it here:',
          ),
          template: true,
          multiline: true,
          maxLength: 1000,
        },
        chatMessage: {
          type: 'string',
          label: 'Message for TeamSpeak, Twitch and YouTube chat',
          default: '📣 New from {creator}: {title} {url}',
          template: true,
          maxLength: 300,
        },
      },
      sections: [
        { title: 'What to watch', fields: ['sources'] },
        {
          title: 'Messages',
          fields: ['videoCard', 'clipCard', 'postCard', 'chatMessage'],
        },
      ],
    },
    limits: [{ field: 'sources', limit: 'feeds.sources' }],
    tickIntervalSeconds: 60,
    tier: 'free',
  },
  onTick,
  commands: { share },
};
