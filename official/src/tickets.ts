import type { ModuleContext, YuiModule } from '@nimauria/yui-sdk';
import { COLOR_ROSE, displayName, errorText, OFFICIAL, OFFICIAL_VERSION, str } from './shared.ts';

export interface TicketsConfig {
  parentChannelId: string | null;
  staffRoleIds: string[];
  categories: string[];
  maxOpenPerMember: number;
  openMessage: string;
  mirrorMessages: boolean;
}

type Ctx = ModuleContext<TicketsConfig>;

async function open(ctx: Ctx, opener: Parameters<Ctx['tickets']['open']>[0]['opener'], subject: string, category: string | undefined) {
  const cfg = ctx.config;
  if (cfg.categories.length && category && !cfg.categories.includes(category))
    return { error: `Unknown category. Choose one of: ${cfg.categories.join(', ')}.` };
  if ((await ctx.tickets.openCount(opener.externalId)) >= cfg.maxOpenPerMember)
    return { error: `You already have ${cfg.maxOpenPerMember} open ticket(s). Please wait for staff to respond.` };
  let channelId: string | null = null;
  const usePrivateThread = ctx.connection.platform === 'discord' && cfg.parentChannelId && ctx.has('actions.channel.private-thread');
  const ticket = await ctx.tickets.open({ subject, opener, ...(category ? { category } : {}), channelId: null });
  if (usePrivateThread) {
    try {
      const thread = await ctx.platform.createPrivateThread(cfg.parentChannelId!, `ticket-${ticket.number}`, [opener.externalId]);
      channelId = thread.channelId;
      await ctx.tickets.attachChannel(ticket.id, channelId);
      await ctx.storage.set(`channel:${channelId}`, ticket.id);
      await ctx.platform.sendMessage(
        { channelId },
        {
          content: cfg.staffRoleIds.map((r) => `<@&${r}>`).join(' ') || undefined,
          allowedMentions: { roles: cfg.staffRoleIds, users: [opener.externalId] },
          embeds: [
            {
              title: `Ticket #${ticket.number}: ${subject}`,
              description: ctx.render(cfg.openMessage, { user: { display: `<@${opener.externalId}>`, name: displayName(opener) }, number: ticket.number }),
              color: COLOR_ROSE,
              url: ticket.url,
            },
          ],
          components: [[{ type: 'button', action: 'close', payload: ticket.id, label: 'Close ticket', style: 'danger' }]],
        },
      );
    } catch (error) {
      ctx.log.warn('Could not create the ticket thread; the ticket is available in the dashboard.', { error: errorText(error) });
    }
  }
  return { ticket, channelId };
}

export const ticketsModule: YuiModule<TicketsConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.tickets',
    name: 'Tickets',
    description: 'Support tickets from Discord (private threads) or TeamSpeak (text command), managed in the dashboard.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['discord', 'teamspeak'],
    permissions: ['core.tickets', 'core.storage', 'platform.message.send', 'platform.channel.manage'],
    events: ['message.create'],
    commands: [
      {
        name: 'ticket',
        description: 'Open a support ticket',
        options: [
          { name: 'subject', type: 'string', description: 'What do you need help with?', maxLength: 200, rest: true },
        ],
        cooldownSeconds: 30,
      },
      { name: 'close', description: 'Close this ticket', options: [{ name: 'reason', type: 'string', description: 'Reason', maxLength: 300, rest: true }] },
    ],
    config: {
      fields: {
        parentChannelId: { type: 'id', idKind: 'channel', label: 'Ticket channel (Discord)', description: 'Tickets open as private threads here.', default: null },
        staffRoleIds: { type: 'id-list', idKind: 'role', label: 'Staff roles to notify', default: [], maxItems: 10 },
        categories: { type: 'string-list', label: 'Categories', description: 'Assigned by staff in the dashboard.', default: [], maxItems: 25, maxLength: 40 },
        maxOpenPerMember: { type: 'integer', label: 'Open tickets per member', default: 2, min: 1, max: 20 },
        openMessage: { type: 'string', label: 'Opening message', default: 'Thanks {user}! Staff will be with you shortly.', template: true, multiline: true, maxLength: 1000 },
        mirrorMessages: { type: 'boolean', label: 'Copy thread messages to the dashboard', default: true },
      },
    },
    limits: [{ field: 'categories', limit: 'tickets.categories' }],
    tier: 'free',
  },
  commands: {
    ticket: async (ctx, inv) => {
      const subject = str(inv, 'subject')?.trim() || 'Support request';
      const result = await open(ctx, inv.actor, subject, undefined);
      if ('error' in result) return inv.reply({ content: result.error, ephemeral: true });
      const where = result.channelId ? `<#${result.channelId}>` : result.ticket.url;
      await inv.reply({ content: `Ticket #${result.ticket.number} opened: ${where}`, ephemeral: true });
    },
    close: async (ctx, inv) => {
      const ticket = inv.channel ? await ctx.tickets.findByChannel(inv.channel.externalId) : null;
      if (!ticket) return inv.reply({ content: 'Use this inside a ticket, or close tickets from the dashboard.', ephemeral: true });
      const isStaff = inv.actor.permissions.includes('moderate') || (inv.actor.roleIds ?? []).some((r) => ctx.config.staffRoleIds.includes(r));
      if (!isStaff && ticket.openerId !== inv.actor.externalId) return inv.reply({ content: 'Only staff or the person who opened it can close this ticket.', ephemeral: true });
      await ctx.tickets.close(ticket.id, inv.actor, str(inv, 'reason'));
      await inv.reply({ content: `Ticket #${ticket.number} closed. A transcript is kept in the dashboard.` });
    },
  },
  components: {
    close: async (ctx, interaction) => {
      const ticket = interaction.channel ? await ctx.tickets.findByChannel(interaction.channel.externalId) : null;
      if (!ticket || ticket.id !== interaction.payload) return interaction.reply({ content: 'Ticket not found.', ephemeral: true });
      const isStaff = interaction.actor.permissions.includes('moderate') || (interaction.actor.roleIds ?? []).some((r) => ctx.config.staffRoleIds.includes(r));
      if (!isStaff && ticket.openerId !== interaction.actor.externalId) return interaction.reply({ content: 'Only staff or the opener can close this ticket.', ephemeral: true });
      await ctx.tickets.close(ticket.id, interaction.actor);
      await interaction.reply({ content: `Ticket #${ticket.number} closed.` });
    },
  },
  events: {
    'message.create': async (ctx, e) => {
      if (!ctx.config.mirrorMessages || e.message.author.isBot || e.message.isDirect) return;
      const ticketId = await ctx.storage.get<string>(`channel:${e.message.channel.externalId}`);
      if (!ticketId) return;
      await ctx.tickets.addMessage(ticketId, e.message.author, e.message.content, e.message.attachments);
    },
  },
};
