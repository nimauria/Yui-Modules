import type {
  ChannelInfo,
  MemberRef,
  ModuleContext,
  VoiceParticipant,
  YuiModule,
} from '@nimauria/yui-sdk';
import { keyPart } from './keys.ts';
import {
  errorText,
  OFFICIAL,
  OFFICIAL_VERSION,
  safeViewerName,
} from './shared.ts';

export interface VoiceConfig {
  roomsEnabled: boolean;
  lobbyChannelId: string | null;
  parentChannelId: string | null;
  nameTemplate: string;
  userLimit: number;
  maxRooms: number;
  roomsPerMember: number;
  afkEnabled: boolean;
  afkChannelId: string | null;
  afkMinutes: number;
  afkExemptRoleIds: string[];
  afkExemptChannelIds: string[];
}

type Ctx = ModuleContext<VoiceConfig>;

/** A channel this module created. Only channels with such a record are ever deleted. */
interface Room {
  channelId: string;
  ownerId: string;
  name: string;
  parentId: string | null;
  /** When it was created or its owner was last sent back to it. */
  usedAt: number;
}

interface StoredRoom {
  key: string;
  room: Room;
}

/** A new or re-used room is not swept before its owner has had time to arrive. */
const GRACE_MS = 30_000;
/** How long an unfinished creation holds its slot (for example after a restart). */
const PENDING_SECONDS = 120;
const LOCK_SECONDS = 60;
const MEMBER_WINDOW_SECONDS = 600;
const NAME_ATTEMPTS = 3;
const DELETES_PER_TICK = 10;
const MOVES_PER_TICK = 10;
const MOVE_RETRY_SECONDS = 600;
const MAX_ROOMS = 50;

const roomPrefix = (ctx: Ctx) => `room:${ctx.connection.id}:`;

const nameLimit = (platform: string) => (platform === 'teamspeak' ? 40 : 100);

function fit(text: string, max: number): string {
  return Array.from(text).slice(0, max).join('').trim();
}

/** The configured name with the member's (untrusted) display name made harmless. */
export function roomName(
  template: string,
  member: MemberRef,
  ctx: Pick<Ctx, 'connection' | 'render'>,
): string {
  const who = safeViewerName(member.displayName, 50, 'Member');
  const text = ctx
    .render(template, {
      user: { display: who, name: who },
      server: { display: ctx.connection.name, name: ctx.connection.name },
    })
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ')
    .trim();
  return fit(text, nameLimit(ctx.connection.platform)) || 'Voice room';
}

/** TeamSpeak refuses two channels with one name under the same parent. */
function freeName(
  base: string,
  taken: ReadonlySet<string>,
  max: number,
  from: number,
): { name: string; n: number } {
  for (let n = from; ; n++) {
    const suffix = n > 1 ? ` ${n}` : '';
    const name = `${fit(base, max - suffix.length)}${suffix}`;
    if (!taken.has(name.toLowerCase())) return { name, n };
  }
}

const isRoom = (value: unknown): value is Room =>
  !!value &&
  typeof value === 'object' &&
  typeof (value as Room).channelId === 'string';

/** Stored slots, including those still being filled. */
async function slots(ctx: Ctx): Promise<{ key: string; value: unknown }[]> {
  return ctx.storage.list(roomPrefix(ctx), 500);
}

function rooms(list: readonly { key: string; value: unknown }[]): StoredRoom[] {
  return list.flatMap((s) =>
    isRoom(s.value) ? [{ key: s.key, room: s.value }] : [],
  );
}

/**
 * Whether the listed channel is still the one that was created. TeamSpeak may
 * hand a channel id out again after a server restart, so there the name and
 * parent must match too. Discord ids are never reused.
 */
function stillOurs(ctx: Ctx, room: Room, channel: ChannelInfo): boolean {
  if (channel.kind !== 'voice') return false;
  if (
    channel.externalId === ctx.config.lobbyChannelId ||
    channel.externalId === ctx.config.afkChannelId
  )
    return false;
  if (ctx.connection.platform !== 'teamspeak') return true;
  return (
    channel.name === room.name && (channel.parentId ?? null) === room.parentId
  );
}

/** Deletes an empty recorded room, or forgets a record that no longer points at one. */
async function dispose(
  ctx: Ctx,
  stored: StoredRoom,
  channels: readonly ChannelInfo[],
): Promise<void> {
  const { key, room } = stored;
  const channel = channels.find((c) => c.externalId === room.channelId);
  if (!channel) return ctx.storage.delete(key);
  if (!stillOurs(ctx, room, channel)) {
    ctx.log.warn(
      'A recorded voice room no longer matches its channel; it was left alone.',
      {
        channelId: room.channelId,
      },
    );
    return ctx.storage.delete(key);
  }
  // Deleting a TeamSpeak channel takes its sub-channels with it, and those are not ours.
  if (channels.some((c) => c.parentId === room.channelId)) return;
  try {
    await ctx.platform.deleteChannel(
      room.channelId,
      'Temporary voice room is empty',
    );
  } catch (error) {
    if ((error as { code?: string }).code !== 'not_found') {
      // The record is kept, so the next sweep tries again.
      ctx.log.warn('Could not delete an empty voice room.', {
        channelId: room.channelId,
        error: errorText(error),
      });
      return;
    }
  }
  await ctx.storage.delete(key);
}

const canManageRooms = (ctx: Ctx) =>
  ctx.has('actions.channel.manage') &&
  ctx.has('presence.voice-snapshot') &&
  ctx.has('actions.channels.list');

/** Deletes the room a member has just left, if they were the last one in it. */
async function release(ctx: Ctx, channelId: string): Promise<void> {
  if (!canManageRooms(ctx)) return;
  const stored = rooms(await slots(ctx)).find(
    (r) => r.room.channelId === channelId,
  );
  if (!stored) return;
  const voice = await ctx.platform.voiceSnapshot();
  if (voice.some((v) => v.channelId === channelId)) return;
  await dispose(ctx, stored, await ctx.platform.listChannels());
}

/** Removes empty and vanished rooms: the safety net for missed events, failures and restarts. */
async function sweep(ctx: Ctx): Promise<void> {
  if (!canManageRooms(ctx)) return;
  const recorded = rooms(await slots(ctx));
  if (!recorded.length) return;
  const [channels, voice] = await Promise.all([
    ctx.platform.listChannels(),
    ctx.platform.voiceSnapshot(),
  ]);
  // A server always has channels; an empty list says nothing about the rooms.
  if (!channels.length) return;
  const occupied = new Set(voice.map((v) => v.channelId));
  const now = ctx.now().getTime();
  let disposed = 0;
  for (const stored of recorded) {
    if (
      occupied.has(stored.room.channelId) ||
      now - stored.room.usedAt < GRACE_MS
    )
      continue;
    if (disposed++ >= DELETES_PER_TICK) break;
    await dispose(ctx, stored, channels);
  }
}

async function claimSlot(
  ctx: Ctx,
  used: readonly { key: string }[],
): Promise<string | null> {
  const max = Math.min(ctx.config.maxRooms, MAX_ROOMS);
  if (used.length >= max) return null;
  const taken = new Set(used.map((s) => s.key));
  for (let i = 0; i < max; i++) {
    const key = `${roomPrefix(ctx)}${i}`;
    if (
      !taken.has(key) &&
      (await ctx.storage.claim(key, { ttlSeconds: PENDING_SECONDS }))
    )
      return key;
  }
  return null;
}

async function createRoom(
  ctx: Ctx,
  member: MemberRef,
  lobby: ChannelInfo,
  channels: readonly ChannelInfo[],
): Promise<StoredRoom | null> {
  const key = await claimSlot(ctx, await slots(ctx));
  if (!key) {
    ctx.log.info('No voice room created: the room limit is reached.', {
      limit: ctx.config.maxRooms,
    });
    return null;
  }
  const parentId = ctx.config.parentChannelId ?? lobby.parentId ?? null;
  const taken = new Set(
    channels
      .filter((c) => (c.parentId ?? null) === parentId)
      .map((c) => c.name.toLowerCase()),
  );
  const base = roomName(ctx.config.nameTemplate, member, ctx);
  let channelId: string | null = null;
  try {
    let picked = freeName(base, taken, nameLimit(ctx.connection.platform), 1);
    for (let attempt = 1; ; attempt++) {
      try {
        ({ channelId } = await ctx.platform.createVoiceChannel({
          name: picked.name,
          parentId,
          userLimit: ctx.config.userLimit,
          reason: 'Temporary voice room',
        }));
        break;
      } catch (error) {
        // `invalid` covers a name taken since the channels were listed.
        if (
          (error as { code?: string }).code !== 'invalid' ||
          attempt >= NAME_ATTEMPTS
        )
          throw error;
        picked = freeName(
          base,
          taken,
          nameLimit(ctx.connection.platform),
          picked.n + 1,
        );
      }
    }
    const room: Room = {
      channelId,
      ownerId: member.externalId,
      name: picked.name,
      parentId,
      usedAt: ctx.now().getTime(),
    };
    await ctx.storage.set(key, room);
    return { key, room };
  } catch (error) {
    // A channel that could not be recorded would never be cleaned up: remove it now.
    if (channelId)
      await ctx.platform
        .deleteChannel(channelId, 'Temporary voice room could not be recorded')
        .catch((e: unknown) =>
          ctx.log.error('An unrecorded voice room needs removing by hand.', {
            channelId,
            error: errorText(e),
          }),
        );
    await ctx.storage.delete(key).catch(() => undefined);
    ctx.log.warn('Could not create a voice room.', { error: errorText(error) });
    return null;
  }
}

/** Sends a member in the lobby to their room, creating it if needed. Returns the room used. */
async function openRoom(
  ctx: Ctx,
  member: MemberRef,
  lobbyId: string,
): Promise<string | null> {
  if (!canManageRooms(ctx) || !ctx.has('actions.member.move')) return null;
  // One creation per member at a time, across Yui instances.
  const lock = `making:${ctx.connection.id}:${keyPart(member.externalId)}`;
  if (!(await ctx.storage.claim(lock, { ttlSeconds: LOCK_SECONDS })))
    return null;
  try {
    const channels = await ctx.platform.listChannels();
    const lobby = channels.find((c) => c.externalId === lobbyId);
    if (!lobby) {
      ctx.log.warn('The voice room lobby channel was not found.', {
        channelId: lobbyId,
      });
      return null;
    }
    const move = (channelId: string) =>
      ctx.platform.moveMember(member.externalId, channelId, {
        reason: 'Temporary voice room',
        fromChannelId: lobbyId,
      });

    const own = rooms(await slots(ctx)).find(({ room }) => {
      const channel = channels.find((c) => c.externalId === room.channelId);
      return (
        room.ownerId === member.externalId &&
        !!channel &&
        stillOurs(ctx, room, channel)
      );
    });
    if (own) {
      await ctx.storage.set(own.key, {
        ...own.room,
        usedAt: ctx.now().getTime(),
      });
      await move(own.room.channelId).catch((e: unknown) =>
        ctx.log.warn('Could not move a member back to their voice room.', {
          error: errorText(e),
        }),
      );
      return own.room.channelId;
    }

    if (
      ctx.counters.hit(`room:${member.externalId}`, MEMBER_WINDOW_SECONDS) >
      ctx.config.roomsPerMember
    ) {
      ctx.log.info(
        'No voice room created: the member is creating rooms too quickly.',
      );
      return null;
    }
    const created = await createRoom(ctx, member, lobby, channels);
    if (!created) return null;
    try {
      await move(created.room.channelId);
    } catch (error) {
      ctx.log.warn('Could not move a member into their new voice room.', {
        error: errorText(error),
      });
      // Usually they left the lobby first. If anyone is inside, the delete is refused and the record stays.
      await dispose(ctx, created, [
        {
          externalId: created.room.channelId,
          name: created.room.name,
          kind: 'voice',
          parentId: created.room.parentId,
        },
      ]);
      return null;
    }
    return created.room.channelId;
  } finally {
    await ctx.storage.delete(lock);
  }
}

interface IdleCandidate {
  userId: string;
  channelId: string;
  idle: number;
}

/**
 * Members whose every session in a channel has been idle for long enough.
 * Where idle time is not reported (Discord) nobody qualifies.
 */
export function idleCandidates(
  voice: readonly VoiceParticipant[],
  config: VoiceConfig,
): IdleCandidate[] {
  const sessions = new Map<string, IdleCandidate>();
  for (const v of voice) {
    if (
      v.isBot ||
      v.channelId === config.afkChannelId ||
      config.afkExemptChannelIds.includes(v.channelId)
    )
      continue;
    const key = `${v.userId}|${v.channelId}`;
    const idle = Math.min(
      v.idleSeconds ?? -1,
      sessions.get(key)?.idle ?? Infinity,
    );
    sessions.set(key, { userId: v.userId, channelId: v.channelId, idle });
  }
  return [...sessions.values()]
    .filter((s) => s.idle >= config.afkMinutes * 60)
    .sort((a, b) => b.idle - a.idle);
}

async function moveIdle(ctx: Ctx): Promise<void> {
  const cfg = ctx.config;
  const target = cfg.afkChannelId;
  if (!cfg.afkEnabled || !target) return;
  if (
    !ctx.has('presence.voice-snapshot') ||
    !ctx.has('actions.member.move') ||
    !ctx.has('actions.channels.list')
  )
    return;
  const candidates = idleCandidates(await ctx.platform.voiceSnapshot(), cfg);
  if (!candidates.length) return;
  if (
    !(await ctx.platform.listChannels()).some((c) => c.externalId === target)
  ) {
    ctx.log.warn('The AFK channel was not found.', { channelId: target });
    return;
  }
  let attempts = 0;
  for (const { userId, channelId } of candidates) {
    if (attempts >= MOVES_PER_TICK) break;
    const backoff = `afkskip:${ctx.connection.id}:${keyPart(userId)}`;
    if (await ctx.storage.get(backoff)) continue;
    try {
      if (cfg.afkExemptRoleIds.length) {
        // Unknown roles count as exempt: better to leave someone than to move staff.
        const member = await ctx.platform.getMember(userId);
        if (
          !member ||
          member.roleIds?.some((r) => cfg.afkExemptRoleIds.includes(r))
        )
          continue;
      }
      attempts++;
      await ctx.platform.moveMember(userId, target, {
        reason: 'Idle (AFK mover)',
        fromChannelId: channelId,
      });
    } catch (error) {
      if ((error as { code?: string }).code === 'not_found') continue;
      ctx.log.warn('Could not move an idle member.', {
        error: errorText(error),
      });
      await ctx.storage.set(backoff, true, { ttlSeconds: MOVE_RETRY_SECONDS });
    }
  }
}

export const voiceModule: YuiModule<VoiceConfig> = {
  manifest: {
    manifestVersion: 1,
    id: 'yui.voice',
    name: 'Voice rooms',
    description:
      'Temporary voice channels created from a lobby channel, and an AFK mover for idle TeamSpeak members.',
    version: OFFICIAL_VERSION,
    ...OFFICIAL,
    platforms: ['discord', 'teamspeak'],
    permissions: [
      'platform.channel.manage',
      'platform.member.move',
      'platform.member.read',
      'platform.structure.read',
      'platform.voice.read',
      'core.storage',
    ],
    events: ['voice.state'],
    commands: [],
    config: {
      fields: {
        roomsEnabled: {
          type: 'boolean',
          label: 'Temporary voice rooms',
          description:
            'Joining the lobby creates a voice channel, which is deleted once empty.',
          default: false,
        },
        lobbyChannelId: {
          type: 'id',
          idKind: 'channel',
          label: 'Lobby channel',
          description: 'Members who join this voice channel get a room.',
          default: null,
        },
        parentChannelId: {
          type: 'id',
          idKind: 'channel',
          label: 'Category / parent channel',
          description:
            'Where rooms are created. Empty: the same place as the lobby. Discord: a category; new rooms take its permissions, not the lobby’s.',
          default: null,
        },
        nameTemplate: {
          type: 'string',
          label: 'Room name',
          description: 'Cut to 100 characters on Discord and 40 on TeamSpeak.',
          default: '{user}’s room',
          template: true,
          maxLength: 100,
        },
        userLimit: {
          type: 'integer',
          label: 'User limit',
          description: '0 for no limit.',
          default: 0,
          min: 0,
          max: 99,
        },
        maxRooms: {
          type: 'integer',
          label: 'Rooms at once',
          default: 10,
          min: 1,
          max: MAX_ROOMS,
        },
        roomsPerMember: {
          type: 'integer',
          label: 'Rooms per member per 10 minutes',
          default: 3,
          min: 1,
          max: 20,
        },
        afkEnabled: {
          type: 'boolean',
          label: 'AFK mover',
          description:
            'TeamSpeak only. Discord does not report how long a member has been idle, so nobody is moved there.',
          default: false,
        },
        afkChannelId: {
          type: 'id',
          idKind: 'channel',
          label: 'AFK channel',
          default: null,
        },
        afkMinutes: {
          type: 'integer',
          label: 'Idle minutes before moving',
          default: 30,
          min: 1,
          max: 1440,
        },
        afkExemptRoleIds: {
          type: 'id-list',
          idKind: 'role',
          label: 'Exempt roles / server groups',
          default: [],
          maxItems: 25,
        },
        afkExemptChannelIds: {
          type: 'id-list',
          idKind: 'channel',
          label: 'Exempt channels',
          default: [],
          maxItems: 50,
        },
      },
      sections: [
        {
          title: 'Voice rooms',
          fields: [
            'roomsEnabled',
            'lobbyChannelId',
            'parentChannelId',
            'nameTemplate',
            'userLimit',
            'maxRooms',
            'roomsPerMember',
          ],
        },
        {
          title: 'AFK mover (TeamSpeak)',
          fields: [
            'afkEnabled',
            'afkChannelId',
            'afkMinutes',
            'afkExemptRoleIds',
            'afkExemptChannelIds',
          ],
        },
      ],
    },
    resources: { storageKeys: 2000 },
    tickIntervalSeconds: 60,
    tier: 'free',
  },
  events: {
    'voice.state': async (ctx, event) => {
      const joined = event.channel?.externalId ?? null;
      const left = event.previousChannel?.externalId ?? null;
      if (joined === left) return;
      const { roomsEnabled, lobbyChannelId } = ctx.config;
      let used: string | null = null;
      // The lobby comes first, so someone stepping back into it is returned to the room they just left.
      if (
        roomsEnabled &&
        lobbyChannelId &&
        joined === lobbyChannelId &&
        !event.member.isBot
      )
        used = await openRoom(ctx, event.member, lobbyChannelId);
      if (left && left !== used) await release(ctx, left);
    },
  },
  // Runs while rooms are switched off too, so existing rooms are still cleared away.
  onTick: async (ctx) => {
    await sweep(ctx).catch((e: unknown) =>
      ctx.log.warn('Voice room clean-up failed.', { error: errorText(e) }),
    );
    await moveIdle(ctx);
  },
};
