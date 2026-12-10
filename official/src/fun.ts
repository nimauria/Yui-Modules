import type {
  CommandInvocation,
  ModuleContext,
  YuiModule,
} from '@nimauria/yui-sdk';
import { draw, pick } from './keys.ts';
import {
  displayName,
  isMember,
  mention,
  OFFICIAL,
  OFFICIAL_VERSION,
  safeViewerName,
  safeViewerText,
  str,
} from './shared.ts';

export interface FunConfig {
  eightBallAnswers: string[];
  maxPerMinute: number;
}

type Ctx = ModuleContext<FunConfig>;

const ANSWERS = [
  'Yes, definitely.',
  'It is looking good.',
  'Signs point to yes.',
  'Ask me again in a bit.',
  'Hard to say right now.',
  'Better not count on it.',
  'My sources say no.',
  'Very doubtful.',
];

const RPS = ['rock', 'paper', 'scissors'] as const;
const BEATS: Record<string, string> = {
  rock: 'scissors',
  paper: 'rock',
  scissors: 'paper',
};
const DICE = /^(\d{1,2})?d(\d{1,4})$/i;

/** Keeps games from taking over a busy chat: extra requests are simply ignored. */
const tooBusy = (ctx: Ctx, inv: CommandInvocation) =>
  ctx.counters.hit(`fun:${inv.channel?.externalId ?? 'direct'}`, 60) >
  ctx.config.maxPerMinute;

function command(run: (ctx: Ctx, inv: CommandInvocation) => Promise<void>) {
  return async (ctx: Ctx, inv: CommandInvocation) => {
    if (!tooBusy(ctx, inv)) await run(ctx, inv);
  };
}

const who = (ctx: Ctx, inv: CommandInvocation) =>
  safeViewerName(
    mention(
      inv.actor,
      ctx.connection.platform === 'discord' ? '' : ctx.connection.platform,
    ),
  );

export const funModule: YuiModule<FunConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.fun',
    name: 'Fun commands',
    description:
      'Magic 8-ball, dice, coin flips, choosing for you, rock-paper-scissors and hugs, in every chat.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['discord', 'teamspeak', 'twitch', 'youtube'],
    permissions: ['platform.message.send'],
    events: [],
    commands: [
      {
        name: 'eightball',
        description: 'Ask the magic 8-ball',
        cooldownSeconds: 5,
        options: [
          {
            name: 'question',
            type: 'string',
            description: 'Your question',
            required: true,
            maxLength: 200,
            rest: true,
          },
        ],
      },
      {
        name: 'roll',
        description: 'Roll dice, for example 2d6',
        cooldownSeconds: 3,
        options: [
          {
            name: 'dice',
            type: 'string',
            description: 'Dice, like d20 or 2d6',
            maxLength: 10,
          },
        ],
      },
      { name: 'flip', description: 'Flip a coin', cooldownSeconds: 3 },
      {
        name: 'choose',
        description: 'Choose between options separated by |',
        cooldownSeconds: 5,
        options: [
          {
            name: 'options',
            type: 'string',
            description: 'For example: tea | coffee',
            required: true,
            maxLength: 300,
            rest: true,
          },
        ],
      },
      {
        name: 'rps',
        description: 'Play rock, paper, scissors',
        cooldownSeconds: 3,
        options: [
          {
            name: 'move',
            type: 'string',
            description: 'rock, paper or scissors',
            required: true,
            maxLength: 10,
          },
        ],
      },
      {
        name: 'hug',
        description: 'Give someone a hug',
        cooldownSeconds: 10,
        options: [
          { name: 'member', type: 'user', description: 'Who', required: true },
        ],
      },
    ],
    config: {
      fields: {
        eightBallAnswers: {
          type: 'string-list',
          label: '8-ball answers',
          description: 'Leave empty for the built-in answers.',
          default: [],
          maxItems: 50,
          maxLength: 150,
        },
        maxPerMinute: {
          type: 'integer',
          label: 'Most replies per channel per minute',
          default: 20,
          min: 1,
          max: 120,
        },
      },
    },
    tier: 'free',
  },
  commands: {
    eightball: command(async (ctx, inv) => {
      const own = ctx.config.eightBallAnswers.filter((a) => a.trim());
      await inv.reply({ content: `🎱 ${pick(own.length ? own : ANSWERS)}` });
    }),
    roll: command(async (ctx, inv) => {
      const match = DICE.exec((str(inv, 'dice') ?? 'd6').trim());
      const count = Number(match?.[1] ?? 1);
      const sides = Number(match?.[2] ?? 0);
      if (!match || count < 1 || count > 20 || sides < 2 || sides > 1000)
        return inv.reply({
          content: 'Roll something like d20 or 2d6 (up to 20 dice).',
          ephemeral: true,
        });
      const rolls = Array.from(
        { length: count },
        () => 1 + Math.floor(Math.random() * sides),
      );
      const total = rolls.reduce((a, b) => a + b, 0);
      await inv.reply({
        content: `🎲 ${who(ctx, inv)} rolled ${count > 1 ? `${rolls.join(', ')} (total ${total})` : total}.`,
      });
    }),
    flip: command(async (_ctx, inv) => {
      await inv.reply({ content: `🪙 ${pick(['Heads', 'Tails'])}.` });
    }),
    choose: command(async (_ctx, inv) => {
      const options = (str(inv, 'options') ?? '')
        .split('|')
        .map((o) => safeViewerText(o, 80))
        .filter(Boolean);
      if (options.length < 2)
        return inv.reply({
          content: 'Give at least two options separated by |.',
          ephemeral: true,
        });
      await inv.reply({ content: `I choose: ${draw(options, 1)[0]}` });
    }),
    rps: command(async (ctx, inv) => {
      const move = (str(inv, 'move') ?? '').trim().toLowerCase();
      if (!RPS.includes(move as (typeof RPS)[number]))
        return inv.reply({
          content: 'Play rock, paper or scissors.',
          ephemeral: true,
        });
      const mine = pick(RPS);
      const result =
        mine === move
          ? 'A draw!'
          : BEATS[move] === mine
            ? `${who(ctx, inv)} wins!`
            : 'I win!';
      await inv.reply({
        content: `You played ${move}, I played ${mine}. ${result}`,
      });
    }),
    hug: command(async (ctx, inv) => {
      const target = inv.options.member;
      if (!isMember(target))
        return inv.reply({ content: 'Say who to hug.', ephemeral: true });
      await inv.reply({
        content: `🤗 ${safeViewerName(displayName(inv.actor))} hugs ${safeViewerName(displayName(target))}!`,
      });
    }),
  },
};
