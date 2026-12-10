import type {
  CommandInvocation,
  ModuleContext,
  YuiModule,
} from '@nimauria/yui-sdk';
import { inTurn, keyPart, pick } from './keys.ts';
import {
  COLOR_ROSE,
  displayName,
  errorText,
  OFFICIAL,
  OFFICIAL_VERSION,
  safeViewerName,
} from './shared.ts';

export interface GamesConfig {
  seconds: number;
  builtInQuestions: boolean;
  questions: { question: string; answer: string }[];
  sharedScores: boolean;
}

type Ctx = ModuleContext<GamesConfig>;

interface Round {
  id: string;
  kind: 'trivia' | 'number';
  prompt: string;
  /** Accepted answers, already normalised. */
  answers: string[];
  /** How the answer is written when revealed. */
  reveal: string;
}

const QUESTIONS: readonly [string, string][] = [
  ['What is the largest planet in our solar system?', 'Jupiter'],
  ['How many sides does a hexagon have?', '6|six'],
  ['What gas do plants take in from the air?', 'carbon dioxide|co2'],
  ['What is the capital city of Japan?', 'Tokyo'],
  ['How many minutes are there in a day?', '1440'],
  ['Which ocean is the largest?', 'Pacific|the pacific|pacific ocean'],
  ['What is the chemical symbol for gold?', 'Au'],
  ['How many strings does a standard guitar have?', '6|six'],
  ['What colour do you get by mixing blue and yellow?', 'green'],
  ['In which country are the pyramids of Giza?', 'Egypt'],
  ['What is the smallest prime number?', '2|two'],
  ['Which animal is the tallest living on land?', 'giraffe|the giraffe'],
];

const normalise = (text: string) =>
  text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]+/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

const roundKey = (ctx: Ctx, channelId: string) =>
  `r:${ctx.connection.id}:${keyPart(channelId)}`;
const scoreScope = (ctx: Ctx) =>
  ctx.config.sharedScores ? 'all' : ctx.connection.id;

async function say(ctx: Ctx, channelId: string, content: string) {
  await ctx.platform
    .sendMessage({ channelId }, { content })
    .catch((e: unknown) =>
      ctx.log.warn('Game message failed.', { error: errorText(e) }),
    );
}

async function start(
  ctx: Ctx,
  inv: CommandInvocation,
  make: () => Omit<Round, 'id'> | null,
) {
  const channelId = inv.channel?.externalId;
  if (!channelId)
    return inv.reply({
      content: 'Start a game in a channel.',
      ephemeral: true,
    });
  const key = roundKey(ctx, channelId);
  await inTurn(`game:${ctx.workspaceId}:${key}`, async () => {
    const running = await ctx.storage.get<Round>(key);
    if (running)
      return inv.reply({
        content: `A game is already running: ${running.prompt}`,
      });
    const made = make();
    if (!made)
      return inv.reply({
        content: 'There are no questions to ask.',
        ephemeral: true,
      });
    const round = {
      ...made,
      id: `${ctx.now().getTime().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`,
    };
    const seconds = ctx.config.seconds;
    await ctx.storage.set(key, round, { ttlSeconds: seconds + 60 });
    await ctx.schedule.at(
      new Date(ctx.now().getTime() + seconds * 1000),
      'time-up',
      { channelId, roundId: round.id },
      `game:${round.id}`,
    );
    await inv.reply({ content: `${round.prompt} (${seconds} seconds)` });
  });
}

export const gamesModule: YuiModule<GamesConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.games',
    name: 'Chat games',
    description:
      'Trivia and guess-the-number played in the chat, with a scoreboard.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['discord', 'teamspeak', 'twitch', 'youtube'],
    permissions: ['platform.message.send', 'core.storage', 'core.schedule'],
    events: ['message.create'],
    commands: [
      {
        name: 'trivia',
        description: 'Start a trivia question',
        cooldownSeconds: 20,
      },
      {
        name: 'guessnumber',
        description: 'Start a guess-the-number game (1 to 100)',
        cooldownSeconds: 20,
      },
      {
        name: 'scores',
        description: 'Show the game scoreboard',
        cooldownSeconds: 10,
      },
    ],
    config: {
      fields: {
        seconds: {
          type: 'integer',
          label: 'Seconds to answer',
          default: 45,
          min: 15,
          max: 300,
        },
        builtInQuestions: {
          type: 'boolean',
          label: 'Use the built-in questions',
          default: true,
        },
        questions: {
          type: 'object-list',
          label: 'Your questions',
          default: [],
          maxItems: 200,
          fields: {
            question: {
              type: 'string',
              label: 'Question',
              default: 'What is my favourite colour?',
              maxLength: 200,
            },
            answer: {
              type: 'string',
              label: 'Answer',
              description: 'Separate accepted answers with |',
              default: 'pink',
              maxLength: 100,
            },
          },
        },
        sharedScores: {
          type: 'boolean',
          label: 'One scoreboard for all chats',
          default: true,
        },
      },
    },
    resources: { storageKeys: 10_000, scheduledJobs: 200 },
    tier: 'free',
  },
  commands: {
    trivia: (ctx, inv) =>
      start(ctx, inv, () => {
        const own = ctx.config.questions
          .filter((q) => q.question.trim() && q.answer.trim())
          .map((q): [string, string] => [q.question, q.answer]);
        const pool = [
          ...own,
          ...(ctx.config.builtInQuestions ? QUESTIONS : []),
        ];
        if (!pool.length) return null;
        const [question, answer] = pick(pool);
        const accepted = answer
          .split('|')
          .map((a) => a.trim())
          .filter(Boolean);
        return {
          kind: 'trivia',
          prompt: `❓ ${question}`,
          answers: accepted.map(normalise).filter(Boolean),
          reveal: accepted[0] ?? answer,
        };
      }),
    guessnumber: (ctx, inv) =>
      start(ctx, inv, () => {
        const secret = String(1 + Math.floor(Math.random() * 100));
        return {
          kind: 'number',
          prompt:
            '🔢 I am thinking of a number from 1 to 100. Type your guess!',
          answers: [secret],
          reveal: secret,
        };
      }),
    scores: async (ctx, inv) => {
      const rows = await ctx.storage.list(`s:${scoreScope(ctx)}:`, 10_000);
      const top = rows
        .map((r) => r.value as { name: string; points: number })
        .sort((a, b) => b.points - a.points)
        .slice(0, 5);
      if (!top.length) return inv.reply({ content: 'Nobody has scored yet.' });
      const lines = top.map((s, i) => `${i + 1}. ${s.name} (${s.points})`);
      await inv.reply(
        ctx.has('actions.message.embed')
          ? {
              embeds: [
                {
                  title: 'Scoreboard',
                  description: lines.join('\n'),
                  color: COLOR_ROSE,
                },
              ],
            }
          : { content: `Scores: ${lines.join(' · ')}` },
      );
    },
  },
  events: {
    'message.create': async (ctx, e) => {
      const { author, channel, content, isDirect } = e.message;
      if (author.isBot || isDirect || content.length > 200) return;
      const key = roundKey(ctx, channel.externalId);
      const round = await ctx.storage.get<Round>(key);
      if (!round) return;
      const guess = normalise(content);
      if (!round.answers.includes(guess)) {
        // One hint every few seconds is plenty, however many people guess.
        if (
          round.kind === 'number' &&
          /^\d{1,3}$/.test(guess) &&
          ctx.counters.hit(`hint:${channel.externalId}`, 5) === 1
        )
          await say(
            ctx,
            channel.externalId,
            `${guess} is too ${Number(guess) < Number(round.answers[0]) ? 'low' : 'high'}.`,
          );
        return;
      }
      if (!(await ctx.storage.claim(`won:${round.id}`, { ttlSeconds: 3600 })))
        return;
      await ctx.storage.delete(key);
      const name = safeViewerName(displayName(author));
      const scoreKey = `s:${scoreScope(ctx)}:${keyPart(author.externalId)}`;
      const points = await inTurn(
        `score:${ctx.workspaceId}:${scoreKey}`,
        async () => {
          const next =
            ((await ctx.storage.get<{ points: number }>(scoreKey))?.points ??
              0) + 1;
          await ctx.storage.set(
            scoreKey,
            { name, points: next },
            { ttlSeconds: 366 * 86400 },
          );
          return next;
        },
      );
      await say(
        ctx,
        channel.externalId,
        `🎉 ${name} got it: ${round.reveal}. ${points} point${points === 1 ? '' : 's'}.`,
      );
    },
  },
  jobs: {
    'time-up': async (ctx, payload) => {
      const channelId = String(payload.channelId ?? '');
      const key = roundKey(ctx, channelId);
      const round = await ctx.storage.get<Round>(key);
      if (
        !round ||
        round.id !== payload.roundId ||
        !(await ctx.storage.claim(`won:${round.id}`, { ttlSeconds: 3600 }))
      )
        return;
      await ctx.storage.delete(key);
      await say(
        ctx,
        channelId,
        `⏱ Time is up. The answer was ${round.reveal}.`,
      );
    },
  },
};
