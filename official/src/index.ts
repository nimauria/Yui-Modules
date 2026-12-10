import type { YuiModule } from '@nimauria/yui-sdk';
import { announcementsModule } from './announcements.ts';
import { automodModule } from './automod.ts';
import { autoRepliesModule, countingModule, stickyModule } from './channels.ts';
import { chatControlModule } from './chat-control.ts';
import { reportsModule, suggestionsModule } from './community.ts';
import { customCommandsModule } from './custom-commands.ts';
import { funModule } from './fun.ts';
import { gamesModule } from './games.ts';
import { giveawaysModule } from './giveaways.ts';
import { levelingModule } from './leveling.ts';
import { loggingModule } from './logging.ts';
import { moderationModule } from './moderation.ts';
import { creatorAlertsModule } from './creator-alerts.ts';
import { promoModule } from './promo.ts';
import { quotesModule } from './quotes.ts';
import { rolesModule } from './roles.ts';
import { afkModule, birthdaysModule, economyModule } from './social.ts';
import { streamAlertsModule } from './stream-alerts.ts';
import { ticketsModule } from './tickets.ts';
import { utilitiesModule } from './utilities.ts';
import { voiceModule } from './voice.ts';
import { welcomeModule } from './welcome.ts';

export {
  afkModule,
  announcementsModule,
  automodModule,
  autoRepliesModule,
  birthdaysModule,
  chatControlModule,
  countingModule,
  customCommandsModule,
  economyModule,
  funModule,
  gamesModule,
  giveawaysModule,
  levelingModule,
  loggingModule,
  moderationModule,
  promoModule,
  creatorAlertsModule,
  quotesModule,
  reportsModule,
  rolesModule,
  stickyModule,
  streamAlertsModule,
  suggestionsModule,
  ticketsModule,
  utilitiesModule,
  voiceModule,
  welcomeModule,
};

/** All official modules, in no particular order (the core resolves dependencies). */
export const officialModules: readonly YuiModule<never>[] = [
  moderationModule,
  automodModule,
  welcomeModule,
  loggingModule,
  levelingModule,
  ticketsModule,
  rolesModule,
  customCommandsModule,
  announcementsModule,
  utilitiesModule,
  chatControlModule,
  streamAlertsModule,
  funModule,
  quotesModule,
  gamesModule,
  giveawaysModule,
  reportsModule,
  suggestionsModule,
  voiceModule,
  afkModule,
  birthdaysModule,
  economyModule,
  countingModule,
  stickyModule,
  autoRepliesModule,
  promoModule,
  creatorAlertsModule,
] as unknown as readonly YuiModule<never>[];
