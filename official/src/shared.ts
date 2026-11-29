import type {
  CommandInvocation,
  Embed,
  MemberInfo,
  MemberRef,
  ModerationCase,
  ModuleManifest,
} from '@nimauria/yui-sdk';

/** Shared manifest fields for official modules. */
export const OFFICIAL = {
  author: 'Nimauria',
  license: 'MIT',
  homepage: 'https://github.com/nimauria/Yui-Modules',
  compatibility: { sdk: '^0.1.0', yui: '>=0.1.0 <0.2.0' },
} as const satisfies Pick<ModuleManifest, 'author' | 'license' | 'homepage' | 'compatibility'>;

export const OFFICIAL_VERSION = '0.1.0';

/** Yui rose, from the reference artwork wordmark. */
export const COLOR_ROSE = 0xe38396;
export const COLOR_RASPBERRY = 0xbc526c;
export const COLOR_OK = 0x4fae8a;
export const COLOR_WARN = 0xd9a441;

export function isMember(value: unknown): value is MemberInfo {
  return !!value && typeof value === 'object' && 'externalId' in value;
}

export function mention(member: MemberRef, platform: string): string {
  if (platform === 'discord') return `<@${member.externalId}>`;
  return member.displayName ?? member.externalId;
}

export function displayName(member: MemberRef): string {
  return member.displayName ?? member.externalId;
}

export function str(inv: CommandInvocation, name: string): string | undefined {
  const v = inv.options[name];
  return typeof v === 'string' ? v : undefined;
}

export function num(inv: CommandInvocation, name: string): number | undefined {
  const v = inv.options[name];
  return typeof v === 'number' ? v : undefined;
}

export function caseEmbed(c: ModerationCase, title?: string): Embed {
  return {
    title: title ?? `Case #${c.number} · ${c.action}`,
    color: c.status === 'failed' ? COLOR_WARN : COLOR_RASPBERRY,
    fields: [
      { name: 'Member', value: c.subjectName ?? c.subjectId, inline: true },
      { name: 'Status', value: c.status, inline: true },
      ...(c.expiresAt ? [{ name: 'Expires', value: c.expiresAt, inline: true }] : []),
      { name: 'Reason', value: c.reason || '—' },
      ...(c.error ? [{ name: 'Problem', value: c.error }] : []),
    ],
    timestamp: c.createdAt,
  };
}

export function errorText(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) return String((error as Error).message);
  return 'Something went wrong.';
}
