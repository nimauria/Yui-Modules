import type {
  MemberRef,
  ModuleContext,
  XpAward,
  YuiModule,
} from '@nimauria/yui-sdk';
import {
  COLOR_ROSE,
  displayName,
  errorText,
  isMember,
  mention,
  num,
  OFFICIAL,
  OFFICIAL_VERSION,
} from './shared.ts';

interface Reward {
  level: number;
  roleId: string | null;
}
interface Multiplier {
  roleId: string | null;
  multiplier: number;
}

export interface LevelingConfig {
  textEnabled: boolean;
  textMin: number;
  textMax: number;
  textCooldown: number;
  minMessageLength: number;
  voiceEnabled: boolean;
  voicePerMinute: number;
  voiceRequireOthers: boolean;
  voiceIgnoreMuted: boolean;
  voiceIdleLimit: number;
  excludedChannelIds: string[];
  excludedRoleIds: string[];
  announceChannelId: string | null;
  announceTemplate: string;
  rewards: Reward[];
  removePreviousRewards: boolean;
  multipliers: Multiplier[];
}

type Ctx = ModuleContext<LevelingConfig>;

function multiplierFor(ctx: Ctx, member: MemberRef): number {
  const roles = new Set(member.roleIds ?? []);
  const applicable = ctx.config.multipliers
    .filter((m) => m.roleId && roles.has(m.roleId))
    .map((m) => m.multiplier);
  return applicable.length ? Math.max(...applicable) : 1;
}

function excluded(
  ctx: Ctx,
  member: MemberRef,
  channelId: string | null,
): boolean {
  if (member.isBot) return true;
  if (channelId && ctx.config.excludedChannelIds.includes(channelId))
    return true;
  return (member.roleIds ?? []).some((r) =>
    ctx.config.excludedRoleIds.includes(r),
  );
}

async function onLevelChange(ctx: Ctx, member: MemberRef, award: XpAward) {
  if (award.levelAfter <= award.levelBefore) return;
  const cfg = ctx.config;
  if (ctx.has('actions.member.roles')) {
    const earned = cfg.rewards
      .filter((r) => r.roleId && r.level <= award.levelAfter)
      .sort((a, b) => a.level - b.level);
    const top = earned.at(-1);
    for (const reward of earned) {
      if (reward.level <= award.levelBefore && reward !== top) continue;
      if (cfg.removePreviousRewards && reward !== top) continue;
      await ctx.platform
        .addRole(
          member.externalId,
          reward.roleId!,
          `Level ${reward.level} reward`,
        )
        .catch((e: unknown) =>
          ctx.log.warn('Reward role failed.', { error: errorText(e) }),
        );
    }
    if (cfg.removePreviousRewards && top)
      for (const r of earned)
        if (
          r !== top &&
          r.roleId !== top.roleId &&
          (member.roleIds ?? []).includes(r.roleId!)
        )
          await ctx.platform
            .removeRole(member.externalId, r.roleId!, 'Superseded level reward')
            .catch(() => undefined);
  }
  if (cfg.announceChannelId) {
    const text = ctx.render(cfg.announceTemplate, {
      user: {
        display: mention(member, ctx.connection.platform),
        name: displayName(member),
      },
      level: award.levelAfter,
    });
    await ctx.platform
      .sendMessage(
        { channelId: cfg.announceChannelId },
        { content: text, allowedMentions: { users: [member.externalId] } },
      )
      .catch((e: unknown) =>
        ctx.log.warn('Level announcement failed.', { error: errorText(e) }),
      );
  }
}

function bar(into: number, needed: number): string {
  const filled = needed > 0 ? Math.round((into / needed) * 12) : 0;
  return `${'🌸'.repeat(filled)}${'▫️'.repeat(12 - filled)}`;
}

export const levelingModule: YuiModule<LevelingConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.leveling',
    name: 'Leveling',
    description:
      'Text and voice XP with cooldowns, anti-spam, exclusions, level rewards, ranks and leaderboards.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['discord', 'teamspeak', 'twitch', 'youtube'],
    permissions: [
      'core.leveling',
      'platform.message.send',
      'platform.member.roles',
      'platform.voice.read',
    ],
    events: ['message.create'],
    commands: [
      {
        name: 'rank',
        description: 'Show your rank (or another member’s)',
        options: [{ name: 'member', type: 'user', description: 'Member' }],
        cooldownSeconds: 5,
      },
      {
        name: 'leaderboard',
        description: 'Show the top members',
        options: [
          {
            name: 'page',
            type: 'integer',
            description: 'Page',
            min: 1,
            max: 100,
          },
        ],
        cooldownSeconds: 5,
      },
      {
        name: 'xp',
        description: 'Adjust a member’s XP',
        requires: 'manage_server',
        options: [
          {
            name: 'member',
            type: 'user',
            description: 'Member',
            required: true,
          },
          {
            name: 'amount',
            type: 'integer',
            description: 'XP to add (negative to remove)',
            required: true,
            min: -1_000_000,
            max: 1_000_000,
          },
        ],
      },
    ],
    config: {
      fields: {
        textEnabled: { type: 'boolean', label: 'Text XP', default: true },
        textMin: {
          type: 'integer',
          label: 'Minimum XP per message',
          default: 15,
          min: 0,
          max: 100,
        },
        textMax: {
          type: 'integer',
          label: 'Maximum XP per message',
          default: 25,
          min: 0,
          max: 200,
        },
        textCooldown: {
          type: 'duration',
          label: 'Cooldown',
          default: 60,
          min: 10,
          max: 3600,
        },
        minMessageLength: {
          type: 'integer',
          label: 'Minimum message length',
          default: 3,
          min: 0,
          max: 200,
        },
        voiceEnabled: { type: 'boolean', label: 'Voice XP', default: true },
        voicePerMinute: {
          type: 'integer',
          label: 'XP per active voice minute',
          default: 5,
          min: 0,
          max: 100,
        },
        voiceRequireOthers: {
          type: 'boolean',
          label: 'Only with other people present',
          default: true,
        },
        voiceIgnoreMuted: {
          type: 'boolean',
          label: 'No XP while muted or deafened',
          default: true,
        },
        voiceIdleLimit: {
          type: 'duration',
          label: 'Idle limit (TeamSpeak)',
          default: 900,
          min: 60,
          max: 86400,
        },
        excludedChannelIds: {
          type: 'id-list',
          idKind: 'channel',
          label: 'No XP in channels',
          default: [],
          maxItems: 100,
        },
        excludedRoleIds: {
          type: 'id-list',
          idKind: 'role',
          label: 'No XP for roles / groups',
          default: [],
          maxItems: 50,
        },
        announceChannelId: {
          type: 'id',
          idKind: 'channel',
          label: 'Level-up channel',
          default: null,
        },
        announceTemplate: {
          type: 'string',
          label: 'Level-up text',
          default: '🌸 {user} reached level {level}!',
          template: true,
          maxLength: 500,
        },
        rewards: {
          type: 'object-list',
          label: 'Level rewards',
          default: [],
          maxItems: 50,
          fields: {
            level: {
              type: 'integer',
              label: 'Level',
              default: 5,
              min: 1,
              max: 1000,
            },
            roleId: {
              type: 'id',
              idKind: 'role',
              label: 'Role / server group',
              default: null,
            },
          },
        },
        removePreviousRewards: {
          type: 'boolean',
          label: 'Keep only the highest reward',
          default: false,
        },
        multipliers: {
          type: 'object-list',
          label: 'XP multipliers',
          entitlement: 'leveling.multipliers',
          default: [],
          maxItems: 20,
          fields: {
            roleId: {
              type: 'id',
              idKind: 'role',
              label: 'Role / server group',
              default: null,
            },
            multiplier: {
              type: 'number',
              label: 'Multiplier',
              default: 1.5,
              min: 0,
              max: 5,
            },
          },
        },
      },
      sections: [
        {
          title: 'Text',
          fields: [
            'textEnabled',
            'textMin',
            'textMax',
            'textCooldown',
            'minMessageLength',
          ],
        },
        {
          title: 'Voice',
          fields: [
            'voiceEnabled',
            'voicePerMinute',
            'voiceRequireOthers',
            'voiceIgnoreMuted',
            'voiceIdleLimit',
          ],
        },
        {
          title: 'Exclusions',
          fields: ['excludedChannelIds', 'excludedRoleIds'],
        },
        {
          title: 'Rewards and announcements',
          fields: [
            'announceChannelId',
            'announceTemplate',
            'rewards',
            'removePreviousRewards',
          ],
        },
        { title: 'Pro', fields: ['multipliers'] },
      ],
    },
    limits: [{ field: 'rewards', limit: 'leveling.rewards' }],
    entitlements: [
      {
        feature: 'leveling.multipliers',
        description: 'Role-based XP multipliers.',
      },
    ],
    tickIntervalSeconds: 60,
    tier: 'mixed',
  },
  events: {
    'message.create': async (ctx, e) => {
      const cfg = ctx.config;
      const m = e.message;
      if (
        !cfg.textEnabled ||
        m.isDirect ||
        excluded(ctx, m.author, m.channel.externalId)
      )
        return;
      if (m.content.trim().length < cfg.minMessageLength) return;
      // Repeated identical messages earn nothing.
      if (
        ctx.counters.repeat(
          `lvl:${m.author.externalId}`,
          m.content.trim().toLowerCase(),
          cfg.textCooldown * 5,
        ) > 1
      )
        return;
      const low = Math.min(cfg.textMin, cfg.textMax);
      const high = Math.max(cfg.textMin, cfg.textMax);
      const base = low + Math.floor(Math.random() * (high - low + 1));
      const amount = Math.round(base * multiplierFor(ctx, m.author));
      if (amount <= 0) return;
      const award = await ctx.leveling.awardText(
        m.author,
        amount,
        cfg.textCooldown,
      );
      if (award) await onLevelChange(ctx, m.author, award);
    },
  },
  async onTick(ctx) {
    const cfg = ctx.config;
    if (
      !cfg.voiceEnabled ||
      cfg.voicePerMinute <= 0 ||
      !ctx.has('presence.voice-snapshot')
    )
      return;
    const participants = await ctx.platform.voiceSnapshot();
    const humansPerChannel = new Map<string, number>();
    for (const p of participants)
      if (!p.isBot)
        humansPerChannel.set(
          p.channelId,
          (humansPerChannel.get(p.channelId) ?? 0) + 1,
        );
    for (const p of participants) {
      if (p.isBot || cfg.excludedChannelIds.includes(p.channelId)) continue;
      if (
        cfg.voiceRequireOthers &&
        (humansPerChannel.get(p.channelId) ?? 0) < 2
      )
        continue;
      if (cfg.voiceIgnoreMuted && (p.selfMuted || p.selfDeafened)) continue;
      if (p.idleSeconds !== null && p.idleSeconds > cfg.voiceIdleLimit)
        continue;
      const member = { externalId: p.userId };
      const award = await ctx.leveling.awardVoice(
        member,
        cfg.voicePerMinute,
        60,
      );
      if (award) await onLevelChange(ctx, member, award);
    }
  },
  commands: {
    rank: async (ctx, inv) => {
      const target = isMember(inv.options.member)
        ? inv.options.member
        : inv.actor;
      const r = await ctx.leveling.getRank(target.externalId);
      await inv.reply({
        embeds: [
          {
            title: `${displayName(target)} · Level ${r.level}`,
            color: COLOR_ROSE,
            description: `${bar(r.xpIntoLevel, r.xpForNextLevel)}\n${r.xpIntoLevel} / ${r.xpForNextLevel} XP to level ${r.level + 1}`,
            fields: [
              {
                name: 'Rank',
                value: r.rank ? `#${r.rank}` : '—',
                inline: true,
              },
              { name: 'Total XP', value: String(r.xp), inline: true },
              {
                name: 'Voice',
                value: `${Math.round(r.voiceSeconds / 60)} min`,
                inline: true,
              },
            ],
          },
        ],
      });
    },
    leaderboard: async (ctx, inv) => {
      const page = Math.max(1, num(inv, 'page') ?? 1);
      const rows = await ctx.leveling.leaderboard({
        limit: 10,
        offset: (page - 1) * 10,
      });
      await inv.reply({
        embeds: [
          {
            title: `${ctx.connection.name} leaderboard`,
            color: COLOR_ROSE,
            description: rows.length
              ? rows
                  .map(
                    (r) =>
                      `**#${r.rank}** ${r.displayName ?? r.userId} — level ${r.level} (${r.xp} XP)`,
                  )
                  .join('\n')
              : 'Nobody has earned XP yet.',
            url: ctx.dashboardUrl('/leveling'),
          },
        ],
      });
    },
    xp: async (ctx, inv) => {
      const target = inv.options.member;
      const amount = num(inv, 'amount') ?? 0;
      if (!isMember(target) || !amount)
        return inv.reply({
          content: 'Give a member and a non-zero amount.',
          ephemeral: true,
        });
      const award = await ctx.leveling.adjust(
        target,
        amount,
        `/xp by ${displayName(inv.actor)}`,
        inv.actor,
      );
      await inv.reply({
        content: `${displayName(target)} now has ${award.xp} XP (level ${award.levelAfter}).`,
        ephemeral: true,
      });
      await onLevelChange(ctx, target, award);
    },
  },
};
