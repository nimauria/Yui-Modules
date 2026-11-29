<!--
Thank you for contributing! Read CONTRIBUTING.md first. New modules need an approved proposal
(feature request in Yui-Community) before review. Never report security vulnerabilities in a pull request.
-->

## What and why

<!-- What does this change or add? Link the proposal / issue. -->

## Module(s)

- Module id(s) and version(s):
- Platforms: <!-- Discord / TeamSpeak / both -->
- New or changed permissions, events or commands (and why each is needed):
- Personal data stored (what, where, TTL):

## Author checklist

- [ ] `corepack pnpm run check`, `lint`, `test`, `verify:modules` and `readme:check` pass locally
- [ ] Manifest `version` bumped if behaviour or settings changed ([versioning](https://github.com/nimauria/Yui-SDK/blob/dev/docs/versioning.md))
- [ ] README tables regenerated (`corepack pnpm run readme:table`) if a manifest changed
- [ ] Tests cover the decision logic (rules, thresholds, permission checks)
- [ ] User-facing documentation in Yui-Docs updated or an issue opened for it

## Review checklist (for reviewers)

**Declarations**
- [ ] Every permission, event and command in the manifest is used, and nothing is used that is not declared
- [ ] Commands that act on others set `requires`; component handlers re-check permissions
- [ ] Pro features use `entitlement` keys / `limits`; essential safety features are not gated

**Code**
- [ ] Only type-only SDK imports and relative imports; no obfuscation or indirect access to globals
- [ ] No network, file system, environment or dynamic code (beyond what CI pattern-checks)
- [ ] Capabilities checked (`ctx.has`) instead of assuming a platform; sensible on both platforms or `platforms` narrowed
- [ ] Errors are caught where expected; user-facing messages are clear and leak no internal details

**Safety**
- [ ] Safe defaults: harmless when newly enabled
- [ ] Automated actions use `ctx.moderation.act` with a `RuleTrace`, rate limits and a safeguard against mass action
- [ ] Mentions only via `allowedMentions`; no `@everyone`; no unsolicited private messages
- [ ] Scheduled jobs and tick work are idempotent (`claim`, idempotency keys)

**Data**
- [ ] Minimal personal data; storage keys use TTLs where possible; no message content kept without need
- [ ] No secrets, internal hostnames/addresses or private implementation details
