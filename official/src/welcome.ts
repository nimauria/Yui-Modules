import type { MemberRef, ModuleContext, OutgoingMessage, YuiModule } from '@nimauria/yui-sdk';
import { COLOR_ROSE, displayName, errorText, mention, OFFICIAL, OFFICIAL_VERSION } from './shared.ts';

export interface WelcomeConfig {
  welcomeEnabled: boolean;
  welcomeChannelId: string | null;
  welcomeTemplate: string;
  welcomeAsEmbed: boolean;
  privateWelcome: boolean;
  privateTemplate: string;
  leaveEnabled: boolean;
  leaveChannelId: string | null;
  leaveTemplate: string;
  autoRoleIds: string[];
  rulesEnabled: boolean;
  rulesText: string;
  rulesRoleId: string | null;
}

type Ctx = ModuleContext<WelcomeConfig>;

function vars(ctx: Ctx, member: MemberRef) {
  return {
    user: { display: mention(member, ctx.connection.platform), name: displayName(member), id: member.externalId },
    server: { display: ctx.connection.name, name: ctx.connection.name },
  };
}

function message(ctx: Ctx, text: string, embed: boolean): OutgoingMessage {
  if (embed && ctx.has('actions.message.embed')) return { embeds: [{ description: text, color: COLOR_ROSE }] };
  return { content: text };
}

export const welcomeModule: YuiModule<WelcomeConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.welcome',
    name: 'Welcome & onboarding',
    description: 'Welcome and leave messages, private welcomes, automatic roles or server groups, and rules acknowledgement.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['discord', 'teamspeak'],
    permissions: ['platform.message.send', 'platform.member.roles'],
    events: ['member.join', 'member.leave'],
    commands: [{ name: 'rules', description: 'Show the community rules' }],
    config: {
      fields: {
        welcomeEnabled: { type: 'boolean', label: 'Welcome message', default: true },
        welcomeChannelId: { type: 'id', idKind: 'channel', label: 'Welcome channel', description: 'Discord only. TeamSpeak welcomes are private.', default: null },
        welcomeTemplate: { type: 'string', label: 'Welcome text', default: 'Welcome to {server}, {user}! 🌸', template: true, multiline: true, maxLength: 1500 },
        welcomeAsEmbed: { type: 'boolean', label: 'Send as embed', default: true },
        privateWelcome: { type: 'boolean', label: 'Private welcome', description: 'Send the member a private message.', default: false },
        privateTemplate: { type: 'string', label: 'Private welcome text', default: 'Welcome to {server}! Type /rules (or !rules) to read the rules.', template: true, multiline: true, maxLength: 1500 },
        leaveEnabled: { type: 'boolean', label: 'Leave message', default: false },
        leaveChannelId: { type: 'id', idKind: 'channel', label: 'Leave channel', default: null },
        leaveTemplate: { type: 'string', label: 'Leave text', default: '{user.name} has left {server}.', template: true, maxLength: 1000 },
        autoRoleIds: { type: 'id-list', idKind: 'role', label: 'Automatic roles / server groups', default: [], maxItems: 10 },
        rulesEnabled: { type: 'boolean', label: 'Rules acknowledgement', default: false },
        rulesText: { type: 'string', label: 'Rules', default: '1. Be kind.\n2. No spam.\n3. Follow the platform terms.', multiline: true, maxLength: 3000 },
        rulesRoleId: { type: 'id', idKind: 'role', label: 'Role granted on accepting the rules', description: 'Discord: requires buttons.', default: null },
      },
      sections: [
        { title: 'Welcome', fields: ['welcomeEnabled', 'welcomeChannelId', 'welcomeTemplate', 'welcomeAsEmbed', 'privateWelcome', 'privateTemplate'] },
        { title: 'Leave', fields: ['leaveEnabled', 'leaveChannelId', 'leaveTemplate'] },
        { title: 'Roles and rules', fields: ['autoRoleIds', 'rulesEnabled', 'rulesText', 'rulesRoleId'] },
      ],
    },
    tier: 'free',
  },
  events: {
    'member.join': async (ctx, event) => {
      const cfg = ctx.config;
      if (event.member.isBot) return;
      const v = vars(ctx, event.member);
      if (cfg.welcomeEnabled && cfg.welcomeChannelId && ctx.connection.platform === 'discord')
        await ctx.platform
          .sendMessage({ channelId: cfg.welcomeChannelId }, { ...message(ctx, ctx.render(cfg.welcomeTemplate, v), cfg.welcomeAsEmbed), allowedMentions: { users: [event.member.externalId] } })
          .catch((e: unknown) => ctx.log.warn('Welcome message failed.', { error: errorText(e) }));
      if ((cfg.privateWelcome || ctx.connection.platform === 'teamspeak') && cfg.welcomeEnabled && ctx.has('actions.message.direct'))
        await ctx.platform
          .sendMessage({ userId: event.member.externalId }, { content: ctx.render(cfg.privateWelcome ? cfg.privateTemplate : cfg.welcomeTemplate, v) })
          .catch((e: unknown) => ctx.log.info('Private welcome not delivered.', { error: errorText(e) }));
      if (ctx.has('actions.member.roles'))
        for (const roleId of cfg.autoRoleIds)
          await ctx.platform
            .addRole(event.member.externalId, roleId, 'Automatic role (welcome module)')
            .catch((e: unknown) => ctx.log.warn('Automatic role failed.', { roleId, error: errorText(e) }));
    },
    'member.leave': async (ctx, event) => {
      const cfg = ctx.config;
      if (!cfg.leaveEnabled || !cfg.leaveChannelId || event.member.isBot) return;
      await ctx.platform
        .sendMessage({ channelId: cfg.leaveChannelId }, { content: ctx.render(cfg.leaveTemplate, vars(ctx, event.member)) })
        .catch((e: unknown) => ctx.log.warn('Leave message failed.', { error: errorText(e) }));
    },
  },
  commands: {
    rules: async (ctx, inv) => {
      const cfg = ctx.config;
      const canAccept = cfg.rulesEnabled && !!cfg.rulesRoleId && ctx.has('interactions.components');
      await inv.reply({
        ephemeral: true,
        embeds: [{ title: `${ctx.connection.name} rules`, description: cfg.rulesText, color: COLOR_ROSE }],
        ...(canAccept ? { components: [[{ type: 'button', action: 'accept-rules', label: 'I accept the rules', style: 'success' }]] } : {}),
      });
    },
  },
  components: {
    'accept-rules': async (ctx, interaction) => {
      const roleId = ctx.config.rulesRoleId;
      if (!ctx.config.rulesEnabled || !roleId) return interaction.reply({ content: 'Rules acknowledgement is not enabled.', ephemeral: true });
      try {
        await ctx.platform.addRole(interaction.actor.externalId, roleId, 'Accepted the rules');
        await interaction.reply({ content: 'Thank you — welcome in! 🌸', ephemeral: true });
      } catch (error) {
        await interaction.reply({ content: `Could not grant the role: ${errorText(error)}`, ephemeral: true });
      }
    },
  },
};
