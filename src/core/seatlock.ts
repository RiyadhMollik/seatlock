import { bestDeviceMatch, parseBrowser, parseOs, type IpMatch } from "./match";
import { memoryStore } from "./stores";
import type {
  BrowserRecord,
  ClaimInput,
  ClaimResult,
  DeviceRecord,
  DeviceView,
  EvictedDevice,
  SeatStatus,
  SeatStore,
  UserSeats,
} from "./types";

export interface SeatLockOptions {
  /** Max devices per account. Default 2. */
  maxDevices?: number;
  /** Where seats live. Default: in-memory, shared per process (dev / single server only). */
  store?: SeatStore;
  /**
   * What a login past the limit does.
   * - "evict-oldest" (default): log out the device that logged in first.
   * - "evict-idle": log out the device that was used least recently.
   * - "reject": refuse the new login; the user must log out a device first.
   */
  onLimit?: "evict-oldest" | "evict-idle" | "reject";
  /**
   * Group different browsers on one machine into one device using signals
   * from seatlock/client. Default true. false = every browser is its own seat.
   */
  crossBrowser?: boolean;
  /** Score 0..1 needed to treat a browser as an existing device. Default 0.8. */
  matchThreshold?: number;
  /** Network rule for grouping browsers. Default "subnet". */
  ipMatch?: IpMatch;
  /**
   * Max browsers grouped into one device. Caps how far a faked fingerprint
   * can stretch one seat. Beyond it the device's least recently used browser
   * is logged out. Default 3.
   */
  maxBrowsersPerDevice?: number;
  /** Called after browsers are logged out, e.g. to delete their auth sessions. */
  onEvict?: (e: EvictedDevice) => void | Promise<void>;
  /** Only write lastSeenAt on verify() when it is older than this (ms). Default 60s. */
  touchInterval?: number;
  /** Forget revoked browsers after this long (ms). Default 30 days. */
  revokedTtl?: number;
  /** Clock, for tests. */
  now?: () => number;
}

export interface SeatLock {
  readonly maxDevices: number;
  /** Register this browser for the user after login. May log out another device. */
  claim(input: ClaimInput): Promise<ClaimResult>;
  /** Is this browser still allowed in? Call on every protected request. */
  verify(userId: string, browserId: string): Promise<SeatStatus>;
  /** Devices for an "active devices" screen. */
  list(userId: string, currentBrowserId?: string): Promise<DeviceView[]>;
  /** Log out every browser on a device (remote logout). */
  revokeDevice(userId: string, deviceId: string): Promise<boolean>;
  /** Log out every device except the one holding `keepBrowserId`. */
  revokeOthers(userId: string, keepBrowserId: string): Promise<number>;
  /** Normal logout: free this browser's seat. */
  release(userId: string, browserId: string): Promise<void>;
  /** A logged-out browser saw its "revoked" status; forget it so a fresh login can claim again. */
  acknowledge(userId: string, browserId: string): Promise<void>;
}

const empty = (): UserSeats => ({ devices: [], revoked: {} });

function randomId(): string {
  return globalThis.crypto.randomUUID();
}

export function createSeatLock(options: SeatLockOptions = {}): SeatLock {
  const maxDevices = options.maxDevices ?? 2;
  if (!Number.isInteger(maxDevices) || maxDevices < 1) throw new Error("seatlock: maxDevices must be an integer >= 1");
  const store = options.store ?? memoryStore({ global: "default" });
  const onLimit = options.onLimit ?? "evict-oldest";
  const crossBrowser = options.crossBrowser ?? true;
  const matchOpts = { threshold: options.matchThreshold ?? 0.8, ipMatch: options.ipMatch ?? ("subnet" as IpMatch) };
  const maxBrowsers = Math.max(1, options.maxBrowsersPerDevice ?? 3);
  const touchInterval = options.touchInterval ?? 60_000;
  const revokedTtl = options.revokedTtl ?? 30 * 24 * 3600_000;
  const now = options.now ?? Date.now;

  function prune(seats: UserSeats, t: number) {
    for (const [id, r] of Object.entries(seats.revoked)) if (t - r.revokedAt > revokedTtl) delete seats.revoked[id];
  }

  function markRevoked(seats: UserSeats, browsers: BrowserRecord[], t: number, reason: "evicted" | "revoked") {
    for (const b of browsers) seats.revoked[b.browserId] = { revokedAt: t, sessionRef: b.sessionRef, reason };
  }

  function toView(d: DeviceRecord, current?: string): DeviceView {
    const names = [...new Set(d.browsers.map((b) => b.browser))];
    return {
      deviceId: d.deviceId,
      os: d.os,
      label: `${d.os} · ${names.join(", ")}`,
      ip: d.ip,
      current: !!current && d.browsers.some((b) => b.browserId === current),
      createdAt: d.createdAt,
      lastSeenAt: d.lastSeenAt,
      browsers: d.browsers.map((b) => ({ browser: b.browser, current: b.browserId === current, createdAt: b.createdAt, lastSeenAt: b.lastSeenAt })),
    };
  }

  async function fire(evicted: EvictedDevice[]) {
    if (!options.onEvict) return;
    for (const e of evicted) {
      try {
        await options.onEvict(e);
      } catch (err) {
        console.error("seatlock: onEvict failed", err);
      }
    }
  }

  const clone = (s: UserSeats | null): UserSeats => (s ? structuredClone(s) : empty());

  return {
    maxDevices,

    async claim(input) {
      if (!input.userId || !input.browserId) throw new Error("seatlock: claim needs userId and browserId");
      const result = await store.update<ClaimResult>(input.userId, (cur) => {
        const seats = clone(cur);
        const t = now();
        prune(seats, t);

        const rev = seats.revoked[input.browserId];
        // Same auth session that was kicked out: it must log in again first.
        if (rev && (!input.sessionRef || rev.sessionRef === input.sessionRef)) {
          return { next: seats, result: { status: "revoked" } };
        }
        delete seats.revoked[input.browserId];

        const os = parseOs(input.userAgent);
        const browserName = parseBrowser(input.userAgent);
        const signals = input.signals ?? {};

        // 1. Browser already holds a seat.
        for (const d of seats.devices) {
          const b = d.browsers.find((x) => x.browserId === input.browserId);
          if (b) {
            b.lastSeenAt = t;
            if (input.sessionRef) b.sessionRef = input.sessionRef;
            if (input.userAgent) b.userAgent = input.userAgent;
            d.lastSeenAt = t;
            if (input.ip) d.ip = input.ip;
            if (input.signals) d.signals = { ...d.signals, ...input.signals };
            return { next: seats, result: { status: "ok", deviceId: d.deviceId, newDevice: false, evicted: [] } };
          }
        }

        const browser: BrowserRecord = {
          browserId: input.browserId,
          browser: browserName,
          userAgent: input.userAgent,
          sessionRef: input.sessionRef,
          createdAt: t,
          lastSeenAt: t,
        };
        const evicted: EvictedDevice[] = [];

        // 2. Another browser on a machine we already know.
        const match = crossBrowser ? bestDeviceMatch({ os, ip: input.ip, signals }, seats.devices, matchOpts) : undefined;
        if (match) {
          match.browsers.push(browser);
          match.lastSeenAt = t;
          if (input.ip) match.ip = input.ip;
          while (match.browsers.length > maxBrowsers) {
            match.browsers.sort((a, b) => a.lastSeenAt - b.lastSeenAt);
            const [old] = match.browsers.splice(0, 1);
            markRevoked(seats, [old], t, "evicted");
            evicted.push({ userId: input.userId, device: structuredClone(match), browsers: [old], reason: "evicted" });
          }
          return { next: seats, result: { status: "ok", deviceId: match.deviceId, newDevice: false, evicted } };
        }

        // 3. A new device: make room if needed.
        if (seats.devices.length >= maxDevices && onLimit === "reject") {
          return { next: seats, result: { status: "limit", devices: seats.devices.map((d) => toView(d)) } };
        }
        while (seats.devices.length >= maxDevices) {
          const key = onLimit === "evict-idle" ? "lastSeenAt" : "createdAt";
          seats.devices.sort((a, b) => a[key] - b[key]);
          const [old] = seats.devices.splice(0, 1);
          markRevoked(seats, old.browsers, t, "evicted");
          evicted.push({ userId: input.userId, device: old, browsers: old.browsers, reason: "evicted" });
        }
        const device: DeviceRecord = {
          deviceId: randomId(),
          os,
          signals,
          ip: input.ip,
          browsers: [browser],
          createdAt: t,
          lastSeenAt: t,
        };
        seats.devices.push(device);
        return { next: seats, result: { status: "ok", deviceId: device.deviceId, newDevice: true, evicted } };
      });
      if (result.status === "ok") await fire(result.evicted);
      return result;
    },

    async verify(userId, browserId) {
      if (!userId || !browserId) return "unknown";
      const seats = await store.get(userId);
      if (!seats) return "unknown";
      const t = now();
      const device = seats.devices.find((d) => d.browsers.some((b) => b.browserId === browserId));
      if (!device) {
        const rev = seats.revoked[browserId];
        return rev && t - rev.revokedAt <= revokedTtl ? "revoked" : "unknown";
      }
      const b = device.browsers.find((x) => x.browserId === browserId)!;
      if (t - b.lastSeenAt >= touchInterval) {
        await store.update(userId, (cur) => {
          const next = clone(cur);
          for (const d of next.devices)
            for (const x of d.browsers)
              if (x.browserId === browserId) {
                x.lastSeenAt = t;
                d.lastSeenAt = Math.max(d.lastSeenAt, t);
              }
          return { next, result: undefined };
        });
      }
      return "active";
    },

    async list(userId, currentBrowserId) {
      const seats = await store.get(userId);
      if (!seats) return [];
      return [...seats.devices].sort((a, b) => b.lastSeenAt - a.lastSeenAt).map((d) => toView(d, currentBrowserId));
    },

    async revokeDevice(userId, deviceId) {
      const removed = await store.update(userId, (cur) => {
        const seats = clone(cur);
        const i = seats.devices.findIndex((d) => d.deviceId === deviceId);
        if (i < 0) return { next: seats, result: undefined };
        const [d] = seats.devices.splice(i, 1);
        markRevoked(seats, d.browsers, now(), "revoked");
        return { next: seats, result: d };
      });
      if (removed) await fire([{ userId, device: removed, browsers: removed.browsers, reason: "revoked" }]);
      return !!removed;
    },

    async revokeOthers(userId, keepBrowserId) {
      const removed = await store.update(userId, (cur) => {
        const seats = clone(cur);
        const t = now();
        const out: DeviceRecord[] = [];
        seats.devices = seats.devices.filter((d) => {
          if (d.browsers.some((b) => b.browserId === keepBrowserId)) return true;
          out.push(d);
          markRevoked(seats, d.browsers, t, "revoked");
          return false;
        });
        return { next: seats, result: out };
      });
      await fire(removed.map((d) => ({ userId, device: d, browsers: d.browsers, reason: "revoked" as const })));
      return removed.length;
    },

    async release(userId, browserId) {
      await store.update(userId, (cur) => {
        const seats = clone(cur);
        for (const d of seats.devices) d.browsers = d.browsers.filter((b) => b.browserId !== browserId);
        seats.devices = seats.devices.filter((d) => d.browsers.length > 0);
        delete seats.revoked[browserId];
        return { next: seats, result: undefined };
      });
    },

    async acknowledge(userId, browserId) {
      await store.update(userId, (cur) => {
        const seats = clone(cur);
        const rev = seats.revoked[browserId];
        // Keep the record if it is tied to an auth session: that session stays refused.
        if (rev && !rev.sessionRef) delete seats.revoked[browserId];
        return { next: seats, result: undefined };
      });
    },
  };
}
