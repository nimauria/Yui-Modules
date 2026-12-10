import type {
  CommandInvocation,
  EventOf,
  MemberRef,
  ModerationAction,
  ModuleContext,
  RuleTrace,
  YuiModule,
} from '@nimauria/yui-sdk';
import {
  COLOR_WARN,
  displayName,
  errorText,
  isChatStaff,
  isLiveChat,
  isMember,
  num,
  OFFICIAL,
  OFFICIAL_VERSION,
  safeViewerName,
} from './shared.ts';

/**
 * Deterministic automatic moderation. Every rule is a plain threshold
 * check; every action records which rule fired, the threshold and what was
 * observed. A per-community safeguard stops automated punishments (but not
 * message deletion or alerts) when too many fire in a short period, so a
 * misconfigured rule cannot mass-punish a community.
 */
export interface AutomodConfig {
  enabled: boolean;
  exemptRoleIds: string[];
  exemptChannelIds: string[];
  alertChannelId: string | null;
  spamEnabled: boolean;
  spamMessages: number;
  spamWindow: number;
  duplicateEnabled: boolean;
  duplicateCount: number;
  duplicateWindow: number;
  mentionEnabled: boolean;
  mentionLimit: number;
  wordsEnabled: boolean;
  words: string[];
  linksMode: string;
  allowedDomains: string[];
  blockedDomains: string[];
  blockInvites: boolean;
  permitSeconds: number;
  capsEnabled: boolean;
  capsMinLetters: number;
  capsPercent: number;
  symbolsEnabled: boolean;
  symbolsMinLength: number;
  symbolsPercent: number;
  repeatedEnabled: boolean;
  repeatedLimit: number;
  lengthEnabled: boolean;
  maxLength: number;
  stylePunish: boolean;
  action: string;
  timeoutDuration: number;
  raidEnabled: boolean;
  raidJoins: number;
  raidWindow: number;
  safeguardLimit: number;
  safeguardWindow: number;
}

type Ctx = ModuleContext<AutomodConfig>;

/**
 * Known phishing / scam hosts that impersonate Discord and Steam. A small
 * seed list only; communities add their own in `blockedDomains`.
 */
export const BUILTIN_SCAM_DOMAINS = [
  'discord-nitro.gift',
  'discordnitro.gift',
  'dlscord.gift',
  'discordgift.site',
  'discord-airdrop.com',
  'steamcommunity-trade.com',
  'steamcomminuty.com',
  'stearncommunity.com',
];

const LOOKALIKE_TARGETS = [
  'discord.com',
  'discord.gg',
  'discordapp.com',
  'steamcommunity.com',
  'steampowered.com',
];

function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [
    i,
    ...Array<number>(b.length).fill(0),
  ]);
  for (let j = 1; j <= b.length; j++) dp[0]![j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i]![j] = Math.min(
        dp[i - 1]![j]! + 1,
        dp[i]![j - 1]! + 1,
        dp[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
  return dp[a.length]![b.length]!;
}

function linkHost(link: string): string | null {
  try {
    return new URL(
      /^https?:\/\//i.test(link) ? link : `https://${link}`,
    ).hostname
      .toLowerCase()
      .replace(/^www\./, '');
  } catch {
    return null;
  }
}

function hostMatches(host: string, domain: string): boolean {
  const d = domain
    .toLowerCase()
    .replace(/^\*\./, '')
    .replace(/^www\./, '');
  return host === d || host.endsWith(`.${d}`);
}

/** Hosts one or two edits away from a frequently impersonated domain. */
export function isLookalike(host: string): string | null {
  for (const target of LOOKALIKE_TARGETS) {
    if (hostMatches(host, target)) return null;
    const base = host.split('.').slice(-2).join('.');
    const d = editDistance(base, target);
    if (d > 0 && d <= 2) return target;
  }
  return null;
}

function normalise(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u200B-\u200F\u2060\uFEFF]/g, '')
    .replace(
      /[0134578@$]/g,
      (c) =>
        ({
          '0': 'o',
          '1': 'i',
          '3': 'e',
          '4': 'a',
          '5': 's',
          '7': 't',
          '8': 'b',
          '@': 'a',
          $: 's',
        })[c]!,
    )
    .replace(/\s+/g, ' ')
    .trim();
}

const LINK =
  /\bhttps?:\/\/[^\s<>()]+|\b(?:discord\.gg|discord(?:app)?\.com\/invite)\/[A-Za-z0-9-]+/gi;
/** Viewers in live chats post links without a scheme (`example.com/x`). Common link endings only, to avoid matching ordinary punctuation. */
const BARE_LINK =
  /(?<![@\w.-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|net|org|gg|io|tv|ly|co|uk|me|app|dev|xyz|shop|site|online|store|link|live|gift|click|ru|info|biz)(?![\w-])(?:\/[^\s<>()]*)?/gi;
const INVITE = /\b(?:discord\.gg|discord(?:app)?\.com\/invite)\/[A-Za-z0-9-]+/i;

export interface Violation {
  trace: RuleTrace;
  /** Whether the message should be removed. */
  deleteMessage: boolean;
  /** Whether the configured punishment applies (false: delete/alert only). */
  punish: boolean;
}

/** Discord emoji, mention and timestamp markup, which the writer did not type as text. */
const MARKUP =
  /<a?:\w{1,32}:\d{1,24}>|<(?:@[!&]?|#)\d{1,24}>|<t:-?\d{1,16}(?::\w)?>/g;

/** Longest run of one repeated character (ignoring case; spaces do not count). */
function longestRun(text: string): { length: number; character: string } {
  let best = { length: 0, character: '' };
  let previous = '';
  let length = 0;
  for (const raw of text) {
    const c = raw.toLowerCase();
    length = c === previous ? length + 1 : 1;
    previous = c;
    if (length > best.length && !/\s/.test(c)) best = { length, character: c };
  }
  return best;
}

/**
 * Presentation rules: length, repeated characters, capitals and symbols.
 * Links and platform markup are left out of the character counts (link rules
 * judge links).
 */
function evaluateStyle(
  config: AutomodConfig,
  content: string,
  bareLinks: boolean,
): Violation | null {
  const violation = (trace: RuleTrace): Violation => ({
    deleteMessage: true,
    punish: config.stylePunish,
    trace,
  });
  if (config.lengthEnabled) {
    const length = Array.from(content).length;
    if (length > config.maxLength)
      return violation({
        ruleId: 'length',
        ruleType: 'message-too-long',
        explanation: `Message was ${length} characters long; the limit is ${config.maxLength}.`,
        threshold: config.maxLength,
        observed: length,
      });
  }
  if (!config.repeatedEnabled && !config.capsEnabled && !config.symbolsEnabled)
    return null;
  let text = content.replace(MARKUP, ' ').replace(LINK, ' ');
  if (bareLinks) text = text.replace(BARE_LINK, ' ');
  if (config.repeatedEnabled) {
    const run = longestRun(text);
    if (run.length > config.repeatedLimit)
      return violation({
        ruleId: 'characters.repeated',
        ruleType: 'repeated-characters',
        explanation: `A character was repeated ${run.length} times in a row; the limit is ${config.repeatedLimit}.`,
        threshold: config.repeatedLimit,
        observed: run.length,
        matched: run.character,
      });
  }
  if (config.capsEnabled) {
    const upper = text.match(/\p{Lu}/gu)?.length ?? 0;
    const cased = upper + (text.match(/\p{Ll}/gu)?.length ?? 0);
    const percent = cased ? Math.floor((upper * 100) / cased) : 0;
    if (cased >= config.capsMinLetters && percent > config.capsPercent)
      return violation({
        ruleId: 'capitals',
        ruleType: 'excessive-capitals',
        explanation: `${percent}% of the letters were capitals; the limit is ${config.capsPercent}%.`,
        threshold: config.capsPercent,
        observed: percent,
      });
  }
  if (config.symbolsEnabled) {
    const visible = Array.from(text.replace(/[\s\p{M}\p{Cf}]+/gu, ''));
    const symbols = visible.filter((c) => /[\p{P}\p{S}]/u.test(c)).length;
    const percent = visible.length
      ? Math.floor((symbols * 100) / visible.length)
      : 0;
    if (
      visible.length >= config.symbolsMinLength &&
      percent > config.symbolsPercent
    )
      return violation({
        ruleId: 'symbols',
        ruleType: 'excessive-symbols',
        explanation: `${percent}% of the message was symbols; the limit is ${config.symbolsPercent}%.`,
        threshold: config.symbolsPercent,
        observed: percent,
      });
  }
  return null;
}

/** Pure rule evaluation for one message (counters supplied by the caller). */
export function evaluateMessage(
  config: AutomodConfig,
  content: string,
  mentions: { users: number; roles: number; everyone: boolean },
  counters: { recent: number; duplicates: number },
  options: { bareLinks?: boolean; linksPermitted?: boolean } = {},
): Violation | null {
  if (config.mentionEnabled) {
    const total =
      mentions.users +
      mentions.roles +
      (mentions.everyone ? config.mentionLimit : 0);
    if (total > config.mentionLimit)
      return {
        deleteMessage: true,
        punish: true,
        trace: {
          ruleId: 'mentions',
          ruleType: 'mention-spam',
          explanation: `Message mentioned ${total} members/roles; the limit is ${config.mentionLimit}.`,
          threshold: config.mentionLimit,
          observed: total,
        },
      };
  }
  const links = [...content.matchAll(LINK)].map((m) => m[0]);
  if (options.bareLinks)
    links.push(
      ...[...content.replace(LINK, ' ').matchAll(BARE_LINK)].map((m) => m[0]),
    );
  for (const link of links) {
    const host = linkHost(link);
    if (!host) continue;
    const scam = [...BUILTIN_SCAM_DOMAINS, ...config.blockedDomains].find((d) =>
      hostMatches(host, d),
    );
    if (scam)
      return {
        deleteMessage: true,
        punish: true,
        trace: {
          ruleId: 'links.blocked',
          ruleType: 'malicious-link',
          explanation: `Link to blocked domain ${scam}.`,
          matched: host,
        },
      };
    const lookalike = isLookalike(host);
    if (lookalike)
      return {
        deleteMessage: true,
        punish: true,
        trace: {
          ruleId: 'links.lookalike',
          ruleType: 'phishing',
          explanation: `Link host ${host} imitates ${lookalike}.`,
          matched: host,
        },
      };
    // A permit lifts the "no links here" rules only. Blocked, scam and phishing links were judged above.
    if (options.linksPermitted) continue;
    if (config.blockInvites && INVITE.test(link))
      return {
        deleteMessage: true,
        punish: false,
        trace: {
          ruleId: 'links.invite',
          ruleType: 'invite-link',
          explanation: 'Invite links to other servers are not allowed here.',
          matched: host,
        },
      };
    if (
      config.linksMode === 'allowlist' &&
      !config.allowedDomains.some((d) => hostMatches(host, d))
    )
      return {
        deleteMessage: true,
        punish: false,
        trace: {
          ruleId: 'links.allowlist',
          ruleType: 'link-not-allowed',
          explanation: `Links to ${host} are not on the allowed list.`,
          matched: host,
        },
      };
  }
  if (config.wordsEnabled && config.words.length) {
    const text = ` ${normalise(content)} `;
    const word = config.words.find((w) => {
      const n = normalise(w);
      return (
        n &&
        (n.includes(' ')
          ? text.includes(n)
          : new RegExp(
              `[^a-z0-9]${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^a-z0-9]`,
            ).test(text))
      );
    });
    if (word)
      return {
        deleteMessage: true,
        punish: true,
        trace: {
          ruleId: 'words',
          ruleType: 'prohibited-word',
          explanation: 'Message contained a prohibited term.',
          matched: word,
        },
      };
  }
  if (config.duplicateEnabled && counters.duplicates >= config.duplicateCount)
    return {
      deleteMessage: true,
      punish: true,
      trace: {
        ruleId: 'duplicates',
        ruleType: 'repeated-message',
        explanation: `Same message sent ${counters.duplicates} times within ${config.duplicateWindow}s.`,
        threshold: config.duplicateCount,
        observed: counters.duplicates,
        windowSeconds: config.duplicateWindow,
      },
    };
  if (config.spamEnabled && counters.recent > config.spamMessages)
    return {
      deleteMessage: false,
      punish: true,
      trace: {
        ruleId: 'spam',
        ruleType: 'message-flood',
        explanation: `${counters.recent} messages within ${config.spamWindow}s; the limit is ${config.spamMessages}.`,
        threshold: config.spamMessages,
        observed: counters.recent,
        windowSeconds: config.spamWindow,
      },
    };
  // Last, so that a milder presentation rule never hides a more serious one.
  return evaluateStyle(config, content, !!options.bareLinks);
}

const PERMIT_MAX_SECONDS = 600;
/** Rules a permit lifts. */
const PERMITTABLE = ['links.allowlist', 'links.invite'];

/** Storage keys exclude `+` and `=`, which TeamSpeak identities contain. */
function permitKey(ctx: Ctx, userId: string): string {
  return `permit:${ctx.connection.id}:${userId.replace(/\+/g, '.').replace(/=/g, ':')}`;
}

async function permit(ctx: Ctx, inv: CommandInvocation) {
  const target = inv.options.member;
  if (!isMember(target))
    return inv.reply({ content: 'Member not found.', ephemeral: true });
  const seconds = Math.min(
    Math.max(num(inv, 'seconds') ?? ctx.config.permitSeconds, 10),
    PERMIT_MAX_SECONDS,
  );
  await ctx.storage.set(
    permitKey(ctx, target.externalId),
    { by: inv.actor.externalId },
    { ttlSeconds: seconds },
  );
  const name = safeViewerName(displayName(target));
  const who = isLiveChat(ctx.connection.platform) ? `@${name}` : name;
  await inv.reply({
    content: `${who} may post links for ${seconds} seconds. Scam and blocked links are still removed.`,
    ephemeral: true,
  });
}

async function alert(ctx: Ctx, text: string) {
  if (!ctx.config.alertChannelId) return;
  try {
    await ctx.platform.sendMessage(
      { channelId: ctx.config.alertChannelId },
      { embeds: [{ title: 'Automod', description: text, color: COLOR_WARN }] },
    );
  } catch (error) {
    ctx.log.warn('Automod alert failed.', { error: errorText(error) });
  }
}

function exempt(
  ctx: Ctx,
  member: MemberRef,
  channelId: string | null,
): boolean {
  if (member.isBot) return true;
  if (isLiveChat(ctx.connection.platform) && isChatStaff(member)) return true;
  if (channelId && ctx.config.exemptChannelIds.includes(channelId)) return true;
  return (member.roleIds ?? []).some((r) =>
    ctx.config.exemptRoleIds.includes(r),
  );
}

async function onMessage(ctx: Ctx, event: EventOf<'message.create'>) {
  const cfg = ctx.config;
  const msg = event.message;
  if (
    !cfg.enabled ||
    msg.isDirect ||
    exempt(ctx, msg.author, msg.channel.externalId)
  )
    return;
  const userKey = msg.author.externalId;
  const counters = {
    recent: cfg.spamEnabled
      ? ctx.counters.hit(`spam:${userKey}`, cfg.spamWindow)
      : 0,
    duplicates:
      cfg.duplicateEnabled && msg.content.trim().length >= 3
        ? ctx.counters.repeat(
            `dup:${userKey}`,
            normalise(msg.content),
            cfg.duplicateWindow,
          )
        : 0,
  };
  const bareLinks = isLiveChat(ctx.connection.platform);
  let violation = evaluateMessage(cfg, msg.content, msg.mentions, counters, {
    bareLinks,
  });
  // Permits are only looked up when one could change the outcome.
  if (
    violation &&
    PERMITTABLE.includes(violation.trace.ruleId) &&
    (await ctx.storage.get(permitKey(ctx, userKey)))
  )
    violation = evaluateMessage(cfg, msg.content, msg.mentions, counters, {
      bareLinks,
      linksPermitted: true,
    });
  if (!violation) return;

  if (
    violation.deleteMessage &&
    msg.externalId &&
    ctx.has('actions.message.delete')
  ) {
    try {
      await ctx.moderation.act({
        action: 'delete_message',
        subject: msg.author,
        reason: violation.trace.explanation,
        rule: violation.trace,
        message: {
          channelId: msg.channel.externalId,
          messageId: msg.externalId,
        },
        evidence: [{ kind: 'message', value: msg.content.slice(0, 1000) }],
      });
    } catch (error) {
      ctx.log.warn('Automod could not delete a message.', {
        error: errorText(error),
      });
    }
  }
  if (!violation.punish || cfg.action === 'none') {
    if (!violation.deleteMessage)
      await alert(
        ctx,
        `${msg.author.displayName ?? userKey}: ${violation.trace.explanation}`,
      );
    return;
  }
  // Safeguard against mass punishment.
  const recentActions = ctx.counters.hit('safeguard', cfg.safeguardWindow);
  if (recentActions > cfg.safeguardLimit) {
    if (recentActions === cfg.safeguardLimit + 1)
      await alert(
        ctx,
        `Safeguard engaged: more than ${cfg.safeguardLimit} automated punishments within ${cfg.safeguardWindow}s. Further automated punishments are paused for this window; messages are still removed. Review the rules.`,
      );
    return;
  }
  // Avoid punishing the same member repeatedly for one burst.
  if (ctx.counters.hit(`punished:${userKey}`, 60) > 1) return;
  const chosen = (
    ['warn', 'timeout', 'kick', 'ban'].includes(cfg.action)
      ? cfg.action
      : 'warn'
  ) as ModerationAction;
  // Live chats have no kick; a timeout is the nearest equivalent.
  const action =
    chosen === 'kick' && !ctx.has('actions.member.kick') ? 'timeout' : chosen;
  try {
    await ctx.moderation.act({
      action,
      subject: msg.author,
      reason: `Automod: ${violation.trace.explanation}`,
      rule: violation.trace,
      ...(action === 'timeout' ? { durationSeconds: cfg.timeoutDuration } : {}),
      evidence: [{ kind: 'message', value: msg.content.slice(0, 1000) }],
    });
  } catch (error) {
    await alert(
      ctx,
      `Could not ${action} ${msg.author.displayName ?? userKey}: ${errorText(error)}`,
    );
  }
}

async function onJoin(ctx: Ctx, event: EventOf<'member.join'>) {
  const cfg = ctx.config;
  if (!cfg.enabled || !cfg.raidEnabled || event.member.isBot) return;
  const joins = ctx.counters.hit('raid:joins', cfg.raidWindow);
  // Alert once when the threshold is crossed. No automatic mass action.
  if (joins === cfg.raidJoins + 1) {
    await alert(
      ctx,
      `Possible raid: ${joins} members joined within ${cfg.raidWindow}s (threshold ${cfg.raidJoins}). Consider enabling verification or slow mode. No automatic action was taken.`,
    );
    ctx.log.warn('Raid threshold crossed.', { joins, window: cfg.raidWindow });
  }
}

export const automodModule: YuiModule<AutomodConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.automod',
    name: 'Automod',
    description:
      'Deterministic protection against spam, floods, mention spam, prohibited words, malicious links, phishing and raids.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['discord', 'teamspeak', 'twitch', 'youtube'],
    permissions: [
      'core.moderation',
      'platform.message.send',
      'platform.message.delete',
      'core.storage',
    ],
    events: ['message.create', 'member.join'],
    commands: [
      {
        name: 'permit',
        description: 'Let one member post links for a short time',
        requires: 'moderate',
        options: [
          {
            name: 'member',
            type: 'user',
            description: 'Member',
            required: true,
          },
          {
            name: 'seconds',
            type: 'integer',
            description: 'How long, in seconds',
            min: 10,
            max: PERMIT_MAX_SECONDS,
          },
        ],
      },
    ],
    config: {
      fields: {
        enabled: { type: 'boolean', label: 'Enabled', default: true },
        exemptRoleIds: {
          type: 'id-list',
          idKind: 'role',
          label: 'Exempt roles / groups',
          default: [],
          maxItems: 50,
        },
        exemptChannelIds: {
          type: 'id-list',
          idKind: 'channel',
          label: 'Exempt channels',
          default: [],
          maxItems: 100,
        },
        alertChannelId: {
          type: 'id',
          idKind: 'channel',
          label: 'Alert channel',
          default: null,
        },
        spamEnabled: {
          type: 'boolean',
          label: 'Message flood protection',
          default: true,
        },
        spamMessages: {
          type: 'integer',
          label: 'Messages allowed',
          default: 6,
          min: 2,
          max: 50,
        },
        spamWindow: {
          type: 'duration',
          label: 'Within',
          default: 5,
          min: 2,
          max: 120,
        },
        duplicateEnabled: {
          type: 'boolean',
          label: 'Repeated message protection',
          default: true,
        },
        duplicateCount: {
          type: 'integer',
          label: 'Repeats allowed',
          default: 3,
          min: 2,
          max: 20,
        },
        duplicateWindow: {
          type: 'duration',
          label: 'Within',
          default: 30,
          min: 5,
          max: 600,
        },
        mentionEnabled: {
          type: 'boolean',
          label: 'Mention spam protection',
          default: true,
        },
        mentionLimit: {
          type: 'integer',
          label: 'Mentions per message',
          default: 5,
          min: 1,
          max: 50,
        },
        wordsEnabled: {
          type: 'boolean',
          label: 'Prohibited words',
          default: false,
        },
        words: {
          type: 'string-list',
          label: 'Prohibited words and phrases',
          default: [],
          maxItems: 500,
          maxLength: 100,
        },
        linksMode: {
          type: 'string',
          label: 'Links',
          default: 'allow',
          enum: ['allow', 'allowlist'],
          description: 'allowlist: only links to allowed domains.',
        },
        allowedDomains: {
          type: 'string-list',
          label: 'Allowed domains',
          default: [],
          maxItems: 200,
        },
        blockedDomains: {
          type: 'string-list',
          label: 'Blocked domains',
          default: [],
          maxItems: 500,
        },
        blockInvites: {
          type: 'boolean',
          label: 'Block invite links',
          default: false,
        },
        permitSeconds: {
          type: 'duration',
          label: 'Default link permit length',
          description:
            'Used by the permit command. A permit never allows scam, phishing or blocked links.',
          default: 60,
          min: 10,
          max: PERMIT_MAX_SECONDS,
        },
        capsEnabled: {
          type: 'boolean',
          label: 'Excessive capitals',
          default: false,
        },
        capsMinLetters: {
          type: 'integer',
          label: 'Only messages with at least this many letters',
          default: 12,
          min: 5,
          max: 500,
        },
        capsPercent: {
          type: 'integer',
          label: 'Capitals allowed (%)',
          default: 75,
          min: 30,
          max: 99,
        },
        symbolsEnabled: {
          type: 'boolean',
          label: 'Excessive symbols',
          description: 'Counts punctuation, symbols and emoji.',
          default: false,
        },
        symbolsMinLength: {
          type: 'integer',
          label: 'Only messages with at least this many characters',
          default: 12,
          min: 5,
          max: 500,
        },
        symbolsPercent: {
          type: 'integer',
          label: 'Symbols allowed (%)',
          default: 60,
          min: 20,
          max: 99,
        },
        repeatedEnabled: {
          type: 'boolean',
          label: 'Repeated characters',
          default: false,
        },
        repeatedLimit: {
          type: 'integer',
          label: 'Same character in a row allowed',
          default: 15,
          min: 3,
          max: 500,
        },
        lengthEnabled: {
          type: 'boolean',
          label: 'Maximum message length',
          default: false,
        },
        maxLength: {
          type: 'integer',
          label: 'Characters allowed',
          default: 400,
          min: 20,
          max: 4000,
        },
        stylePunish: {
          type: 'boolean',
          label: 'Also punish for these',
          description: 'Off: matching messages are only removed.',
          default: false,
        },
        action: {
          type: 'string',
          label: 'Punishment',
          default: 'timeout',
          enum: ['none', 'warn', 'timeout', 'kick', 'ban'],
        },
        timeoutDuration: {
          type: 'duration',
          label: 'Timeout length',
          default: 600,
          min: 60,
          max: 28 * 86400,
        },
        raidEnabled: {
          type: 'boolean',
          label: 'Raid detection (alerts)',
          default: true,
        },
        raidJoins: {
          type: 'integer',
          label: 'Joins',
          default: 10,
          min: 3,
          max: 500,
        },
        raidWindow: {
          type: 'duration',
          label: 'Within',
          default: 30,
          min: 5,
          max: 3600,
        },
        safeguardLimit: {
          type: 'integer',
          label: 'Max automated punishments',
          default: 10,
          min: 1,
          max: 200,
        },
        safeguardWindow: {
          type: 'duration',
          label: 'Per period',
          default: 60,
          min: 10,
          max: 3600,
        },
      },
      sections: [
        {
          title: 'General',
          fields: [
            'enabled',
            'exemptRoleIds',
            'exemptChannelIds',
            'alertChannelId',
            'action',
            'timeoutDuration',
          ],
        },
        {
          title: 'Floods',
          fields: [
            'spamEnabled',
            'spamMessages',
            'spamWindow',
            'duplicateEnabled',
            'duplicateCount',
            'duplicateWindow',
            'mentionEnabled',
            'mentionLimit',
          ],
        },
        {
          title: 'Content',
          fields: [
            'wordsEnabled',
            'words',
            'linksMode',
            'allowedDomains',
            'blockedDomains',
            'blockInvites',
            'permitSeconds',
          ],
        },
        {
          title: 'Message style',
          fields: [
            'capsEnabled',
            'capsMinLetters',
            'capsPercent',
            'symbolsEnabled',
            'symbolsMinLength',
            'symbolsPercent',
            'repeatedEnabled',
            'repeatedLimit',
            'lengthEnabled',
            'maxLength',
            'stylePunish',
          ],
        },
        {
          title: 'Raids and safeguards',
          fields: [
            'raidEnabled',
            'raidJoins',
            'raidWindow',
            'safeguardLimit',
            'safeguardWindow',
          ],
        },
      ],
    },
    tier: 'free',
    essential: true,
  },
  events: {
    'message.create': onMessage,
    'member.join': onJoin,
  },
  commands: { permit },
};
