import type { Embed, ModuleContext, YuiModule } from '@nimauria/yui-sdk';
import { COLOR_OK, COLOR_RASPBERRY, COLOR_ROSE, displayName, errorText, OFFICIAL, OFFICIAL_VERSION } from './shared.ts';

export interface LoggingConfig {
  channelId: string | null;
  memberJoins: boolean;
  memberLeaves: boolean;
  voiceMoves: boolean;
  messageDeletes: boolean;
}

async function post(ctx: ModuleContext<LoggingConfig>, embed: Embed) {
  if (!ctx.config.channelId) return;
  await ctx.platform
    .sendMessage({ channelId: ctx.config.channelId }, { embeds: [{ ...embed, timestamp: ctx.now().toISOString() }] })
    .catch((e: unknown) => ctx.log.warn('Log post failed.', { error: errorText(e) }));
}

export const loggingModule: YuiModule<LoggingConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.logging',
    name: 'Server logging',
    description: 'Posts member, voice and message events to a log channel. Moderation cases are logged by the Moderation module.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['discord', 'teamspeak'],
    permissions: ['platform.message.send'],
    events: ['member.join', 'member.leave', 'voice.state', 'message.delete'],
    commands: [],
    config: {
      fields: {
        channelId: { type: 'id', idKind: 'channel', label: 'Log channel', default: null },
        memberJoins: { type: 'boolean', label: 'Member joins', default: true },
        memberLeaves: { type: 'boolean', label: 'Member leaves', default: true },
        voiceMoves: { type: 'boolean', label: 'Voice channel changes', default: false },
        messageDeletes: { type: 'boolean', label: 'Deleted messages (Discord)', default: false },
      },
    },
    tier: 'free',
  },
  events: {
    'member.join': async (ctx, e) => {
      if (ctx.config.memberJoins) await post(ctx, { title: 'Member joined', description: `${displayName(e.member)} (${e.member.externalId})`, color: COLOR_OK });
    },
    'member.leave': async (ctx, e) => {
      if (ctx.config.memberLeaves)
        await post(ctx, { title: e.reason === 'left' || e.reason === 'unknown' ? 'Member left' : `Member removed (${e.reason})`, description: `${displayName(e.member)} (${e.member.externalId})`, color: COLOR_RASPBERRY });
    },
    'voice.state': async (ctx, e) => {
      if (!ctx.config.voiceMoves || e.channel?.externalId === e.previousChannel?.externalId) return;
      const from = e.previousChannel?.name ?? e.previousChannel?.externalId;
      const to = e.channel?.name ?? e.channel?.externalId;
      await post(ctx, {
        title: 'Voice',
        description: `${displayName(e.member)}: ${from ? `left ${from}` : ''}${from && to ? ' → ' : ''}${to ? `joined ${to}` : ''}`,
        color: COLOR_ROSE,
      });
    },
    'message.delete': async (ctx, e) => {
      if (ctx.config.messageDeletes && e.channel.externalId !== ctx.config.channelId)
        await post(ctx, { title: 'Message deleted', description: `In ${e.channel.name ? `#${e.channel.name}` : e.channel.externalId} (message ${e.messageId}). Content is not stored by Yui.`, color: COLOR_RASPBERRY });
    },
  },
};
