import type {
  CommandInvocation,
  ModerationAction,
  ModerationCase,
  ModuleContext,
  YuiModule,
} from '@nimauria/yui-sdk';
import {
  caseEmbed,
  displayName,
  errorText,
  isLiveChat,
  isMember,
  num,
  OFFICIAL,
  OFFICIAL_VERSION,
  str,
} from './shared.ts';

interface EscalationStep {
  warnings: number;
  action: string;
  duration: number;
}

export interface ModerationConfig {
  notifyMember: boolean;
  notifyTemplate: string;
  logChannelId: string | null;
  escalationEnabled: boolean;
  escalationWindow: number;
  escalation: EscalationStep[];
  requireReason: boolean;
}

type Ctx = ModuleContext<ModerationConfig>;

const ESCALATION_ACTIONS = ['timeout', 'kick', 'ban'] as const;

function notice(
  ctx: Ctx,
  action: string,
  subject: { externalId: string; displayName?: string },
  reason: string,
): { notice?: string } {
  if (!ctx.config.notifyMember || action === 'unban' || action === 'untimeout')
    return {};
  return {
    notice: ctx.render(ctx.config.notifyTemplate, {
      action,
      reason,
      server: ctx.connection.name,
      user: { display: displayName(subject), name: displayName(subject) },
    }),
  };
}

async function log(ctx: Ctx, c: ModerationCase) {
  const channelId = ctx.config.logChannelId;
  if (!channelId || !ctx.has('actions.message.send')) return;
  try {
    await ctx.platform.sendMessage({ channelId }, { embeds: [caseEmbed(c)] });
  } catch (error) {
    ctx.log.warn('Could not post to the moderation log channel.', {
      error: errorText(error),
    });
  }
}

async function perform(
  ctx: Ctx,
  inv: CommandInvocation,
  action: ModerationAction,
  options: { durationSeconds?: number } = {},
) {
  const target = inv.options.member;
  if (!isMember(target)) {
    await inv.reply({ content: 'Member not found.', ephemeral: true });
    return;
  }
  const reason = str(inv, 'reason')?.trim() ?? '';
  if (
    ctx.config.requireReason &&
    !reason &&
    action !== 'unban' &&
    action !== 'untimeout'
  ) {
    await inv.reply({
      content: 'A reason is required for moderation actions in this community.',
      ephemeral: true,
    });
    return;
  }
  try {
    const c = await ctx.moderation.act({
      action,
      subject: target,
      reason: reason || 'No reason given.',
      moderator: inv.actor,
      ...(options.durationSeconds
        ? { durationSeconds: options.durationSeconds }
        : {}),
      ...notice(ctx, action, target, reason || 'No reason given.'),
    });
    await inv.reply({ embeds: [caseEmbed(c)], ephemeral: true });
    await log(ctx, c);
    if (action === 'warn' && c.status === 'applied')
      await escalate(ctx, c, target);
  } catch (error) {
    await inv.reply({
      content: `Could not ${action}: ${errorText(error)}`,
      ephemeral: true,
    });
  }
}

/**
 * Applies the strongest escalation step whose warning count has been
 * reached within the window. Each step fires once per threshold crossing:
 * it triggers only when the count equals the step's threshold.
 */
async function escalate(
  ctx: Ctx,
  warnCase: ModerationCase,
  subject: { externalId: string; displayName?: string },
) {
  if (!ctx.config.escalationEnabled || !ctx.config.escalation.length) return;
  const count = await ctx.moderation.activeWarnings(
    subject.externalId,
    ctx.config.escalationWindow,
  );
  const step = [...ctx.config.escalation]
    .filter((s) => ESCALATION_ACTIONS.includes(s.action as never))
    .sort((a, b) => b.warnings - a.warnings)
    .find((s) => s.warnings === count);
  if (!step) return;
  // Live chats have no kick; a timeout is the nearest equivalent.
  const action =
    step.action === 'kick' && !ctx.has('actions.member.kick')
      ? 'timeout'
      : step.action;
  const duration =
    step.duration > 0 ? step.duration : action === 'timeout' ? 600 : 0;
  const c = await ctx.moderation.act({
    action: action as ModerationAction,
    subject,
    reason: `Escalation: ${count} warnings within ${Math.round(ctx.config.escalationWindow / 86400)} days (after case #${warnCase.number}).`,
    ...(action !== 'kick' && duration > 0 ? { durationSeconds: duration } : {}),
    ...notice(ctx, action, subject, 'Repeated warnings.'),
    rule: {
      ruleId: `escalation.${step.warnings}`,
      ruleType: 'escalation',
      explanation: `${count} active warnings reached the escalation threshold of ${step.warnings}.`,
      threshold: step.warnings,
      observed: count,
      windowSeconds: ctx.config.escalationWindow,
    },
  });
  await log(ctx, c);
}

const memberOption = {
  name: 'member',
  type: 'user',
  description: 'Member',
  required: true,
} as const;
const reasonOption = {
  name: 'reason',
  type: 'string',
  description: 'Reason',
  maxLength: 500,
  rest: true,
} as const;

export const moderationModule: YuiModule<ModerationConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.moderation',
    name: 'Moderation',
    description:
      'Warnings, timeouts, kicks and bans with numbered cases, history, escalation and logging.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['discord', 'teamspeak', 'twitch', 'youtube'],
    permissions: [
      'core.moderation',
      'platform.message.send',
      'platform.member.read',
    ],
    events: [],
    commands: [
      {
        name: 'warn',
        description: 'Warn a member',
        requires: 'moderate',
        options: [memberOption, reasonOption],
      },
      {
        name: 'timeout',
        description: 'Time out a member',
        requires: 'moderate',
        options: [
          memberOption,
          {
            name: 'duration',
            type: 'duration',
            description: 'Length, e.g. 10m, 1h, 1d',
            required: true,
          },
          reasonOption,
        ],
      },
      {
        name: 'untimeout',
        description: 'Remove a timeout',
        requires: 'moderate',
        options: [memberOption, reasonOption],
      },
      {
        name: 'kick',
        description: 'Kick a member',
        requires: 'kick',
        platforms: ['discord', 'teamspeak'],
        options: [memberOption, reasonOption],
      },
      {
        name: 'ban',
        description: 'Ban a member (optionally for a duration)',
        requires: 'ban',
        options: [
          memberOption,
          {
            name: 'duration',
            type: 'duration',
            description: 'Temporary ban length',
          },
          reasonOption,
        ],
      },
      {
        name: 'unban',
        description: 'Lift a ban',
        requires: 'ban',
        options: [
          {
            name: 'user',
            type: 'string',
            description: 'User id or name',
            required: true,
          },
          reasonOption,
        ],
      },
      {
        name: 'case',
        description: 'Show a moderation case',
        requires: 'moderate',
        options: [
          {
            name: 'number',
            type: 'integer',
            description: 'Case number',
            required: true,
            min: 1,
          },
        ],
      },
      {
        name: 'history',
        description: "Show a member's moderation history",
        requires: 'moderate',
        options: [memberOption],
      },
    ],
    config: {
      fields: {
        notifyMember: {
          type: 'boolean',
          label: 'Notify members',
          description:
            'Send members a private message about actions taken against them.',
          default: true,
        },
        notifyTemplate: {
          type: 'string',
          label: 'Notification text',
          default: 'You received a {action} in {server}: {reason}',
          template: true,
          maxLength: 500,
        },
        logChannelId: {
          type: 'id',
          idKind: 'channel',
          label: 'Moderation log channel',
          default: null,
        },
        requireReason: {
          type: 'boolean',
          label: 'Require a reason',
          default: false,
        },
        escalationEnabled: {
          type: 'boolean',
          label: 'Automatic escalation',
          default: false,
        },
        escalationWindow: {
          type: 'duration',
          label: 'Count warnings within',
          default: 30 * 86400,
          min: 3600,
          max: 365 * 86400,
        },
        escalation: {
          type: 'object-list',
          label: 'Escalation steps',
          maxItems: 5,
          default: [
            { warnings: 3, action: 'timeout', duration: 3600 },
            { warnings: 5, action: 'kick', duration: 0 },
          ],
          fields: {
            warnings: {
              type: 'integer',
              label: 'Warnings',
              default: 3,
              min: 1,
              max: 50,
            },
            action: {
              type: 'string',
              label: 'Action',
              default: 'timeout',
              enum: ESCALATION_ACTIONS,
            },
            duration: {
              type: 'duration',
              label: 'Duration (timeout/ban)',
              default: 3600,
              min: 0,
              max: 365 * 86400,
            },
          },
        },
      },
      sections: [
        {
          title: 'Notifications',
          fields: [
            'notifyMember',
            'notifyTemplate',
            'logChannelId',
            'requireReason',
          ],
        },
        {
          title: 'Escalation',
          fields: ['escalationEnabled', 'escalationWindow', 'escalation'],
        },
      ],
    },
    tier: 'free',
    essential: true,
  },
  commands: {
    warn: (ctx, inv) => perform(ctx, inv, 'warn'),
    kick: (ctx, inv) => perform(ctx, inv, 'kick'),
    timeout: (ctx, inv) =>
      perform(ctx, inv, 'timeout', {
        durationSeconds: num(inv, 'duration') ?? 0,
      }),
    untimeout: (ctx, inv) => perform(ctx, inv, 'untimeout'),
    ban: (ctx, inv) => {
      const duration = num(inv, 'duration');
      return perform(
        ctx,
        inv,
        'ban',
        duration ? { durationSeconds: duration } : {},
      );
    },
    unban: async (ctx, inv) => {
      const userId = str(inv, 'user')?.trim();
      if (!userId)
        return inv.reply({
          content: 'Give the user id to unban.',
          ephemeral: true,
        });
      try {
        // In live chats people know names, not ids.
        const known = isLiveChat(ctx.connection.platform)
          ? await ctx.platform
              .getMember(userId.replace(/^@/, ''))
              .catch(() => null)
          : null;
        const c = await ctx.moderation.act({
          action: 'unban',
          subject: known ?? { externalId: userId },
          reason: str(inv, 'reason') ?? 'No reason given.',
          moderator: inv.actor,
        });
        await inv.reply({ embeds: [caseEmbed(c)], ephemeral: true });
        await log(ctx, c);
      } catch (error) {
        await inv.reply({
          content: `Could not unban: ${errorText(error)}`,
          ephemeral: true,
        });
      }
    },
    case: async (ctx, inv) => {
      const c = await ctx.moderation.getCase(num(inv, 'number') ?? 0);
      await inv.reply(
        c
          ? { embeds: [caseEmbed(c)], ephemeral: true }
          : { content: 'No such case.', ephemeral: true },
      );
    },
    history: async (ctx, inv) => {
      const target = inv.options.member;
      if (!isMember(target))
        return inv.reply({ content: 'Member not found.', ephemeral: true });
      const cases = await ctx.moderation.history(target.externalId, {
        limit: 15,
      });
      await inv.reply({
        ephemeral: true,
        embeds: [
          {
            title: `History · ${displayName(target)}`,
            description: cases.length
              ? cases
                  .map(
                    (c) =>
                      `#${c.number} ${c.action} · ${c.status} · ${c.reason.slice(0, 80)}`,
                  )
                  .join('\n')
              : 'No cases.',
          },
        ],
      });
    },
  },
};
