import type {
  CommandActor,
  ModuleContext,
  OutgoingMessage,
  YuiModule,
} from '@nimauria/yui-sdk';
import { inTurn, keyPart } from './keys.ts';
import {
  COLOR_OK,
  COLOR_RASPBERRY,
  COLOR_ROSE,
  displayName,
  errorText,
  isMember,
  num,
  OFFICIAL,
  OFFICIAL_VERSION,
  safeViewerName,
  safeViewerText,
  str,
} from './shared.ts';

// ---------------------------------------------------------------- reports

export interface ReportsConfig {
  channelId: string | null;
  forwardTo: string | null;
  forwardChannelId: string;
  notifyUserIds: string[];
}

type ReportCtx = ModuleContext<ReportsConfig>;

/** Sends one report everywhere staff asked for it. Returns how many deliveries worked. */
async function deliver(
  ctx: ReportCtx,
  message: OutgoingMessage,
  plain: string,
): Promise<number> {
  const cfg = ctx.config;
  const attempts: (() => Promise<unknown>)[] = [];
  if (cfg.channelId)
    attempts.push(() =>
      ctx.platform.sendMessage({ channelId: cfg.channelId! }, message),
    );
  if (cfg.forwardTo && cfg.forwardTo !== ctx.connection.id)
    attempts.push(() =>
      ctx.connections.send(
        cfg.forwardTo!,
        { content: plain },
        cfg.forwardChannelId.trim()
          ? { channelId: cfg.forwardChannelId.trim() }
          : {},
      ),
    );
  if (ctx.has('actions.message.direct'))
    for (const userId of cfg.notifyUserIds)
      attempts.push(() =>
        ctx.platform.sendMessage({ userId }, { content: plain }),
      );
  let sent = 0;
  for (const attempt of attempts)
    try {
      await attempt();
      sent++;
    } catch (error) {
      // Offline staff are normal; the other routes still count.
      ctx.log.info('Report not delivered by one route.', {
        error: errorText(error),
      });
    }
  return sent;
}

export const reportsModule: YuiModule<ReportsConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.reports',
    name: 'Member reports',
    description:
      'Lets members report someone to staff: a staff channel, direct messages to staff, or another connection.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['discord', 'teamspeak', 'twitch', 'youtube'],
    permissions: ['platform.message.send', 'core.connections'],
    events: [],
    commands: [
      {
        name: 'report',
        description: 'Report a member to staff',
        cooldownSeconds: 60,
        options: [
          { name: 'member', type: 'user', description: 'Who', required: true },
          {
            name: 'reason',
            type: 'string',
            description: 'What happened',
            required: true,
            maxLength: 300,
            rest: true,
          },
        ],
      },
    ],
    config: {
      fields: {
        channelId: {
          type: 'id',
          idKind: 'channel',
          label: 'Staff channel here',
          default: null,
        },
        forwardTo: {
          type: 'id',
          idKind: 'connection',
          label: 'Also send to another connection',
          description: 'For example, live-chat reports into your Discord.',
          default: null,
        },
        forwardChannelId: {
          type: 'string',
          label: 'Channel ID there',
          description: 'Required for Discord.',
          default: '',
          maxLength: 64,
        },
        notifyUserIds: {
          type: 'id-list',
          idKind: 'user',
          label: 'Staff to message directly',
          description:
            'Useful on TeamSpeak: they get a private message if online.',
          default: [],
          maxItems: 10,
        },
      },
    },
    tier: 'free',
  },
  commands: {
    report: async (ctx, inv) => {
      const target = inv.options.member;
      const reason = safeViewerText(str(inv, 'reason'), 300);
      if (!isMember(target) || !reason)
        return inv.reply({
          content: 'Say who and what happened.',
          ephemeral: true,
        });
      if (target.externalId === inv.actor.externalId)
        return inv.reply({
          content: 'You cannot report yourself.',
          ephemeral: true,
        });
      const reporter = safeViewerName(displayName(inv.actor));
      const reported = safeViewerName(displayName(target));
      const plain = `Report from ${reporter} on ${ctx.connection.name}: ${reported} (${target.externalId}). ${reason}`;
      const message: OutgoingMessage = ctx.has('actions.message.embed')
        ? {
            embeds: [
              {
                title: 'Member report',
                color: COLOR_RASPBERRY,
                description: reason,
                fields: [
                  {
                    name: 'Reported',
                    value: `${reported} (${target.externalId})`,
                    inline: true,
                  },
                  {
                    name: 'By',
                    value: `${reporter} (${inv.actor.externalId})`,
                    inline: true,
                  },
                ],
                timestamp: ctx.now().toISOString(),
              },
            ],
          }
        : { content: plain };
      const sent = await deliver(ctx, message, plain);
      await inv.reply({
        content: sent
          ? 'Thank you. Staff have been told.'
          : 'Reports could not reach staff. Please contact them directly.',
        ephemeral: true,
      });
    },
  },
};

// ---------------------------------------------------------------- suggestions

export interface SuggestionsConfig {
  channelId: string | null;
}

type SuggestCtx = ModuleContext<SuggestionsConfig>;

interface Suggestion {
  n: number;
  text: string;
  by: string;
  status: 'open' | 'approved' | 'denied';
}

const suggestionKey = (ctx: SuggestCtx, n: number) =>
  `s:${ctx.connection.id}:${String(n).padStart(6, '0')}`;
const votePrefix = (ctx: SuggestCtx, n: number) =>
  `v:${ctx.connection.id}:${n}:`;

async function tally(ctx: SuggestCtx, n: number) {
  const votes = await ctx.storage.list(votePrefix(ctx, n), 10_000);
  const up = votes.filter((v) => v.value === 'up').length;
  return { up, down: votes.length - up };
}

async function vote(
  ctx: SuggestCtx,
  actor: CommandActor,
  n: number,
  choice: 'up' | 'down',
): Promise<string> {
  const suggestion = await ctx.storage.get<Suggestion>(suggestionKey(ctx, n));
  if (!suggestion || suggestion.status !== 'open')
    return 'That suggestion is not open for voting.';
  // One vote per person; voting again changes it.
  await ctx.storage.set(
    `${votePrefix(ctx, n)}${keyPart(actor.externalId)}`,
    choice,
    { ttlSeconds: 366 * 86400 },
  );
  const { up, down } = await tally(ctx, n);
  return `Vote recorded on #${n}: ${up} for, ${down} against.`;
}

const numberOption = {
  name: 'number',
  type: 'integer' as const,
  description: 'Suggestion number',
  required: true,
  min: 1,
};

export const suggestionsModule: YuiModule<SuggestionsConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.suggestions',
    name: 'Suggestions',
    description: 'A numbered suggestion box with voting and staff decisions.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['discord', 'teamspeak'],
    permissions: ['platform.message.send', 'core.storage'],
    events: [],
    commands: [
      {
        name: 'suggest',
        description: 'Make a suggestion',
        cooldownSeconds: 60,
        options: [
          {
            name: 'text',
            type: 'string',
            description: 'Your idea',
            required: true,
            maxLength: 500,
            rest: true,
          },
        ],
      },
      {
        name: 'vote',
        description: 'Vote on a suggestion',
        cooldownSeconds: 3,
        options: [
          numberOption,
          {
            name: 'choice',
            type: 'string',
            description: 'up or down',
            required: true,
            maxLength: 4,
          },
        ],
      },
      {
        name: 'suggestions',
        description: 'List open suggestions',
        cooldownSeconds: 10,
      },
      {
        name: 'decide',
        description: 'Approve or deny a suggestion',
        requires: 'manage_server',
        options: [
          numberOption,
          {
            name: 'decision',
            type: 'string',
            description: 'approve or deny',
            required: true,
            maxLength: 7,
          },
          {
            name: 'note',
            type: 'string',
            description: 'Why',
            maxLength: 300,
            rest: true,
          },
        ],
      },
    ],
    config: {
      fields: {
        channelId: {
          type: 'id',
          idKind: 'channel',
          label: 'Suggestions channel',
          default: null,
        },
      },
    },
    resources: { storageKeys: 20_000 },
    tier: 'free',
  },
  commands: {
    suggest: async (ctx, inv) => {
      const text = safeViewerText(str(inv, 'text'), 500);
      if (!text)
        return inv.reply({
          content: 'Write your suggestion after the command.',
          ephemeral: true,
        });
      const where = ctx.connection.id;
      const suggestion = await inTurn(
        `suggest:${ctx.workspaceId}:${where}`,
        async () => {
          let n = ((await ctx.storage.get<number>(`seq:${where}`)) ?? 0) + 1;
          while (!(await ctx.storage.claim(`n:${where}:${n}`))) n++;
          const made: Suggestion = {
            n,
            text,
            by: safeViewerName(displayName(inv.actor)),
            status: 'open',
          };
          await ctx.storage.set(suggestionKey(ctx, n), made);
          await ctx.storage.set(`seq:${where}`, n);
          return made;
        },
      );
      const title = `Suggestion #${suggestion.n} from ${suggestion.by}`;
      if (ctx.config.channelId)
        await ctx.platform
          .sendMessage(
            { channelId: ctx.config.channelId },
            ctx.has('interactions.components')
              ? {
                  embeds: [{ title, description: text, color: COLOR_ROSE }],
                  components: [
                    [
                      {
                        type: 'button',
                        action: 'up',
                        payload: String(suggestion.n),
                        label: '👍 For',
                        style: 'success',
                      },
                      {
                        type: 'button',
                        action: 'down',
                        payload: String(suggestion.n),
                        label: '👎 Against',
                        style: 'secondary',
                      },
                    ],
                  ],
                }
              : {
                  content: `${title}: ${text} — vote with ${ctx.connection.commandPrefix}vote ${suggestion.n} up (or down)`,
                },
          )
          .catch((e: unknown) =>
            ctx.log.warn('Suggestion post failed.', { error: errorText(e) }),
          );
      await inv.reply({
        content: `Saved as suggestion #${suggestion.n}.`,
        ephemeral: true,
      });
    },
    vote: async (ctx, inv) => {
      const choice = (str(inv, 'choice') ?? '').toLowerCase();
      if (choice !== 'up' && choice !== 'down')
        return inv.reply({ content: 'Vote up or down.', ephemeral: true });
      await inv.reply({
        content: await vote(ctx, inv.actor, num(inv, 'number') ?? 0, choice),
        ephemeral: true,
      });
    },
    suggestions: async (ctx, inv) => {
      const rows = await ctx.storage.list(`s:${ctx.connection.id}:`, 10_000);
      const open = rows
        .map((r) => r.value as Suggestion)
        .filter((s) => s.status === 'open')
        .slice(-5)
        .reverse();
      if (!open.length)
        return inv.reply({ content: 'No open suggestions.', ephemeral: true });
      const lines = await Promise.all(
        open.map(async (s) => {
          const { up, down } = await tally(ctx, s.n);
          return `#${s.n} (${up} for, ${down} against): ${s.text.slice(0, 100)}`;
        }),
      );
      await inv.reply({ content: lines.join('\n'), ephemeral: true });
    },
    decide: async (ctx, inv) => {
      const n = num(inv, 'number') ?? 0;
      const decision = (str(inv, 'decision') ?? '').toLowerCase();
      const status =
        decision === 'approve'
          ? 'approved'
          : decision === 'deny'
            ? 'denied'
            : null;
      const suggestion = await ctx.storage.get<Suggestion>(
        suggestionKey(ctx, n),
      );
      if (!status || !suggestion)
        return inv.reply({
          content: 'Give an existing suggestion number, then approve or deny.',
          ephemeral: true,
        });
      await ctx.storage.set(suggestionKey(ctx, n), { ...suggestion, status });
      const { up, down } = await tally(ctx, n);
      const note = str(inv, 'note')?.slice(0, 300);
      const text = `Suggestion #${n} was ${status} (${up} for, ${down} against): ${suggestion.text}${note ? ` — ${note}` : ''}`;
      if (ctx.config.channelId)
        await ctx.platform
          .sendMessage(
            { channelId: ctx.config.channelId },
            ctx.has('actions.message.embed')
              ? {
                  embeds: [
                    {
                      description: text,
                      color: status === 'approved' ? COLOR_OK : COLOR_RASPBERRY,
                    },
                  ],
                }
              : { content: text },
          )
          .catch((e: unknown) =>
            ctx.log.warn('Decision post failed.', { error: errorText(e) }),
          );
      await inv.reply({
        content: `Marked #${n} as ${status}.`,
        ephemeral: true,
      });
    },
  },
  components: {
    up: async (ctx, i) =>
      i.reply({
        content: await vote(ctx, i.actor, Number(i.payload), 'up'),
        ephemeral: true,
      }),
    down: async (ctx, i) =>
      i.reply({
        content: await vote(ctx, i.actor, Number(i.payload), 'down'),
        ephemeral: true,
      }),
  },
};
