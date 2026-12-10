/**
 * Helpers for modules that keep per-member or per-chat records.
 */

/**
 * A platform id as part of a storage key. TeamSpeak identifiers are base64 and
 * live-chat ids vary, so anything outside the key alphabet is escaped.
 */
export function keyPart(id: string): string {
  return id
    .replace(/[^A-Za-z0-9_-]/g, (c) => `.${c.charCodeAt(0).toString(16)}`)
    .slice(0, 120);
}

export function pick<T>(list: readonly T[]): T {
  return list[Math.floor(Math.random() * list.length)]!;
}

/** Up to `count` different items, in random order. */
export function draw<T>(list: readonly T[], count: number): T[] {
  const pool = [...list];
  const out: T[] = [];
  while (pool.length && out.length < count)
    out.push(...pool.splice(Math.floor(Math.random() * pool.length), 1));
  return out;
}

const queues = new Map<string, Promise<unknown>>();

/** Runs read-then-write work for one key one at a time within this process. */
export function inTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).then(work, work);
  const settled = next.catch(() => undefined);
  queues.set(key, settled);
  void settled.then(() => queues.get(key) === settled && queues.delete(key));
  return next;
}
