import type {
  CommandActor,
  ModuleContext,
  OutgoingMessage,
  StaffPermission,
  YuiModule,
} from '@nimauria/yui-sdk';
import {
  chatPermissions,
  COLOR_ROSE,
  displayName,
  errorText,
  isLiveChat,
  mention,
  OFFICIAL,
  OFFICIAL_VERSION,
  str,
} from './shared.ts';

interface CustomCommand {
  name: string;
  response: string;
  embed: boolean;
  cooldown: number;
  requires: string;
  platforms: string;
}

export interface CustomCommandsConfig {
  discordPrefix: string;
  commands: CustomCommand[];
}

type Ctx = ModuleContext<CustomCommandsConfig>;

const NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

function find(ctx: Ctx, name: string): CustomCommand | undefined {
  const n = name.toLowerCase();
  return ctx.config.commands.find(
    (c) =>
      NAME.test(c.name) &&
      c.name === n &&
      (c.platforms === 'all' || c.platforms === ctx.connection.platform),
  );
}

function allowed(
  c: CustomCommand,
  actor: { permissions?: readonly StaffPermission[] },
): boolean {
  return (
    c.requires === 'everyone' ||
    (actor.permissions ?? []).includes(c.requires as StaffPermission)
  );
}

function render(
  ctx: Ctx,
  c: CustomCommand,
  actor: CommandActor | { externalId: string; displayName?: string },
  args: string,
): OutgoingMessage {
  const text = ctx.render(c.response, {
    user: {
      display: mention(actor, ctx.connection.platform),
      name: displayName(actor),
      id: actor.externalId,
    },
    server: { display: ctx.connection.name, name: ctx.connection.name },
    args,
  });
  return c.embed && ctx.has('actions.message.embed')
    ? { embeds: [{ description: text, color: COLOR_ROSE }] }
    : { content: text };
}

function onCooldown(ctx: Ctx, c: CustomCommand, userId: string): boolean {
  return (
    c.cooldown > 0 && ctx.counters.hit(`cc:${c.name}:${userId}`, c.cooldown) > 1
  );
}

export const customCommandsModule: YuiModule<CustomCommandsConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.custom-commands',
    name: 'Custom commands',
    description:
      'Text or embed responses with variables, cooldowns, permissions and platform restrictions. No scripts.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['discord', 'teamspeak', 'twitch', 'youtube'],
    permissions: ['platform.message.send'],
    events: ['message.create'],
    commands: [
      {
        name: 'tag',
        description: 'Run a custom command',
        options: [
          {
            name: 'name',
            type: 'string',
            description: 'Command name',
            required: true,
            maxLength: 32,
          },
          {
            name: 'args',
            type: 'string',
            description: 'Text passed as {args}',
            maxLength: 200,
            rest: true,
          },
        ],
      },
    ],
    config: {
      fields: {
        discordPrefix: {
          type: 'string',
          label: 'Discord text prefix',
          description: 'Leave empty to use only /tag on Discord.',
          default: '!',
          maxLength: 3,
        },
        commands: {
          type: 'object-list',
          label: 'Commands',
          default: [],
          maxItems: 500,
          fields: {
            name: {
              type: 'string',
              label: 'Name',
              default: 'hello',
              maxLength: 32,
            },
            response: {
              type: 'string',
              label: 'Response',
              default: 'Hello {user}!',
              template: true,
              multiline: true,
              maxLength: 2000,
            },
            embed: { type: 'boolean', label: 'As embed', default: false },
            cooldown: {
              type: 'duration',
              label: 'Cooldown per member',
              default: 5,
              min: 0,
              max: 86400,
            },
            requires: {
              type: 'string',
              label: 'Who can use it',
              default: 'everyone',
              enum: [
                'everyone',
                'moderate',
                'manage_messages',
                'manage_server',
              ],
            },
            platforms: {
              type: 'string',
              label: 'Platforms',
              default: 'all',
              enum: ['all', 'discord', 'teamspeak', 'twitch', 'youtube'],
            },
          },
        },
      },
    },
    limits: [{ field: 'commands', limit: 'custom-commands.count' }],
    tier: 'free',
  },
  commands: {
    tag: async (ctx, inv) => {
      const c = find(ctx, str(inv, 'name') ?? '');
      if (!c)
        return inv.reply({ content: 'No such command.', ephemeral: true });
      if (!allowed(c, inv.actor))
        return inv.reply({
          content: 'You cannot use that command.',
          ephemeral: true,
        });
      if (onCooldown(ctx, c, inv.actor.externalId))
        return inv.reply({ content: 'Slow down a little.', ephemeral: true });
      await inv.reply(render(ctx, c, inv.actor, str(inv, 'args') ?? ''));
    },
  },
  events: {
    'message.create': async (ctx, e) => {
      const prefix =
        ctx.connection.platform === 'discord'
          ? ctx.config.discordPrefix
          : ctx.connection.commandPrefix;
      const content = e.message.content;
      if (!prefix || !content.startsWith(prefix) || e.message.author.isBot)
        return;
      const [name = '', ...rest] = content
        .slice(prefix.length)
        .trim()
        .split(/\s+/);
      const c = find(ctx, name);
      // Built-in module commands take precedence on TeamSpeak; the core routes those before events.
      if (!c || onCooldown(ctx, c, e.message.author.externalId)) return;
      const actor = e.message.author as typeof e.message.author & {
        permissions?: readonly StaffPermission[];
      };
      const badges = isLiveChat(ctx.connection.platform)
        ? { permissions: chatPermissions(e.message.author) }
        : actor;
      if (!allowed(c, badges)) return;
      const target = e.message.isDirect
        ? { userId: e.message.author.externalId }
        : { channelId: e.message.channel.externalId };
      await ctx.platform
        .sendMessage(
          target,
          render(ctx, c, e.message.author, rest.join(' ').slice(0, 200)),
        )
        .catch((err: unknown) =>
          ctx.log.warn('Custom command reply failed.', {
            error: errorText(err),
          }),
        );
    },
  },
};
