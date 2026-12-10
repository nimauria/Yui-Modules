import type {
  CommandActor,
  CommandInvocation,
  ModuleContext,
  OutgoingMessage,
  YuiModule,
} from '@nimauria/yui-sdk';
import { draw, inTurn, keyPart } from './keys.ts';
import {
  COLOR_ROSE,
  displayName,
  errorText,
  mention,
  num,
  OFFICIAL,
  OFFICIAL_VERSION,
  safeViewerName,
  str,
} from './shared.ts';

export interface GiveawaysConfig {
  combined: boolean;
  winners: number;
}

type Ctx = ModuleContext<GiveawaysConfig>;

interface Giveaway {
  id: string;
  prize: string;
  endsAt: string;
  winners: number;
  connectionId: string;
  channelId: string;
}

interface Entry {
  userId: string;
  name: string;
  connectionId: string;
  channelId: string;
}

interface Ended {
  giveaway: Giveaway;
  won: string[];
}

const MAX_SECONDS = 30 * 86400;
const KEEP_SECONDS = 7 * 86400;

/** `combined` chats share one giveaway; otherwise each connection runs its own. */
const scope = (ctx: Ctx) => (ctx.config.combined ? 'all' : ctx.connection.id);
const lockName = (ctx: Ctx) => `giveaway:${ctx.workspaceId}:${scope(ctx)}`;
const active = (ctx: Ctx) => ctx.storage.get<Giveaway>(`active:${scope(ctx)}`);
const entryPrefix = (id: string) => `e:${id}:`;

/** Posts to this connection or, for a combined giveaway, another one in the workspace. */
async function post(
  ctx: Ctx,
  to: { connectionId: string; channelId: string },
  message: OutgoingMessage,
) {
  try {
    if (to.connectionId === ctx.connection.id)
      await ctx.platform.sendMessage({ channelId: to.channelId }, message);
    else
      await ctx.connections.send(to.connectionId, message, {
        channelId: to.channelId,
      });
  } catch (error) {
    ctx.log.warn('Giveaway message failed.', {
      connection: to.connectionId,
      error: errorText(error),
    });
  }
}

/** Tells every chat that took part, plus the one it started in. */
async function announce(
  ctx: Ctx,
  giveaway: Giveaway,
  entries: Entry[],
  won: Entry[],
) {
  const chats = new Map([[giveaway.connectionId, giveaway.channelId]]);
  for (const e of entries)
    if (!chats.has(e.connectionId)) chats.set(e.connectionId, e.channelId);
  for (const [connectionId, channelId] of chats) {
    const local = connectionId === ctx.connection.id;
    const names = won.map((w) =>
      local && w.connectionId === connectionId
        ? mention(
            { externalId: w.userId, displayName: w.name },
            ctx.connection.platform,
          )
        : w.name,
    );
    const content = won.length
      ? `🎉 Giveaway over! ${giveaway.prize} goes to ${names.join(', ')}.`
      : `Giveaway over: nobody entered for ${giveaway.prize}.`;
    await post(
      ctx,
      { connectionId, channelId },
      {
        content,
        ...(local
          ? {
              allowedMentions: {
                users: won
                  .filter((w) => w.connectionId === connectionId)
                  .map((w) => w.userId),
              },
            }
          : {}),
      },
    );
  }
}

const entriesOf = async (ctx: Ctx, id: string) =>
  (await ctx.storage.list(entryPrefix(id), 10_000)).map((r) => ({
    key: r.key,
    ...(r.value as Entry),
  }));

/** Ends the running giveaway. Returns false when there was nothing (or someone else ended it first). */
async function finish(ctx: Ctx, expectedId?: string): Promise<boolean> {
  return inTurn(lockName(ctx), async () => {
    const giveaway = await active(ctx);
    if (!giveaway || (expectedId && giveaway.id !== expectedId)) return false;
    if (
      !(await ctx.storage.claim(`done:${giveaway.id}`, {
        ttlSeconds: KEEP_SECONDS,
      }))
    )
      return false;
    const entries = await entriesOf(ctx, giveaway.id);
    const won = draw(entries, giveaway.winners);
    await ctx.storage.delete(`active:${scope(ctx)}`);
    await ctx.storage.set(
      `last:${scope(ctx)}`,
      { giveaway, won: won.map((w) => w.key) } satisfies Ended,
      { ttlSeconds: KEEP_SECONDS },
    );
    await announce(ctx, giveaway, entries, won);
    return true;
  });
}

async function enter(
  ctx: Ctx,
  actor: CommandActor,
  channelId: string,
  expectedId?: string,
): Promise<string> {
  const giveaway = await active(ctx);
  if (
    !giveaway ||
    (expectedId && giveaway.id !== expectedId) ||
    new Date(giveaway.endsAt) <= ctx.now()
  )
    return 'There is no giveaway to enter right now.';
  const key = `${entryPrefix(giveaway.id)}${ctx.connection.id}:${keyPart(actor.externalId)}`;
  if (await ctx.storage.get(key)) return 'You are already entered. Good luck!';
  const entry: Entry = {
    userId: actor.externalId,
    name: safeViewerName(displayName(actor)),
    connectionId: ctx.connection.id,
    channelId,
  };
  await ctx.storage.set(key, entry, { ttlSeconds: MAX_SECONDS + KEEP_SECONDS });
  return `${entry.name}, you are in. Good luck!`;
}

const channelOf = (inv: CommandInvocation) => inv.channel?.externalId ?? null;

export const giveawaysModule: YuiModule<GiveawaysConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.giveaways',
    name: 'Giveaways',
    description:
      'Run a timed giveaway with a fair random draw, in one chat or combined across several.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['discord', 'teamspeak', 'twitch', 'youtube'],
    permissions: [
      'platform.message.send',
      'core.storage',
      'core.schedule',
      'core.connections',
    ],
    events: [],
    commands: [
      {
        name: 'giveaway',
        description: 'Start a giveaway',
        requires: 'moderate',
        options: [
          {
            name: 'duration',
            type: 'duration',
            description: 'How long, e.g. 10m',
            required: true,
          },
          {
            name: 'prize',
            type: 'string',
            description: 'What can be won',
            required: true,
            maxLength: 150,
            rest: true,
          },
        ],
      },
      {
        name: 'enter',
        description: 'Enter the running giveaway',
        cooldownSeconds: 5,
      },
      {
        name: 'draw',
        description: 'End the giveaway now and pick the winners',
        requires: 'moderate',
      },
      {
        name: 'reroll',
        description: 'Pick one more winner from the last giveaway',
        requires: 'moderate',
      },
      {
        name: 'cancelgiveaway',
        description: 'Cancel the giveaway without a winner',
        requires: 'moderate',
      },
    ],
    config: {
      fields: {
        combined: {
          type: 'boolean',
          label: 'Combine chats',
          description:
            'Chats with this on share one giveaway: entries from all of them count.',
          default: false,
        },
        winners: {
          type: 'integer',
          label: 'Winners per giveaway',
          default: 1,
          min: 1,
          max: 20,
        },
      },
    },
    resources: { storageKeys: 25_000, scheduledJobs: 100 },
    tier: 'free',
  },
  commands: {
    giveaway: async (ctx, inv) => {
      const channelId = channelOf(inv);
      const seconds = num(inv, 'duration') ?? 0;
      const prize = (str(inv, 'prize') ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 150);
      if (!channelId || !prize || seconds < 30 || seconds > MAX_SECONDS)
        return inv.reply({
          content: 'Give a length from 30 seconds to 30 days, then the prize.',
          ephemeral: true,
        });
      await inTurn(lockName(ctx), async () => {
        if (await active(ctx))
          return inv.reply({
            content:
              'A giveaway is already running. Use draw or cancelgiveaway first.',
            ephemeral: true,
          });
        const endsAt = new Date(ctx.now().getTime() + seconds * 1000);
        const giveaway: Giveaway = {
          id: `${ctx.now().getTime().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`,
          prize,
          endsAt: endsAt.toISOString(),
          winners: ctx.config.winners,
          connectionId: ctx.connection.id,
          channelId,
        };
        await ctx.storage.set(`active:${scope(ctx)}`, giveaway, {
          ttlSeconds: seconds + KEEP_SECONDS,
        });
        await ctx.schedule.at(
          endsAt,
          'end',
          { id: giveaway.id },
          `giveaway:${giveaway.id}`,
        );
        const how = ctx.has('interactions.components')
          ? 'Press the button to enter.'
          : `Type ${ctx.connection.commandPrefix}enter to join.`;
        const text = `🎁 Giveaway: ${prize}. ${how} It ends ${endsAt.toISOString().slice(0, 16).replace('T', ' ')} UTC.`;
        await inv.reply(
          ctx.has('interactions.components')
            ? {
                embeds: [{ description: text, color: COLOR_ROSE }],
                components: [
                  [
                    {
                      type: 'button',
                      action: 'enter',
                      payload: giveaway.id,
                      label: 'Enter',
                      style: 'success',
                    },
                  ],
                ],
              }
            : { content: text },
        );
      });
    },
    enter: async (ctx, inv) => {
      const channelId = channelOf(inv);
      if (!channelId)
        return inv.reply({ content: 'Enter from a channel.', ephemeral: true });
      await inv.reply({
        content: await enter(ctx, inv.actor, channelId),
        ephemeral: true,
      });
    },
    draw: async (ctx, inv) => {
      const done = await finish(ctx);
      await inv.reply({
        content: done
          ? 'The winners have been drawn.'
          : 'No giveaway is running.',
        ephemeral: true,
      });
    },
    reroll: async (ctx, inv) => {
      await inTurn(lockName(ctx), async () => {
        const last = await ctx.storage.get<Ended>(`last:${scope(ctx)}`);
        if (!last)
          return inv.reply({
            content: 'There is no recent giveaway to reroll.',
            ephemeral: true,
          });
        const entries = await entriesOf(ctx, last.giveaway.id);
        const [next] = draw(
          entries.filter((e) => !last.won.includes(e.key)),
          1,
        );
        if (!next)
          return inv.reply({
            content: 'Everyone who entered has already won.',
            ephemeral: true,
          });
        await ctx.storage.set(
          `last:${scope(ctx)}`,
          { ...last, won: [...last.won, next.key] },
          { ttlSeconds: KEEP_SECONDS },
        );
        await announce(ctx, last.giveaway, entries, [next]);
        await inv.reply({ content: 'Rerolled.', ephemeral: true });
      });
    },
    cancelgiveaway: async (ctx, inv) => {
      const giveaway = await active(ctx);
      if (!giveaway)
        return inv.reply({
          content: 'No giveaway is running.',
          ephemeral: true,
        });
      await ctx.storage.delete(`active:${scope(ctx)}`);
      await inv.reply({
        content: `Cancelled the giveaway for ${giveaway.prize}.`,
      });
    },
  },
  components: {
    enter: async (ctx, interaction) => {
      const channelId = interaction.channel?.externalId;
      if (!channelId) return;
      await interaction.reply({
        content: await enter(
          ctx,
          interaction.actor,
          channelId,
          interaction.payload,
        ),
        ephemeral: true,
      });
    },
  },
  jobs: {
    end: async (ctx, payload) => {
      await finish(ctx, String(payload.id ?? ''));
    },
  },
};
