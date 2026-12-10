/**
 * Generates the module tables in README.md from the official manifests.
 *
 *   node scripts/manifest-table.ts          rewrite the generated block
 *   node scripts/manifest-table.ts --check  fail if README.md is out of date
 *
 * The block sits between `<!-- BEGIN GENERATED: modules -->` and
 * `<!-- END GENERATED: modules -->`. Edit manifests, not the table.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ModuleManifest } from '@nimauria/yui-sdk';
import { officialModules } from '../official/src/index.ts';

const PLATFORM: Record<string, string> = { discord: 'Discord', teamspeak: 'TeamSpeak', twitch: 'Twitch', youtube: 'YouTube' };
const code = (s: string) => `\`${s}\``;

function plan(m: ModuleManifest): string {
  if (m.essential) return 'Free (essential)';
  if (m.tier === 'free') return m.limits?.length ? 'Free (plan limits)' : 'Free';
  if (m.tier === 'pro') return 'Pro';
  return 'Free + Pro features';
}

function commands(m: ModuleManifest): string {
  if (!m.commands.length) return '—';
  return m.commands
    .map((c) => {
      const only = c.platforms && c.platforms.length < m.platforms.length ? ` (${c.platforms.map((p) => PLATFORM[p]).join(', ')} only)` : '';
      return `${code(c.name)}${only}`;
    })
    .join(', ');
}

function proDetail(m: ModuleManifest): string {
  const parts = [
    ...(m.entitlements ?? []).map((e) => `${code(e.feature)}: ${e.description}`),
    ...(m.limits ?? []).map((l) => `${code(l.field)} capped by ${code(l.limit)}`),
  ];
  return parts.length ? parts.join('<br>') : '—';
}

const modules = [...officialModules].map((m) => m.manifest).sort((a, b) => a.id.localeCompare(b.id));

const overview = [
  '| Module | ID | Platforms | Commands | Plan |',
  '| --- | --- | --- | --- | --- |',
  ...modules.map(
    (m) => `| **${m.name}** | ${code(m.id)} | ${m.platforms.map((p) => PLATFORM[p]).join(', ')} | ${commands(m)} | ${plan(m)} |`,
  ),
].join('\n');

const permissions = [
  '| ID | Version | Permissions | Events | Pro features and plan limits |',
  '| --- | --- | --- | --- | --- |',
  ...modules.map(
    (m) =>
      `| ${code(m.id)} | ${m.version} | ${m.permissions.map(code).join(', ') || '—'} | ${m.events.map(code).join(', ') || '—'} | ${proDetail(m)} |`,
  ),
].join('\n');

const block = `${overview}\n\n#### Permissions, events and plan features\n\n${permissions}`;

const readme = path.join(import.meta.dirname, '..', 'README.md');
const before = readFileSync(readme, 'utf8').replace(/\r\n/g, '\n');
const MARKER = /<!-- BEGIN GENERATED: modules -->\n[\s\S]*?<!-- END GENERATED: modules -->/;
if (!MARKER.test(before)) {
  console.error('README.md has no generated modules block.');
  process.exit(1);
}
const after = before.replace(MARKER, `<!-- BEGIN GENERATED: modules -->\n${block}\n<!-- END GENERATED: modules -->`);

if (process.argv.includes('--check')) {
  if (after !== before) {
    console.error('README.md module tables are out of date: run `corepack pnpm run readme:table`.');
    process.exit(1);
  }
  console.log('README.md module tables are up to date.');
} else {
  writeFileSync(readme, after);
  console.log(`README.md module tables regenerated (${modules.length} modules).`);
}
