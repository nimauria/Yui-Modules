import type { ModuleContext, YuiModule } from '@nimauria/yui-sdk';
import { COLOR_ROSE, displayName, errorText, isMember, num, OFFICIAL, OFFICIAL_VERSION, str } from './shared.ts';

interface SelfRole {
  roleId: string | null;
  label: string;
  description: string;
}

export interface RolesConfig {
  selfRoles: SelfRole[];
  panelTitle: string;
  maxTemporary: number;
}

type Ctx = ModuleContext<RolesConfig>;

function findSelfRole(ctx: Ctx, query: string): SelfRole | undefined {
  const q = query.trim().toLowerCase();
  return ctx.config.selfRoles.find((r) => r.roleId && (r.roleId === query || r.label.toLowerCase() === q));
}

async function toggle(ctx: Ctx, userId: string, roleIds: readonly string[], role: SelfRole): Promise<string> {
  const has = roleIds.includes(role.roleId!);
  if (has) await ctx.platform.removeRole(userId, role.roleId!, 'Self-assigned role removed');
  else await ctx.platform.addRole(userId, role.roleId!, 'Self-assigned role');
  return has ? `Removed **${role.label}**.` : `Added **${role.label}**.`;
}

export const rolesModule: YuiModule<RolesConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.roles',
    name: 'Role management',
    description: 'Self-assignable roles (Discord buttons, TeamSpeak server groups via text command) and temporary roles.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['discord', 'teamspeak'],
    permissions: ['platform.member.roles', 'platform.message.send', 'core.schedule'],
    events: [],
    commands: [
      { name: 'roles', description: 'List self-assignable roles (Discord: post a role panel)' },
      { name: 'role', description: 'Toggle a self-assignable role', options: [{ name: 'name', type: 'string', description: 'Role name', required: true, rest: true }] },
      {
        name: 'temprole',
        description: 'Give a member a role for a limited time',
        requires: 'manage_roles',
        options: [
          { name: 'member', type: 'user', description: 'Member', required: true },
          { name: 'role', type: 'role', description: 'Role', required: true },
          { name: 'duration', type: 'duration', description: 'How long, e.g. 1d', required: true },
        ],
      },
    ],
    config: {
      fields: {
        selfRoles: {
          type: 'object-list',
          label: 'Self-assignable roles / server groups',
          default: [],
          maxItems: 25,
          fields: {
            roleId: { type: 'id', idKind: 'role', label: 'Role / server group', default: null },
            label: { type: 'string', label: 'Label', default: 'Role', maxLength: 40 },
            description: { type: 'string', label: 'Description', default: '', maxLength: 100 },
          },
        },
        panelTitle: { type: 'string', label: 'Panel title', default: 'Pick your roles 🌸', maxLength: 100 },
        maxTemporary: { type: 'integer', label: 'Max temporary roles pending', default: 100, min: 1, max: 10_000 },
      },
    },
    limits: [{ field: 'selfRoles', limit: 'roles.self-assignable' }],
    tier: 'free',
  },
  commands: {
    roles: async (ctx, inv) => {
      const roles = ctx.config.selfRoles.filter((r) => r.roleId);
      if (!roles.length) return inv.reply({ content: 'No self-assignable roles are configured.', ephemeral: true });
      if (ctx.has('interactions.components')) {
        const rows = [];
        for (let i = 0; i < roles.length; i += 5)
          rows.push(roles.slice(i, i + 5).map((r) => ({ type: 'button' as const, action: 'toggle', payload: r.roleId!, label: r.label, style: 'secondary' as const })));
        return inv.reply({ embeds: [{ title: ctx.config.panelTitle, color: COLOR_ROSE, description: roles.map((r) => `**${r.label}** ${r.description}`).join('\n') }], components: rows.slice(0, 5) });
      }
      await inv.reply({ content: `Self-assignable: ${roles.map((r) => r.label).join(', ')}. Use ${ctx.connection.commandPrefix}role <name>.` });
    },
    role: async (ctx, inv) => {
      const role = findSelfRole(ctx, str(inv, 'name') ?? '');
      if (!role) return inv.reply({ content: 'That role is not self-assignable.', ephemeral: true });
      try {
        await inv.reply({ content: await toggle(ctx, inv.actor.externalId, inv.actor.roleIds ?? [], role), ephemeral: true });
      } catch (error) {
        await inv.reply({ content: `Could not change the role: ${errorText(error)}`, ephemeral: true });
      }
    },
    temprole: async (ctx, inv) => {
      const member = inv.options.member;
      const roleOpt = inv.options.role;
      const roleId = roleOpt && typeof roleOpt === 'object' && 'externalId' in roleOpt ? roleOpt.externalId : typeof roleOpt === 'string' ? roleOpt : null;
      const duration = num(inv, 'duration');
      if (!isMember(member) || !roleId || !duration) return inv.reply({ content: 'Give a member, a role and a duration.', ephemeral: true });
      try {
        await ctx.platform.addRole(member.externalId, roleId, `Temporary role from ${displayName(inv.actor)}`);
        const until = new Date(ctx.now().getTime() + duration * 1000);
        await ctx.schedule.at(until, 'remove-role', { userId: member.externalId, roleId }, `temprole:${member.externalId}:${roleId}:${until.getTime()}`);
        await inv.reply({ content: `Gave ${displayName(member)} the role until ${until.toISOString()}.`, ephemeral: true });
      } catch (error) {
        await inv.reply({ content: `Could not give the role: ${errorText(error)}`, ephemeral: true });
      }
    },
  },
  components: {
    toggle: async (ctx, interaction) => {
      const role = ctx.config.selfRoles.find((r) => r.roleId === interaction.payload);
      if (!role) return interaction.reply({ content: 'That role is no longer self-assignable.', ephemeral: true });
      try {
        await interaction.reply({ content: await toggle(ctx, interaction.actor.externalId, interaction.actor.roleIds ?? [], role), ephemeral: true });
      } catch (error) {
        await interaction.reply({ content: `Could not change the role: ${errorText(error)}`, ephemeral: true });
      }
    },
  },
  jobs: {
    'remove-role': async (ctx, payload) => {
      const userId = String(payload.userId ?? '');
      const roleId = String(payload.roleId ?? '');
      if (userId && roleId) await ctx.platform.removeRole(userId, roleId, 'Temporary role expired');
    },
  },
};
