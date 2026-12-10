import type { ModuleContext, YuiModule } from '@nimauria/yui-sdk';
import {
  COLOR_ROSE,
  displayName,
  errorText,
  isMember,
  num,
  OFFICIAL,
  OFFICIAL_VERSION,
  str,
} from './shared.ts';

export interface UtilitiesConfig {
  pollsEnabled: boolean;
  remindersEnabled: boolean;
  maxReminderDays: number;
}

type Ctx = ModuleContext<UtilitiesConfig>;

async function pollTally(ctx: Ctx, pollId: string, options: number) {
  const votes = await ctx.storage.list(`poll:${pollId}:v:`, 10_000);
  const counts = Array<number>(options).fill(0);
  for (const v of votes)
    if (typeof v.value === 'number' && v.value >= 0 && v.value < options)
      counts[v.value]!++;
  return counts;
}

export const utilitiesModule: YuiModule<UtilitiesConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.utilities',
    name: 'Community utilities',
    description: 'Member information, polls and reminders.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['discord', 'teamspeak', 'twitch', 'youtube'],
    permissions: [
      'platform.message.send',
      'platform.member.read',
      'core.storage',
      'core.schedule',
    ],
    events: [],
    commands: [
      {
        name: 'userinfo',
        description: 'Show information about a member',
        options: [{ name: 'member', type: 'user', description: 'Member' }],
        cooldownSeconds: 3,
      },
      {
        name: 'poll',
        description: 'Start a poll (options separated by |)',
        platforms: ['discord'],
        options: [
          {
            name: 'question',
            type: 'string',
            description: 'Question',
            required: true,
            maxLength: 200,
          },
          {
            name: 'options',
            type: 'string',
            description: 'Options separated by |',
            required: true,
            maxLength: 400,
          },
        ],
        cooldownSeconds: 30,
      },
      {
        name: 'remind',
        description: 'Remind you of something later',
        options: [
          {
            name: 'in',
            type: 'duration',
            description: 'When, e.g. 30m, 2h, 1d',
            required: true,
          },
          {
            name: 'text',
            type: 'string',
            description: 'Reminder',
            required: true,
            maxLength: 300,
            rest: true,
          },
        ],
        cooldownSeconds: 5,
      },
    ],
    config: {
      fields: {
        pollsEnabled: { type: 'boolean', label: 'Polls', default: true },
        remindersEnabled: {
          type: 'boolean',
          label: 'Reminders',
          default: true,
        },
        maxReminderDays: {
          type: 'integer',
          label: 'Longest reminder (days)',
          default: 30,
          min: 1,
          max: 365,
        },
      },
    },
    tier: 'free',
  },
  commands: {
    userinfo: async (ctx, inv) => {
      const target = isMember(inv.options.member)
        ? inv.options.member
        : await ctx.platform.getMember(inv.actor.externalId);
      if (!target)
        return inv.reply({ content: 'Member not found.', ephemeral: true });
      await inv.reply({
        ephemeral: true,
        embeds: [
          {
            title: displayName(target),
            color: COLOR_ROSE,
            fields: [
              { name: 'ID', value: target.externalId },
              ...(target.createdAt
                ? [
                    {
                      name: 'Account created',
                      value: target.createdAt,
                      inline: true,
                    },
                  ]
                : []),
              ...(target.joinedAt
                ? [{ name: 'Joined', value: target.joinedAt, inline: true }]
                : []),
              {
                name: 'Roles / groups',
                value: String(target.roleIds?.length ?? 0),
                inline: true,
              },
            ],
          },
        ],
      });
    },
    poll: async (ctx, inv) => {
      if (!ctx.config.pollsEnabled)
        return inv.reply({ content: 'Polls are disabled.', ephemeral: true });
      const options = (str(inv, 'options') ?? '')
        .split('|')
        .map((o) => o.trim())
        .filter(Boolean)
        .slice(0, 5);
      if (options.length < 2)
        return inv.reply({
          content: 'Give at least two options separated by |.',
          ephemeral: true,
        });
      const pollId = `${ctx.now().getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      await ctx.storage.set(
        `poll:${pollId}`,
        { question: str(inv, 'question'), options },
        { ttlSeconds: 30 * 86400 },
      );
      await inv.reply({
        embeds: [
          {
            title: `📊 ${str(inv, 'question')}`,
            color: COLOR_ROSE,
            description: options.map((o, i) => `${i + 1}. ${o}`).join('\n'),
          },
        ],
        components: [
          options.map((o, i) => ({
            type: 'button' as const,
            action: 'vote',
            payload: `${pollId}:${i}`,
            label: o.slice(0, 80),
            style: 'secondary' as const,
          })),
        ],
      });
    },
    remind: async (ctx, inv) => {
      if (!ctx.config.remindersEnabled)
        return inv.reply({
          content: 'Reminders are disabled.',
          ephemeral: true,
        });
      const seconds = num(inv, 'in');
      if (!seconds || seconds > ctx.config.maxReminderDays * 86400)
        return inv.reply({
          content: `Reminders can be up to ${ctx.config.maxReminderDays} days.`,
          ephemeral: true,
        });
      const when = new Date(ctx.now().getTime() + seconds * 1000);
      await ctx.schedule.at(
        when,
        'remind',
        {
          userId: inv.actor.externalId,
          channelId: inv.channel?.externalId ?? null,
          text: str(inv, 'text') ?? '',
        },
        `remind:${inv.actor.externalId}:${when.getTime()}`,
      );
      await inv.reply({
        content: `I'll remind you at ${when.toISOString()}.`,
        ephemeral: true,
      });
    },
  },
  components: {
    vote: async (ctx, interaction) => {
      const [pollId, indexText] = interaction.payload.split(':');
      const poll = await ctx.storage.get<{
        question: string;
        options: string[];
      }>(`poll:${pollId}`);
      const index = Number(indexText);
      if (
        !poll ||
        !Number.isInteger(index) ||
        index < 0 ||
        index >= poll.options.length
      )
        return interaction.reply({
          content: 'This poll has ended.',
          ephemeral: true,
        });
      await ctx.storage.set(
        `poll:${pollId}:v:${interaction.actor.externalId}`,
        index,
        { ttlSeconds: 30 * 86400 },
      );
      const counts = await pollTally(ctx, pollId!, poll.options.length);
      await interaction.reply({
        content: `Vote recorded. Current results: ${poll.options.map((o, i) => `${o}: ${counts[i]}`).join(' · ')}`,
        ephemeral: true,
      });
    },
  },
  jobs: {
    remind: async (ctx, payload) => {
      const text = `⏰ Reminder: ${String(payload.text ?? '').slice(0, 300)}`;
      const userId = String(payload.userId ?? '');
      try {
        await ctx.platform.sendMessage({ userId }, { content: text });
      } catch (error) {
        if (typeof payload.channelId === 'string')
          await ctx.platform.sendMessage(
            { channelId: payload.channelId },
            { content: `${text}`, allowedMentions: { users: [userId] } },
          );
        else
          ctx.log.info('Reminder not delivered.', { error: errorText(error) });
      }
    },
  },
};
