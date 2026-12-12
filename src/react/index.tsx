"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { seatClient, type DeviceView, type SeatState } from "../client/index";

export type { DeviceView, SeatState };

export interface UseSeatLockOptions {
  /** Your seatlock route. Default "/api/seatlock". */
  endpoint?: string;
  /** Re-check every N ms (also on tab focus). Default 60000. 0 = only on focus. */
  interval?: number;
  /** This browser was logged out by a newer login or a remote logout. Sign out here. */
  onRevoked?: () => void;
  /** onLimit is "reject" and all seats are taken. Show the device list so the user can free one. */
  onLimit?: (devices: DeviceView[]) => void;
  /** Set false to pause (e.g. while signed out). Default true. */
  enabled?: boolean;
}

export interface UseSeatLock {
  status: SeatState | "loading" | "error";
  devices: DeviceView[];
  maxDevices?: number;
  refresh: () => Promise<void>;
  /** Log out another device. */
  revoke: (deviceId: string) => Promise<void>;
  revokeOthers: () => Promise<void>;
  /** Free this browser's seat. Call right before your signOut(). */
  release: () => Promise<void>;
}

/**
 * Claims a seat for this browser after login, keeps checking it, and calls
 * onRevoked when another login pushed this browser out.
 */
export function useSeatLock(opts: UseSeatLockOptions = {}): UseSeatLock {
  const { endpoint = "/api/seatlock", interval = 60_000, enabled = true } = opts;
  const client = useMemo(() => seatClient(endpoint), [endpoint]);
  const [status, setStatus] = useState<UseSeatLock["status"]>("loading");
  const [devices, setDevices] = useState<DeviceView[]>([]);
  const [maxDevices, setMax] = useState<number>();
  const cb = useRef(opts);
  cb.current = opts;
  const busy = useRef(false);
  const revokedFired = useRef(false);

  const apply = useCallback(
    async (r: Awaited<ReturnType<typeof client.status>>) => {
      if (r.maxDevices) setMax(r.maxDevices);
      if (r.devices) setDevices(r.devices);
      if (r.status === "unknown") {
        // Signed in but no seat yet (fresh login): claim one.
        r = await client.claim();
        if (r.maxDevices) setMax(r.maxDevices);
        if (r.devices) setDevices(r.devices);
      }
      setStatus(r.status);
      if (r.status === "revoked" && !revokedFired.current) {
        revokedFired.current = true;
        await client.ack().catch(() => undefined);
        cb.current.onRevoked?.();
      }
      if (r.status === "limit") cb.current.onLimit?.(r.devices ?? []);
      if (r.status === "active") revokedFired.current = false;
    },
    [client],
  );

  const refresh = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      await apply(await client.status());
    } catch {
      setStatus("error");
    } finally {
      busy.current = false;
    }
  }, [apply, client]);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
    const onFocus = () => document.visibilityState === "visible" && void refresh();
    document.addEventListener("visibilitychange", onFocus);
    window.addEventListener("focus", onFocus);
    const t = interval > 0 ? window.setInterval(() => void refresh(), interval) : undefined;
    return () => {
      document.removeEventListener("visibilitychange", onFocus);
      window.removeEventListener("focus", onFocus);
      if (t) window.clearInterval(t);
    };
  }, [enabled, interval, refresh]);

  const revoke = useCallback(
    async (deviceId: string) => {
      const r = await client.revoke(deviceId);
      if (r.devices) setDevices(r.devices);
      // A seat just opened: if we were waiting for one, take it.
      if (r.status === "unknown") await apply(r);
      else setStatus(r.status);
    },
    [apply, client],
  );

  const revokeOthers = useCallback(async () => {
    const r = await client.revokeOthers();
    if (r.status === "unknown") await apply(r);
    else {
      if (r.devices) setDevices(r.devices);
      setStatus(r.status);
    }
  }, [apply, client]);

  const release = useCallback(async () => {
    await client.release().catch(() => undefined);
    setStatus("released");
    setDevices([]);
  }, [client]);

  return { status, devices, maxDevices, refresh, revoke, revokeOthers, release };
}

export interface SeatGuardProps extends UseSeatLockOptions {
  children?: ReactNode;
}

/** Drop inside your signed-in layout. Renders children as-is. */
export function SeatGuard({ children, ...opts }: SeatGuardProps) {
  useSeatLock(opts);
  return <>{children}</>;
}

function ago(t: number): string {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 90) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

export interface DeviceListProps {
  seat: UseSeatLock;
  className?: string;
  /** Text overrides, e.g. for Bangla. */
  labels?: Partial<{ title: string; thisDevice: string; logout: string; logoutOthers: string; lastActive: string }>;
}

/** Unstyled "active devices" list with remote logout. Style it with className / data attributes. */
export function DeviceList({ seat, className, labels = {} }: DeviceListProps) {
  const l = { title: "Active devices", thisDevice: "This device", logout: "Log out", logoutOthers: "Log out all other devices", lastActive: "Last active", ...labels };
  const [pending, setPending] = useState<string>();
  const run = async (id: string, fn: () => Promise<void>) => {
    setPending(id);
    try {
      await fn();
    } finally {
      setPending(undefined);
    }
  };
  return (
    <div className={className} data-seatlock="devices">
      <h3>
        {l.title}
        {seat.maxDevices ? ` (${seat.devices.length}/${seat.maxDevices})` : null}
      </h3>
      <ul>
        {seat.devices.map((d) => (
          <li key={d.deviceId} data-current={d.current || undefined}>
            <strong>{d.label}</strong>
            {d.current ? <span data-seatlock="badge"> · {l.thisDevice}</span> : null}
            <div>
              {l.lastActive}: {ago(d.lastSeenAt)}
              {d.ip ? ` · ${d.ip}` : null}
            </div>
            {!d.current ? (
              <button type="button" disabled={pending === d.deviceId} onClick={() => run(d.deviceId, () => seat.revoke(d.deviceId))}>
                {l.logout}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {seat.devices.some((d) => !d.current) && seat.status === "active" ? (
        <button type="button" disabled={pending === "*"} onClick={() => run("*", seat.revokeOthers)}>
          {l.logoutOthers}
        </button>
      ) : null}
    </div>
  );
}
