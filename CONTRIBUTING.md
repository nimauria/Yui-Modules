# Contributing modules to Yui

Thank you for wanting to build for Yui. This repository is where modules are **proposed, reviewed and approved**.
Please read this whole page before opening a pull request. Module review is a security process as well as a code
review.

## How the process works

Yui is a hosted service operated only by Nimauria. Every module that runs on Yui runs on Nimauria's infrastructure,
next to other communities' data. Therefore:

- **Only reviewed and approved modules run.** Customers cannot upload code, and there is no way to run a module that
  has not been through this process.
- **A manifest is a declaration, not a sandbox.** The core enforces declared permissions, events, commands and plan
  features. Approved modules still run as trusted code, so reviewers must be able to understand and verify all of it.
- **Merging is not deploying.** Nimauria decides whether and when an approved module is deployed and enabled for
  communities, and may disable a module at any time.
- **Third-party code execution is deferred.** Running community-hosted or unreviewed code may be considered in the
  future. It is not planned for any particular release.

### 1. Propose

Open an issue in [Yui-Community](https://github.com/nimauria/Yui-Community/issues/new/choose) with the
**Feature request** template **before writing code**. Describe:

- what the module does and for whom;
- the platforms (Discord, TeamSpeak or both) and how it behaves on each;
- the permissions, events and commands it needs, and why;
- the personal data it stores, and for how long.

We will tell you whether the idea fits, whether an official module should do it instead, and what to watch out for.

### 2. Build

Follow the [module authoring guide](https://github.com/nimauria/Yui-SDK/blob/dev/docs/module-authoring.md). Put the
module in its own file under `official/src/` (one file per module, plus relative helpers if needed), export it from
`official/src/index.ts`, and add tests under `official/test/`.

Use your own vendor prefix for the module id (for example `example.polls`). The `yui.*` prefix is reserved for modules
maintained by Nimauria. If your module is adopted as an official module, we will agree the id with you.

### 3. Submit

Open a pull request against `dev` and fill in the review checklist in the template. CI must pass.

### 4. Review

A Nimauria maintainer reviews the code line by line against the checklist below. Expect questions and change
requests. Security-sensitive modules (moderation, anything that bans, deletes or changes roles) receive extra scrutiny
and may need several rounds.

### 5. Approval and release

Once approved and merged, the module becomes part of the official set and follows its release schedule. Nimauria
maintains approved modules from then on and may change them. Credit stays in the history and in the module's
`author` field.

## Rules enforced by CI

`corepack pnpm run verify:modules` ([`scripts/verify-modules.ts`](scripts/verify-modules.ts)) fails the build when:

| Rule | Why |
| --- | --- |
| A manifest has any `manifestProblems` (SDK validation). | Invalid manifests cannot be loaded or rendered in the dashboard. |
| Dependencies are missing, mismatched or cyclic. | The core must be able to order modules. |
| A command name is reserved (`help`, `link`) or already provided by another module. | Command names are shared per server. |
| A declared command or event has no handler, or `onTick` has no `tickIntervalSeconds`. | Declarations must match the code. |
| A source file imports anything except **type-only** imports from `@nimauria/yui-sdk` and relative files (`./…`). | Modules get every capability through their context. Runtime imports would bypass manifest enforcement. |
| A source file contains `eval(`, `new Function`, `Function(`, `process.env` / `.exit` / `.binding` / `.kill`, `globalThis`, dynamic `import(`, `require(` or `fetch(`. | No dynamic code, no environment access, no network. |

The rest of CI checks the module too:

- `corepack pnpm run check`: strict TypeScript.
- `corepack pnpm run lint`: ESLint with zero warnings.
- `corepack pnpm test`: all tests. Shared tests also check that every manifest is valid, that every declared command and
  event has a handler, and that defaults validate against their own schema.
- `corepack pnpm run readme:check`: the README module tables match the manifests. Run `corepack pnpm run readme:table`
  after changing a manifest.

Passing CI is necessary but **not sufficient**. The checks are pattern-based and are not a sandbox.

## What gets rejected

We will decline or ask you to change modules that:

- **obfuscate or hide behaviour**: encoded strings, indirect property access to get around the forbidden-construct
  checks, minified or generated code, or anything a reviewer cannot read;
- **declare more than they use**, or use more than they declare;
- **contact anything outside Yui**: tracking, telemetry, external APIs, webhooks or links that leak member data;
- **collect personal data without need**, such as message content, IP addresses or private messages. Data must be
  kept no longer than necessary, using storage TTLs;
- **take mass or destructive actions without safeguards**: bans, kicks, deletions or role changes triggered
  automatically without rate limits, explanations (`RuleTrace`) and staff visibility;
- **ping or spam by default**: mentions outside `allowedMentions`, `@everyone`, unsolicited private messages, posting
  in channels the community did not choose;
- **assume a platform**: calling Discord-only features on TeamSpeak without checking capabilities, or the reverse;
- **use unsafe defaults**: a newly enabled module must be harmless until configured;
- **duplicate an official module** or a core feature without a clear reason;
- **work around plans**: re-implementing Pro features in a Free module, or gating essential safety features (moderation,
  security) behind Pro;
- **impersonate** Discord, TeamSpeak, Nimauria or other services, or facilitate harassment, scams, evasion of
  platform rules, or anything against Discord's or TeamSpeak's terms;
- **include secrets, internal hostnames or addresses, or private implementation details** of the Yui core;
- come with no tests, or with tests that do not cover the decision logic.

## Licensing

Contributions are licensed under the repository's [MIT licence](LICENSE), and the module's manifest `license` field
should say `MIT`. Do not include code you do not have the right to contribute.

## Security

Never report vulnerabilities in issues or pull requests. See
[SECURITY.md in Yui-SDK](https://github.com/nimauria/Yui-SDK/blob/dev/SECURITY.md).

## Code of conduct

Participation is governed by the
[Code of Conduct](https://github.com/nimauria/Yui-Community/blob/dev/CODE_OF_CONDUCT.md).
