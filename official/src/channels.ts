import type {
  ModuleContext,
  PlatformEvent,
  YuiModule,
} from '@nimauria/yui-sdk';
import { inTurn, keyPart } from './keys.ts';
import {
  displayName,
  errorText,
  OFFICIAL,
  OFFICIAL_VERSION,
  safeViewerName,
} from './shared.ts';

type MessageEvent = Extract<PlatformEvent, { type: 'message.create' }>;

// ---------------------------------------------------------------- counting

export interface CountingConfig {
  channelId: string | null;
  sameMemberTwice: boolean;
}

type CountingCtx = ModuleContext<CountingConfig>;

interface Count {
  value: number;
  lastBy: string | null;
  record: number;
}

const countKey = (ctx: CountingCtx) => `c:${ctx.connection.id}`;
const EMPTY: Count = { value: 0, lastBy: null, record: 0 };

export const countingModule: YuiModule<CountingConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.counting',
    name: 'Counting channel',
    description:
      'Members count upwards together, one number each; a mistake starts the count again.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['discord', 'teamspeak', 'twitch', 'youtube'],
    permissions: ['platform.message.send', 'core.storage'],
    events: ['message.create'],
    commands: [
      {
        name: 'counting',
        description: 'Show the current count and the record',
        cooldownSeconds: 10,
      },
    ],
    config: {
      fields: {
        channelId: {
          type: 'id',
          idKind: 'channel',
          label: 'Counting channel',
          description:
            'Required on Discord. Live chats use the chat itself when empty.',
          default: null,
        },
        sameMemberTwice: {
          type: 'boolean',
          label: 'Allow the same member twice in a row',
          default: false,
        },
      },
    },
    tier: 'free',
  },
  commands: {
    counting: async (ctx, inv) => {
      const state = (await ctx.storage.get<Count>(countKey(ctx))) ?? EMPTY;
      await inv.reply({
        content: `The count is ${state.value}. Record: ${state.record}.`,
      });
    },
  },
  events: {
    'message.create': async (ctx, e: MessageEvent) => {
      const { author, channel, content, isDirect } = e.message;
      if (author.isBot || isDirect || !/^\d{1,9}$/.test(content.trim())) return;
      const wanted = ctx.config.channelId;
      if (
        wanted
          ? channel.externalId !== wanted
          : ctx.connection.platform === 'discord'
      )
        return;
      const said = Number(content.trim());
      const broken = await inTurn(
        `counting:${ctx.workspaceId}:${ctx.connection.id}`,
        async () => {
          const state = (await ctx.storage.get<Count>(countKey(ctx))) ?? EMPTY;
          const twice =
            !ctx.config.sameMemberTwice && state.lastBy === author.externalId;
          if (said === state.value + 1 && !twice) {
            await ctx.storage.set(countKey(ctx), {
              value: said,
              lastBy: author.externalId,
              record: Math.max(state.record, said),
            });
            return null;
          }
          // Nothing to break yet: ignore stray numbers.
          if (!state.value) return null;
          await ctx.storage.set(countKey(ctx), {
            ...state,
            value: 0,
            lastBy: null,
          });
          return state;
        },
      );
      if (broken)
        await ctx.platform
          .sendMessage(
            { channelId: channel.externalId },
            {
              content: `${safeViewerName(displayName(author))} broke the count at ${broken.value}. Record: ${broken.record}. Start again at 1.`,
            },
          )
          .catch((error: unknown) =>
            ctx.log.warn('Counting notice failed.', {
              error: errorText(error),
            }),
          );
    },
  },
};

// ------------------------------------------------------------------ sticky

export interface StickyConfig {
  messages: { channelId: string; text: string; every: number }[];
}

type StickyCtx = ModuleContext<StickyConfig>;

export const stickyModule: YuiModule<StickyConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.sticky',
    name: 'Sticky messages',
    description:
      'Keeps a notice near the bottom of a busy channel by reposting it after new messages.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['discord'],
    permissions: [
      'platform.message.send',
      'platform.message.delete',
      'core.storage',
    ],
    events: ['message.create'],
    commands: [],
    config: {
      fields: {
        messages: {
          type: 'object-list',
          label: 'Sticky messages',
          default: [],
          maxItems: 25,
          fields: {
            channelId: {
              type: 'string',
              label: 'Channel ID',
              default: '',
              maxLength: 32,
            },
            text: {
              type: 'string',
              label: 'Message',
              default: 'Please read the pinned rules.',
              multiline: true,
              maxLength: 1500,
            },
            every: {
              type: 'integer',
              label: 'Repost after this many messages',
              default: 10,
              min: 3,
              max: 200,
            },
          },
        },
      },
    },
    tier: 'free',
  },
  events: {
    'message.create': async (ctx: StickyCtx, e: MessageEvent) => {
      const { author, channel, isDirect } = e.message;
      if (author.isBot || isDirect) return;
      const sticky = ctx.config.messages.find(
        (m) => m.channelId.trim() === channel.externalId && m.text.trim(),
      );
      if (!sticky) return;
      const key = `s:${ctx.connection.id}:${keyPart(channel.externalId)}`;
      await inTurn(`sticky:${ctx.workspaceId}:${key}`, async () => {
        const state = (await ctx.storage.get<{
          seen: number;
          messageId: string | null;
        }>(key)) ?? { seen: sticky.every, messageId: null };
        const seen = state.seen + 1;
        // At most one repost every half minute, however fast the channel moves.
        if (
          seen < sticky.every ||
          ctx.counters.hit(`sticky:${channel.externalId}`, 30) > 1
        )
          return ctx.storage.set(key, { ...state, seen });
        try {
          const posted = await ctx.platform.sendMessage(
            { channelId: channel.externalId },
            { content: sticky.text },
          );
          if (state.messageId)
            await ctx.platform
              .deleteMessage(
                channel.externalId,
                state.messageId,
                'Sticky message moved',
              )
              .catch(() => undefined);
          await ctx.storage.set(key, { seen: 0, messageId: posted.messageId });
        } catch (error) {
          ctx.log.warn('Sticky message failed.', { error: errorText(error) });
        }
      });
    },
  },
};

// ------------------------------------------------------------ auto replies

export interface AutoReplyConfig {
  replies: { phrase: string; reply: string; wholeMessage: boolean }[];
  cooldown: number;
}

export const autoRepliesModule: YuiModule<AutoReplyConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.auto-replies',
    name: 'Auto replies',
    description:
      'Answers common questions when a message contains a phrase you choose.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['discord', 'teamspeak', 'twitch', 'youtube'],
    permissions: ['platform.message.send'],
    events: ['message.create'],
    commands: [],
    config: {
      fields: {
        replies: {
          type: 'object-list',
          label: 'Replies',
          default: [],
          maxItems: 100,
          fields: {
            phrase: {
              type: 'string',
              label: 'When a message contains',
              default: '',
              maxLength: 100,
            },
            reply: {
              type: 'string',
              label: 'Yui answers',
              default: '',
              multiline: true,
              maxLength: 1000,
            },
            wholeMessage: {
              type: 'boolean',
              label: 'Only when it is the whole message',
              default: false,
            },
          },
        },
        cooldown: {
          type: 'integer',
          label: 'Seconds before the same answer repeats in a channel',
          default: 60,
          min: 10,
          max: 3600,
        },
      },
    },
    tier: 'free',
  },
  events: {
    'message.create': async (ctx, e: MessageEvent) => {
      const { author, channel, content, isDirect } = e.message;
      if (author.isBot || isDirect) return;
      // Spaces around both sides make a phrase match whole words only.
      const words = (text: string) =>
        ` ${text
          .toLowerCase()
          .replace(/[^\p{L}\p{N}]+/gu, ' ')
          .trim()} `;
      const message = words(content);
      const index = ctx.config.replies.findIndex((r) => {
        const phrase = words(r.phrase);
        if (!phrase.trim() || !r.reply.trim()) return false;
        return r.wholeMessage ? message === phrase : message.includes(phrase);
      });
      if (
        index < 0 ||
        ctx.counters.hit(
          `reply:${channel.externalId}:${index}`,
          ctx.config.cooldown,
        ) > 1
      )
        return;
      await ctx.platform
        .sendMessage(
          { channelId: channel.externalId },
          { content: ctx.config.replies[index]!.reply },
        )
        .catch((error: unknown) =>
          ctx.log.warn('Auto reply failed.', { error: errorText(error) }),
        );
    },
  },
};
