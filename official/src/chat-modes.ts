import type { ChatModes } from '@nimauria/yui-sdk';

/** Chat-mode helpers shared by the modules that restrict live chats. */

export type ModeKey = keyof ChatModes;

/** A configurable preset. Anything left "off" here is not touched by the preset. */
export interface ModePreset {
  shield: boolean;
  /** 0 leaves slow mode as it is. */
  slowSeconds: number;
  /** -1 leaves followers-only as it is; 0 admits every follower. */
  followersOnlyMinutes: number;
  subscribersOnly: boolean;
  emoteOnly: boolean;
  uniqueMessages: boolean;
}

export function presetModes(
  preset: ModePreset,
  shieldSupported: boolean,
): ChatModes {
  return {
    ...(preset.shield && shieldSupported ? { shield: true } : {}),
    ...(preset.slowSeconds > 0 ? { slowSeconds: preset.slowSeconds } : {}),
    ...(preset.followersOnlyMinutes >= 0
      ? { followersOnlyMinutes: preset.followersOnlyMinutes }
      : {}),
    ...(preset.subscribersOnly ? { subscribersOnly: true } : {}),
    ...(preset.emoteOnly ? { emoteOnly: true } : {}),
    ...(preset.uniqueMessages ? { uniqueMessages: true } : {}),
  };
}

/** The change that turns off exactly the settings named in `modes`. */
export function releaseModes(modes: ChatModes): ChatModes {
  return {
    ...(modes.shield !== undefined ? { shield: false } : {}),
    ...(modes.slowSeconds !== undefined ? { slowSeconds: null } : {}),
    ...(modes.followersOnlyMinutes !== undefined
      ? { followersOnlyMinutes: null }
      : {}),
    ...(modes.subscribersOnly !== undefined ? { subscribersOnly: false } : {}),
    ...(modes.emoteOnly !== undefined ? { emoteOnly: false } : {}),
    ...(modes.uniqueMessages !== undefined ? { uniqueMessages: false } : {}),
  };
}

export function everyModeOff(shieldSupported: boolean): ChatModes {
  return {
    ...(shieldSupported ? { shield: false } : {}),
    slowSeconds: null,
    followersOnlyMinutes: null,
    subscribersOnly: false,
    emoteOnly: false,
    uniqueMessages: false,
  };
}

const LABEL: Record<ModeKey, string> = {
  shield: 'shield mode',
  slowSeconds: 'slow mode',
  followersOnlyMinutes: 'followers-only',
  subscribersOnly: 'subscribers-only',
  emoteOnly: 'emote-only',
  uniqueMessages: 'unique messages',
};

export function modeLabel(key: ModeKey): string {
  return LABEL[key];
}

export function describeModes(modes: ChatModes): string {
  return (Object.keys(modes) as ModeKey[])
    .map((key) => {
      const value = modes[key];
      if (value === null || value === false) return `${LABEL[key]} off`;
      if (key === 'slowSeconds') return `${LABEL[key]} ${value}s`;
      if (key === 'followersOnlyMinutes') return `${LABEL[key]} (${value} min)`;
      return `${LABEL[key]} on`;
    })
    .join(', ');
}

function errorCode(error: unknown): string {
  return error && typeof error === 'object' && 'code' in error
    ? String((error as { code: unknown }).code)
    : '';
}

export interface ModeOutcome {
  applied: ChatModes;
  failed: { key: ModeKey; code: string }[];
}

/**
 * Applies a change in one call. A platform that rejects the combination as
 * unsupported is then asked setting by setting, so that what it can do still
 * happens. Throws when nothing could be applied.
 */
export async function applyModes(
  set: (modes: ChatModes) => Promise<void>,
  modes: ChatModes,
): Promise<ModeOutcome> {
  try {
    await set(modes);
    return { applied: modes, failed: [] };
  } catch (error) {
    const keys = Object.keys(modes) as ModeKey[];
    if (keys.length < 2 || errorCode(error) !== 'unsupported') throw error;
    const applied: Record<string, unknown> = {};
    const failed: ModeOutcome['failed'] = [];
    for (const key of keys) {
      try {
        await set({ [key]: modes[key] });
        applied[key] = modes[key];
      } catch (single) {
        failed.push({ key, code: errorCode(single) });
      }
    }
    if (!Object.keys(applied).length) throw error;
    return { applied: applied as ChatModes, failed };
  }
}
