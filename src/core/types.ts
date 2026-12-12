/**
 * Signals collected in the browser by `collectDeviceSignals()` (seatlock/client).
 * Every field is optional: browsers hide some of them, and all of them are
 * client-supplied, so treat them as hints, never as proof.
 */
export interface DeviceSignals {
  /** Screen size in CSS pixels, e.g. "1920x1080". */
  screen?: string;
  /** Colour depth, e.g. 24. */
  colorDepth?: number;
  /** navigator.hardwareConcurrency */
  cores?: number;
  /** navigator.deviceMemory (Chromium only). */
  memory?: number;
  /** IANA time zone, e.g. "Asia/Dhaka". */
  timezone?: string;
  /** Unmasked WebGL renderer string, e.g. "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 ...)". */
  gpu?: string;
  /** Installed fonts detected from a fixed probe list. */
  fonts?: string[];
  /** navigator.maxTouchPoints > 0 */
  touch?: boolean;
  /** navigator.platform (deprecated but still useful). */
  platform?: string;
}

/** One browser (one cookie jar) on a device. */
export interface BrowserRecord {
  /** Random id kept in an httpOnly cookie. */
  browserId: string;
  /** Browser name parsed from the user agent, e.g. "Chrome". */
  browser: string;
  userAgent?: string;
  /** Your auth library's session id/token for this browser, used to log it out server-side on eviction. */
  sessionRef?: string;
  createdAt: number;
  lastSeenAt: number;
}

/** A physical device: one or more browsers that look like the same machine. */
export interface DeviceRecord {
  deviceId: string;
  /** OS parsed from the user agent, e.g. "Windows". */
  os: string;
  signals: DeviceSignals;
  ip?: string;
  browsers: BrowserRecord[];
  createdAt: number;
  lastSeenAt: number;
}

export interface RevokedEntry {
  revokedAt: number;
  sessionRef?: string;
  reason: "evicted" | "revoked";
}

/** Everything seatlock stores for one user. */
export interface UserSeats {
  devices: DeviceRecord[];
  /** browserId -> why and when it was logged out. */
  revoked: Record<string, RevokedEntry>;
}

/**
 * Storage backend. `update` must apply `fn` to the current value and save the
 * result. Make it atomic if you can (a transaction / Redis WATCH); the bundled
 * stores are atomic per process only.
 */
export interface SeatStore {
  get(userId: string): Promise<UserSeats | null>;
  update<T>(userId: string, fn: (current: UserSeats) => { next: UserSeats; result: T }): Promise<T>;
}

export type SeatStatus = "active" | "revoked" | "unknown";

export interface EvictedDevice {
  userId: string;
  device: DeviceRecord;
  /** Browsers that were logged out (the whole device, or the oldest browser on a full device). */
  browsers: BrowserRecord[];
  reason: "evicted" | "revoked";
}

export interface ClaimInput {
  userId: string;
  browserId: string;
  userAgent?: string;
  ip?: string;
  signals?: DeviceSignals;
  sessionRef?: string;
}

export type ClaimResult =
  | { status: "ok"; deviceId: string; newDevice: boolean; evicted: EvictedDevice[] }
  | { status: "revoked" }
  | { status: "limit"; devices: DeviceView[] };

export interface DeviceView {
  deviceId: string;
  os: string;
  /** e.g. "Windows · Chrome, Firefox" */
  label: string;
  ip?: string;
  current: boolean;
  createdAt: number;
  lastSeenAt: number;
  browsers: { browser: string; current: boolean; createdAt: number; lastSeenAt: number }[];
}
