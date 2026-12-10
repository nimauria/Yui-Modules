import type {
  CommandInvocation,
  ModuleContext,
  YuiModule,
} from '@nimauria/yui-sdk';
import { inTurn, pick } from './keys.ts';
import {
  displayName,
  num,
  OFFICIAL,
  OFFICIAL_VERSION,
  safeViewerName,
  safeViewerText,
  str,
} from './shared.ts';

export interface QuotesConfig {
  shared: boolean;
  everyoneCanAdd: boolean;
  maxQuotes: number;
}

type Ctx = ModuleContext<QuotesConfig>;

interface Quote {
  n: number;
  text: string;
  by: string;
  at: string;
}

const COUNTER = /^[a-z0-9-]{1,24}$/;
const MAX_COUNTERS = 100;

/** Shared records are one collection for the workspace; otherwise each chat has its own. */
const scope = (ctx: Ctx) => (ctx.config.shared ? 'all' : ctx.connection.id);
const quoteKey = (ctx: Ctx, n: number) =>
  `q:${scope(ctx)}:${String(n).padStart(6, '0')}`;
const isStaff = (inv: CommandInvocation) =>
  inv.actor.permissions.includes('moderate');
const show = (q: Quote) => `#${q.n}: “${q.text}” (${q.at.slice(0, 10)})`;

async function addQuote(
  ctx: Ctx,
  text: string,
  by: string,
): Promise<Quote | null> {
  const where = scope(ctx);
  return inTurn(`quotes:${ctx.workspaceId}:${where}`, async () => {
    const existing = await ctx.storage.list(
      `q:${where}:`,
      ctx.config.maxQuotes + 1,
    );
    if (existing.length >= ctx.config.maxQuotes) return null;
    // Numbers are never reused, so "quote 12" keeps meaning the same quote.
    let n = ((await ctx.storage.get<number>(`seq:${where}`)) ?? 0) + 1;
    while (!(await ctx.storage.claim(`n:${where}:${n}`))) n++;
    const quote = { n, text, by, at: ctx.now().toISOString() };
    await ctx.storage.set(quoteKey(ctx, n), quote);
    await ctx.storage.set(`seq:${where}`, n);
    return quote;
  });
}

async function changeCounter(
  ctx: Ctx,
  name: string,
  change: (value: number) => number,
): Promise<number | null> {
  const where = scope(ctx);
  const key = `c:${where}:${name}`;
  return inTurn(`count:${ctx.workspaceId}:${key}`, async () => {
    const current = await ctx.storage.get<number>(key);
    if (
      current === null &&
      (await ctx.storage.list(`c:${where}:`, MAX_COUNTERS)).length >=
        MAX_COUNTERS
    )
      return null;
    const next = Math.max(
      -1_000_000_000,
      Math.min(1_000_000_000, change(current ?? 0)),
    );
    await ctx.storage.set(key, next);
    return next;
  });
}

const counterName = (inv: CommandInvocation) => {
  const name = (str(inv, 'name') ?? '').trim().toLowerCase();
  return COUNTER.test(name) ? name : null;
};
const BAD_NAME = {
  content: 'Counter names use letters, numbers and dashes.',
  ephemeral: true,
};
const nameOption = {
  name: 'name',
  type: 'string' as const,
  description: 'Counter name',
  required: true,
  maxLength: 24,
};

export const quotesModule: YuiModule<QuotesConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.quotes',
    name: 'Quotes and counters',
    description:
      'Save memorable quotes and keep running counters (deaths, wins), shared across chats or separate for each.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['discord', 'teamspeak', 'twitch', 'youtube'],
    permissions: ['platform.message.send', 'core.storage'],
    events: [],
    commands: [
      {
        name: 'quote',
        description: 'Show a quote (random, or by number)',
        cooldownSeconds: 5,
        options: [
          {
            name: 'number',
            type: 'integer',
            description: 'Quote number',
            min: 1,
          },
        ],
      },
      {
        name: 'addquote',
        description: 'Save a quote',
        cooldownSeconds: 10,
        options: [
          {
            name: 'text',
            type: 'string',
            description: 'The quote',
            required: true,
            maxLength: 300,
            rest: true,
          },
        ],
      },
      {
        name: 'delquote',
        description: 'Delete a quote',
        requires: 'moderate',
        options: [
          {
            name: 'number',
            type: 'integer',
            description: 'Quote number',
            required: true,
            min: 1,
          },
        ],
      },
      {
        name: 'count',
        description: 'Show a counter',
        cooldownSeconds: 3,
        options: [nameOption],
      },
      {
        name: 'bump',
        description: 'Add to a counter',
        requires: 'moderate',
        options: [
          nameOption,
          {
            name: 'by',
            type: 'integer',
            description: 'Amount (default 1)',
            min: -1000,
            max: 1000,
          },
        ],
      },
      {
        name: 'resetcount',
        description: 'Set a counter back to zero',
        requires: 'moderate',
        options: [nameOption],
      },
    ],
    config: {
      fields: {
        shared: {
          type: 'boolean',
          label: 'Share across all chats',
          description:
            'Off: each connection keeps its own quotes and counters.',
          default: true,
        },
        everyoneCanAdd: {
          type: 'boolean',
          label: 'Anyone can add quotes',
          description: 'Off: staff only.',
          default: false,
        },
        maxQuotes: {
          type: 'integer',
          label: 'Most quotes kept',
          default: 500,
          min: 10,
          max: 2000,
        },
      },
    },
    resources: { storageKeys: 10_000 },
    tier: 'free',
  },
  commands: {
    quote: async (ctx, inv) => {
      const n = num(inv, 'number');
      if (n) {
        const quote = await ctx.storage.get<Quote>(quoteKey(ctx, n));
        return inv.reply({
          content: quote ? show(quote) : 'There is no quote with that number.',
        });
      }
      const all = await ctx.storage.list(
        `q:${scope(ctx)}:`,
        ctx.config.maxQuotes,
      );
      await inv.reply({
        content: all.length
          ? show(pick(all).value as Quote)
          : 'No quotes saved yet.',
      });
    },
    addquote: async (ctx, inv) => {
      if (!ctx.config.everyoneCanAdd && !isStaff(inv))
        return inv.reply({
          content: 'Only staff can add quotes here.',
          ephemeral: true,
        });
      const text = safeViewerText(str(inv, 'text'), 300);
      if (!text)
        return inv.reply({
          content: 'Give the quote to save.',
          ephemeral: true,
        });
      const quote = await addQuote(
        ctx,
        text,
        safeViewerName(displayName(inv.actor)),
      );
      await inv.reply({
        content: quote ? `Saved quote #${quote.n}.` : 'The quote book is full.',
      });
    },
    delquote: async (ctx, inv) => {
      const n = num(inv, 'number') ?? 0;
      if (!(await ctx.storage.get(quoteKey(ctx, n))))
        return inv.reply({
          content: 'There is no quote with that number.',
          ephemeral: true,
        });
      await ctx.storage.delete(quoteKey(ctx, n));
      await inv.reply({ content: `Deleted quote #${n}.` });
    },
    count: async (ctx, inv) => {
      const name = counterName(inv);
      if (!name) return inv.reply(BAD_NAME);
      await inv.reply({
        content: `${name}: ${(await ctx.storage.get<number>(`c:${scope(ctx)}:${name}`)) ?? 0}`,
      });
    },
    bump: async (ctx, inv) => {
      const name = counterName(inv);
      if (!name) return inv.reply(BAD_NAME);
      const value = await changeCounter(
        ctx,
        name,
        (v) => v + (num(inv, 'by') ?? 1),
      );
      await inv.reply({
        content:
          value === null
            ? `There can be at most ${MAX_COUNTERS} counters.`
            : `${name}: ${value}`,
      });
    },
    resetcount: async (ctx, inv) => {
      const name = counterName(inv);
      if (!name) return inv.reply(BAD_NAME);
      await ctx.storage.delete(`c:${scope(ctx)}:${name}`);
      await inv.reply({ content: `${name}: 0` });
    },
  },
};
