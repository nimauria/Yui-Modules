import type { YuiModule } from '@nimauria/yui-sdk';
import { announcementsModule } from './announcements.ts';
import { automodModule } from './automod.ts';
import { customCommandsModule } from './custom-commands.ts';
import { levelingModule } from './leveling.ts';
import { loggingModule } from './logging.ts';
import { moderationModule } from './moderation.ts';
import { rolesModule } from './roles.ts';
import { ticketsModule } from './tickets.ts';
import { utilitiesModule } from './utilities.ts';
import { welcomeModule } from './welcome.ts';

export {
  announcementsModule,
  automodModule,
  customCommandsModule,
  levelingModule,
  loggingModule,
  moderationModule,
  rolesModule,
  ticketsModule,
  utilitiesModule,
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
] as unknown as readonly YuiModule<never>[];
