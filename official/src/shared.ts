import type {
  CommandInvocation,
  Embed,
  MemberInfo,
  MemberRef,
  ModerationCase,
  ModuleManifest,
  StaffPermission,
} from '@nimauria/yui-sdk';

/** Shared manifest fields for official modules. */
export const OFFICIAL = {
  author: 'Nimauria',
  license: 'MIT',
  homepage: 'https://github.com/nimauria/Yui-Modules',
  compatibility: { sdk: '^0.1.0', yui: '>=0.1.0 <0.2.0' },
} as const satisfies Pick<
  ModuleManifest,
  'author' | 'license' | 'homepage' | 'compatibility'
>;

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
  const name = member.displayName ?? member.externalId;
  return isLiveChat(platform) ? `@${name.replace(/^@/, '')}` : name;
}

/** Live-stream chats: public text only, with badge-based staff. */
export function isLiveChat(platform: string): boolean {
  return platform === 'twitch' || platform === 'youtube';
}

export function isChatStaff(member: MemberRef): boolean {
  return (member.roleIds ?? []).some(
    (r) => r === 'broadcaster' || r === 'moderator',
  );
}

/** Staff permissions implied by live-chat badges, for message events (which carry no permission list). */
export function chatPermissions(member: MemberRef): readonly StaffPermission[] {
  if (member.roleIds?.includes('broadcaster'))
    return [
      'moderate',
      'kick',
      'ban',
      'manage_messages',
      'manage_roles',
      'manage_channels',
      'manage_server',
    ];
  return member.roleIds?.includes('moderator')
    ? ['moderate', 'ban', 'manage_messages']
    : [];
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
      ...(c.expiresAt
        ? [{ name: 'Expires', value: c.expiresAt, inline: true }]
        : []),
      { name: 'Reason', value: c.reason || '—' },
      ...(c.error ? [{ name: 'Problem', value: c.error }] : []),
    ],
    timestamp: c.createdAt,
  };
}

/*
 * Viewer-supplied text. Anything a viewer wrote (names included) is repeated
 * by Yui under the streamer's own name, so it must not become a mention, a
 * chat command, markup or a link.
 */

/** Something a chat client would turn into a link. */
const LINKISH =
  /:\/\/|^(?:www\.|mailto:)|[\p{L}\p{N}\p{M}_-]\.(?:\p{L}[\p{L}\p{M}]+|xn--)|(?:\d{1,3}\.){3}\d{1,3}/iu;
/** Leading punctuation, which chats and other bots read as a command. */
const LEADING_PUNCTUATION = /^(?:(?!_)[\s\p{P}$+=^|~])+/u;

function flattenViewerText(value: string | null | undefined): string {
  return (
    (value ?? '')
      .normalize('NFKC')
      .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
      // Invisible and direction-changing characters.
      .replace(/\p{Cf}+/gu, '')
      // Ideographic full stops work as dots in host names.
      .replace(/[。｡]/g, '.')
      .replace(/(\p{M}{3})\p{M}+/gu, '$1')
      // Replaced by a space, never removed: removal could join two halves into a link.
      .replace(/[<>[\](){}`|*~\\@]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(LEADING_PUNCTUATION, '')
  );
}

function clip(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
}

/** A viewer's message, safe to repeat: one line, no mentions or commands, links removed. */
export function safeViewerText(
  value: string | null | undefined,
  max = 200,
): string {
  const words = flattenViewerText(value)
    .split(' ')
    .map((word) => (LINKISH.test(word) ? '(link removed)' : word));
  return clip(words.join(' '), max);
}

/** A viewer's display name (or a reward title). Dots are spaced out so a name cannot be a link. */
export function safeViewerName(
  value: string | null | undefined,
  max = 50,
  fallback = 'someone',
): string {
  const name = flattenViewerText(value)
    .replace(/\.+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return name && !LINKISH.test(name) ? clip(name, max) : fallback;
}

export function errorText(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error)
    return String((error as Error).message);
  return 'Something went wrong.';
}
