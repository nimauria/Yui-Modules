/**
 * CI gate for module contributions:
 * 1. every module manifest is valid and dependencies resolve;
 * 2. module sources import nothing at runtime from outside this repository
 *    except type-only imports of @nimauria/yui-sdk (modules receive every
 *    capability through their context);
 * 3. no dynamic code: eval, Function, child_process, network or filesystem access.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { manifestProblems, resolveDependencies } from '@nimauria/yui-sdk';
import { officialModules } from '../official/src/index.ts';

const root = path.join(import.meta.dirname, '..', 'official', 'src');
const problems: string[] = [];

for (const m of officialModules)
  for (const p of manifestProblems(m.manifest)) problems.push(`${m.manifest.id}: ${p}`);
for (const p of resolveDependencies(officialModules.map((m) => m.manifest)).problems)
  problems.push(`${p.moduleId}: ${p.message}`);

// Command names are global per connection: only one enabled module can own a
// name, and `help` / `link` are reserved by the core.
const RESERVED_COMMANDS = new Set(['help', 'link']);
const commandOwners = new Map<string, string>();
for (const m of officialModules) {
  const id = m.manifest.id;
  for (const c of m.manifest.commands) {
    if (RESERVED_COMMANDS.has(c.name)) problems.push(`${id}: command "${c.name}" is reserved by the core.`);
    const owner = commandOwners.get(c.name);
    if (owner && owner !== id) problems.push(`${id}: command "${c.name}" is already provided by ${owner}.`);
    commandOwners.set(c.name, id);
    if (typeof m.commands?.[c.name] !== 'function') problems.push(`${id}: no handler for command "${c.name}".`);
  }
  for (const e of m.manifest.events)
    if (typeof m.events?.[e] !== 'function') problems.push(`${id}: no handler for event "${e}".`);
  if (m.onTick && !m.manifest.tickIntervalSeconds) problems.push(`${id}: onTick needs tickIntervalSeconds.`);
}

const FORBIDDEN = [
  /\beval\s*\(/,
  /\bnew\s+Function\b/,
  /\bFunction\s*\(/,
  /\bprocess\.(env|exit|binding|kill)\b/,
  /\bglobalThis\b/,
  /\bimport\s*\(/,
  /\brequire\s*\(/,
  /\bfetch\s*\(/,
];

for (const file of readdirSync(root).filter((f) => f.endsWith('.ts'))) {
  const source = readFileSync(path.join(root, file), 'utf8');
  for (const m of source.matchAll(/^\s*import\s+(type\s+)?[^;]*?from\s+'([^']+)'/gm)) {
    const typeOnly = Boolean(m[1]);
    const spec = m[2]!;
    if (spec.startsWith('./')) continue;
    if (spec === '@nimauria/yui-sdk' && typeOnly) continue;
    problems.push(`${file}: forbidden import "${spec}"${spec === '@nimauria/yui-sdk' ? ' (use import type)' : ''}.`);
  }
  for (const pattern of FORBIDDEN) if (pattern.test(source)) problems.push(`${file}: forbidden construct ${pattern}.`);
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`Verified ${officialModules.length} modules.`);
