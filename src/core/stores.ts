import type { SeatStore, UserSeats } from "./types";

const empty = (): UserSeats => ({ devices: [], revoked: {} });

/**
 * In-memory store. Fine for development and single-process servers.
 * Seats are lost on restart and not shared between serverless instances.
 *
 * With `global` (the default store uses "default"), the data lives on
 * globalThis, so Next.js route handlers and Server Components, which can
 * load separate copies of your modules, still see the same seats.
 */
export function memoryStore(opts: { global?: string } = {}): SeatStore {
  let data = new Map<string, UserSeats>();
  if (opts.global) {
    const g = globalThis as { __seatlockMemory?: Map<string, Map<string, UserSeats>> };
    g.__seatlockMemory ??= new Map();
    const existing = g.__seatlockMemory.get(opts.global);
    if (existing) data = existing;
    else g.__seatlockMemory.set(opts.global, data);
  }
  return {
    async get(userId) {
      const v = data.get(userId);
      return v ? structuredClone(v) : null;
    },
    async update(userId, fn) {
      // Synchronous read-modify-write: atomic within one Node process.
      const { next, result } = fn(structuredClone(data.get(userId) ?? empty()));
      if (next.devices.length === 0 && Object.keys(next.revoked).length === 0) data.delete(userId);
      else data.set(userId, structuredClone(next));
      return result;
    },
  };
}

export interface KeyValue {
  get(key: string): Promise<string | null | undefined> | string | null | undefined;
  set(key: string, value: string): Promise<unknown> | unknown;
  del?(key: string): Promise<unknown> | unknown;
}

/**
 * Store on any string key-value database: Redis, Upstash, Vercel KV,
 * Cloudflare KV, a SQL table with (key, value) columns...
 *
 * Read-modify-write is not atomic across processes. Two logins at the same
 * instant can briefly exceed the limit by one; the next claim corrects it.
 *
 * @example
 * import { Redis } from "@upstash/redis";
 * const redis = Redis.fromEnv();
 * kvStore({ get: (k) => redis.get<string>(k), set: (k, v) => redis.set(k, v) })
 */
export function kvStore(kv: KeyValue, opts: { prefix?: string } = {}): SeatStore {
  const prefix = opts.prefix ?? "seatlock:";
  const read = async (userId: string): Promise<UserSeats | null> => {
    const raw = await kv.get(prefix + userId);
    if (!raw) return null;
    // Some clients (Upstash) auto-parse JSON.
    return (typeof raw === "string" ? JSON.parse(raw) : raw) as UserSeats;
  };
  return {
    get: read,
    async update(userId, fn) {
      const { next, result } = fn((await read(userId)) ?? empty());
      if (next.devices.length === 0 && Object.keys(next.revoked).length === 0 && kv.del) await kv.del(prefix + userId);
      else await kv.set(prefix + userId, JSON.stringify(next));
      return result;
    },
  };
}
