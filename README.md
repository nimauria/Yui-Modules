# Yui-Modules

Official modules for **Yui — Yokoso System Assistant**, the community-management platform for Discord and TeamSpeak by
Nimauria. Community contributions are welcome through review (see [CONTRIBUTING.md](CONTRIBUTING.md)).

Each module is built on the public contracts in [Yui-SDK](https://github.com/nimauria/Yui-SDK). A module declares
what it needs (permissions, events, commands, settings) in its manifest, and the hosted Yui core runs it for every
community that enables it.

> **Status: in development (0.1).** Yui has not launched. These modules are implemented and tested against platform
> simulators and unit tests. They have not yet run on live Discord or TeamSpeak servers.

## How modules reach communities

- Yui is a **hosted service operated only by Nimauria**. Customers cannot self-host it and cannot upload code.
- **Only reviewed and approved modules run on Nimauria infrastructure.** This repository is where modules are proposed
  and reviewed. Merging a module here does not by itself deploy it. Nimauria decides when an approved module ships.
- **A manifest is a declaration, not a sandbox.** The core enforces declared permissions, events, commands and plan
  features, and reviewers make sure the code does nothing beyond them.
- Running third-party code from outside this review process is not supported. That may be considered in the future
  and is not planned for any particular release.

## Official modules

The tables below are generated from the manifests by `corepack pnpm run readme:table`. CI fails if they are out of
date. On Discord, commands are slash commands (`/warn`). On TeamSpeak they are text commands with the connection's
prefix, `!` by default (`!warn`).

<!-- BEGIN GENERATED: modules -->
| Module | ID | Platforms | Commands | Plan |
| --- | --- | --- | --- | --- |
| **Away status** | `yui.afk` | Discord, TeamSpeak, Twitch, YouTube | `afk` | Free |
| **Scheduled announcements** | `yui.announcements` | Discord, TeamSpeak, Twitch, YouTube | — | Free + Pro features |
| **Auto replies** | `yui.auto-replies` | Discord, TeamSpeak, Twitch, YouTube | — | Free |
| **Automod** | `yui.automod` | Discord, TeamSpeak, Twitch, YouTube | `permit` | Free (essential) |
| **Birthdays** | `yui.birthdays` | Discord, TeamSpeak | `birthday`, `forgetbirthday`, `birthdays` | Free |
| **Chat control** | `yui.chat-control` | Twitch, YouTube, Discord | `slow` (Twitch, YouTube only), `followers` (Twitch, YouTube only), `subonly` (Twitch, YouTube only), `emoteonly` (Twitch, YouTube only), `uniquechat` (Twitch, YouTube only), `shield` (Twitch, YouTube only), `lockdown` (Twitch, YouTube only), `normal` (Twitch, YouTube only), `nuke` (Twitch, YouTube only), `lockdown-all`, `unlock-all` | Free |
| **Counting channel** | `yui.counting` | Discord, TeamSpeak, Twitch, YouTube | `counting` | Free |
| **Creator alerts** | `yui.creator-alerts` | Discord, TeamSpeak, Twitch, YouTube | `share` | Free (plan limits) |
| **Custom commands** | `yui.custom-commands` | Discord, TeamSpeak, Twitch, YouTube | `tag` | Free (plan limits) |
| **Community points** | `yui.economy` | Discord, TeamSpeak, Twitch, YouTube | `daily`, `balance`, `pay`, `rich` | Free |
| **Fun commands** | `yui.fun` | Discord, TeamSpeak, Twitch, YouTube | `eightball`, `roll`, `flip`, `choose`, `rps`, `hug` | Free |
| **Chat games** | `yui.games` | Discord, TeamSpeak, Twitch, YouTube | `trivia`, `guessnumber`, `scores` | Free |
| **Giveaways** | `yui.giveaways` | Discord, TeamSpeak, Twitch, YouTube | `giveaway`, `enter`, `draw`, `reroll`, `cancelgiveaway` | Free |
| **Leveling** | `yui.leveling` | Discord, TeamSpeak, Twitch, YouTube | `rank`, `leaderboard`, `xp` | Free + Pro features |
| **Server logging** | `yui.logging` | Discord, TeamSpeak | — | Free |
| **Moderation** | `yui.moderation` | Discord, TeamSpeak, Twitch, YouTube | `warn`, `timeout`, `untimeout`, `kick` (Discord, TeamSpeak only), `ban`, `unban`, `case`, `history` | Free (essential) |
| **Promotion tools** | `yui.promo` | Discord, TeamSpeak, Twitch, YouTube | `socials`, `nextstream`, `so` | Free |
| **Quotes and counters** | `yui.quotes` | Discord, TeamSpeak, Twitch, YouTube | `quote`, `addquote`, `delquote`, `count`, `bump`, `resetcount` | Free |
| **Member reports** | `yui.reports` | Discord, TeamSpeak, Twitch, YouTube | `report` | Free |
| **Role management** | `yui.roles` | Discord, TeamSpeak | `roles`, `role`, `temprole` | Free (plan limits) |
| **Sticky messages** | `yui.sticky` | Discord | — | Free |
| **Stream alerts** | `yui.stream-alerts` | Twitch, YouTube | — | Free (plan limits) |
| **Suggestions** | `yui.suggestions` | Discord, TeamSpeak | `suggest`, `vote`, `suggestions`, `decide` | Free |
| **Tickets** | `yui.tickets` | Discord, TeamSpeak | `ticket`, `close` | Free (plan limits) |
| **Community utilities** | `yui.utilities` | Discord, TeamSpeak, Twitch, YouTube | `userinfo`, `poll` (Discord only), `remind` | Free |
| **Voice rooms** | `yui.voice` | Discord, TeamSpeak | — | Free |
| **Welcome & onboarding** | `yui.welcome` | Discord, TeamSpeak | `rules` | Free |

#### Permissions, events and plan features

| ID | Version | Permissions | Events | Pro features and plan limits |
| --- | --- | --- | --- | --- |
| `yui.afk` | 0.1.0 | `platform.message.send`, `core.storage` | `message.create` | — |
| `yui.announcements` | 0.1.0 | `platform.message.send`, `core.storage` | — | `announcements` capped by `automation.announcements` |
| `yui.auto-replies` | 0.1.0 | `platform.message.send` | `message.create` | — |
| `yui.automod` | 0.1.0 | `core.moderation`, `platform.message.send`, `platform.message.delete`, `core.storage` | `message.create`, `member.join` | — |
| `yui.birthdays` | 0.1.0 | `platform.message.send`, `core.storage` | — | — |
| `yui.chat-control` | 0.1.0 | `platform.chat.modes`, `platform.member.read`, `core.moderation`, `core.feed`, `core.connections`, `core.storage` | — | — |
| `yui.counting` | 0.1.0 | `platform.message.send`, `core.storage` | `message.create` | — |
| `yui.creator-alerts` | 0.1.0 | `core.connections`, `core.connections.mention`, `core.feeds`, `core.storage` | — | `sources` capped by `feeds.sources` |
| `yui.custom-commands` | 0.1.0 | `platform.message.send` | `message.create` | `commands` capped by `custom-commands.count` |
| `yui.economy` | 0.1.0 | `platform.message.send`, `core.storage` | — | — |
| `yui.fun` | 0.1.0 | `platform.message.send` | — | — |
| `yui.games` | 0.1.0 | `platform.message.send`, `core.storage`, `core.schedule` | `message.create` | — |
| `yui.giveaways` | 0.1.0 | `platform.message.send`, `core.storage`, `core.schedule`, `core.connections` | — | — |
| `yui.leveling` | 0.1.0 | `core.leveling`, `platform.message.send`, `platform.member.roles`, `platform.voice.read` | `message.create` | `leveling.multipliers`: Role-based XP multipliers.<br>`rewards` capped by `leveling.rewards` |
| `yui.logging` | 0.1.0 | `platform.message.send` | `member.join`, `member.leave`, `voice.state`, `message.delete` | — |
| `yui.moderation` | 0.1.0 | `core.moderation`, `platform.message.send`, `platform.member.read` | — | — |
| `yui.promo` | 0.1.0 | `platform.message.send`, `core.connections`, `core.connections.mention`, `core.storage` | `stream.event`, `message.create` | — |
| `yui.quotes` | 0.1.0 | `platform.message.send`, `core.storage` | — | — |
| `yui.reports` | 0.1.0 | `platform.message.send`, `core.connections` | — | — |
| `yui.roles` | 0.1.0 | `platform.member.roles`, `platform.message.send`, `core.schedule` | — | `selfRoles` capped by `roles.self-assignable` |
| `yui.sticky` | 0.1.0 | `platform.message.send`, `platform.message.delete`, `core.storage` | `message.create` | — |
| `yui.stream-alerts` | 0.1.0 | `platform.message.send`, `platform.chat.modes`, `core.connections`, `core.storage`, `core.schedule` | `stream.event` | `rules` capped by `automation.alert-rules` |
| `yui.suggestions` | 0.1.0 | `platform.message.send`, `core.storage` | — | — |
| `yui.tickets` | 0.1.0 | `core.tickets`, `core.storage`, `platform.message.send`, `platform.channel.manage` | `message.create` | `categories` capped by `tickets.categories` |
| `yui.utilities` | 0.1.0 | `platform.message.send`, `platform.member.read`, `core.storage`, `core.schedule` | — | — |
| `yui.voice` | 0.1.0 | `platform.channel.manage`, `platform.member.move`, `platform.member.read`, `platform.structure.read`, `platform.voice.read`, `core.storage` | `voice.state` | — |
| `yui.welcome` | 0.1.0 | `platform.message.send`, `platform.member.roles` | `member.join`, `member.leave` | — |
<!-- END GENERATED: modules -->

**Plans.** _Essential_ modules (moderation and automod) are part of every plan, including Free. Pro-only settings can
be changed only while a workspace has Pro. After a downgrade they are kept but inactive, and the module runs with their
defaults. List settings capped by a plan limit keep all stored items, and only the first _limit_ items are active.
Plans are enforced by the hosted core, not by module code. Pricing has not been announced yet.

User documentation for each module, including settings and examples, is in
[Yui-Docs](https://github.com/nimauria/Yui-Docs/tree/dev/modules).

## Repository layout

```text
official/
  src/            one file per module, plus shared.ts (helpers shared by official modules)
  test/           Vitest tests
scripts/
  verify-modules.ts   CI gate: manifests, handlers, imports, forbidden constructs
  manifest-table.ts   regenerates the tables above
```

## Development

The SDK is linked from a sibling checkout (`"@nimauria/yui-sdk": "link:../Yui-SDK/packages/sdk"`), so clone both
repositories into the same directory:

```sh
git clone https://github.com/nimauria/Yui-SDK.git
git clone https://github.com/nimauria/Yui-Modules.git
cd Yui-Modules
corepack pnpm install --frozen-lockfile
corepack pnpm run check            # TypeScript
corepack pnpm run lint             # ESLint
corepack pnpm test                 # Vitest
corepack pnpm run verify:modules   # module rules (see CONTRIBUTING.md)
corepack pnpm run readme:check     # README tables match the manifests
```

Requirements: Node.js 24 or later and pnpm through Corepack.

## Licence

MIT. See [LICENSE](LICENSE).
