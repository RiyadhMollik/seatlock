import type { SeatLock } from "./seatlock";
import type { DeviceSignals } from "./types";

export const SEATLOCK_COOKIE = "seatlock_bid";

export interface SeatUser {
  id: string;
  /** Your auth library's session id/token. Lets seatlock refuse a kicked-out session for good and delete it server-side. */
  sessionRef?: string;
}

export interface SeatHandlerOptions {
  seatlock: SeatLock;
  /** Who is logged in for this request? Return null when nobody is. */
  getUser: (req: Request) => Promise<SeatUser | null | undefined> | SeatUser | null | undefined;
  /** Cookie that identifies this browser. Default "seatlock_bid". */
  cookieName?: string;
  /**
   * Read the client IP from proxy headers (cf-connecting-ip, x-vercel-forwarded-for,
   * x-real-ip, x-forwarded-for). Default true. Set false when the app is reached
   * directly, or pass getIp.
   */
  trustProxy?: boolean;
  getIp?: (req: Request) => string | undefined;
}

export function readCookie(header: string | null | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

const ID_RE = /^[A-Za-z0-9-]{16,64}$/;

/** The browser id from a Request's cookies, if it has a valid one. */
export function readBrowserId(req: Request | { headers: Headers }, cookieName = SEATLOCK_COOKIE): string | undefined {
  const v = readCookie(req.headers.get("cookie"), cookieName);
  return v && ID_RE.test(v) ? v : undefined;
}

export function getClientIp(req: Request, trustProxy = true): string | undefined {
  if (!trustProxy) return undefined;
  const h = req.headers;
  const v =
    h.get("cf-connecting-ip") ??
    h.get("x-vercel-forwarded-for")?.split(",")[0] ??
    h.get("x-real-ip") ??
    h.get("x-forwarded-for")?.split(",")[0];
  return v?.trim() || undefined;
}

function json(body: unknown, status = 200, setCookie?: string): Response {
  const headers = new Headers({ "content-type": "application/json", "cache-control": "no-store" });
  if (setCookie) headers.append("set-cookie", setCookie);
  return new Response(JSON.stringify(body), { status, headers });
}

function cleanSignals(input: unknown): DeviceSignals | undefined {
  if (!input || typeof input !== "object") return undefined;
  const s = input as Record<string, unknown>;
  const str = (v: unknown, max = 200) => (typeof v === "string" && v.length <= max ? v : undefined);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 1e6 ? v : undefined);
  return {
    screen: str(s.screen, 20),
    colorDepth: num(s.colorDepth),
    cores: num(s.cores),
    memory: num(s.memory),
    timezone: str(s.timezone, 64),
    gpu: str(s.gpu, 300),
    fonts: Array.isArray(s.fonts) ? s.fonts.filter((f): f is string => typeof f === "string" && f.length < 64).slice(0, 100) : undefined,
    touch: typeof s.touch === "boolean" ? s.touch : undefined,
    platform: str(s.platform, 64),
  };
}

/**
 * One endpoint for everything the browser needs. Works anywhere with the
 * Fetch API Request/Response (Next.js route handlers, Hono, Remix...).
 *
 *   GET  -> { status, maxDevices, devices }
 *   POST { action: "claim", signals } | { action: "revoke", deviceId }
 *        | { action: "revoke-others" } | { action: "release" } | { action: "ack" }
 *
 * POST requires the header `x-seatlock: 1` (sent by seatlock/react), which a
 * cross-site form or simple request cannot set.
 */
export function createSeatHandler(opts: SeatHandlerOptions) {
  const { seatlock } = opts;
  const cookieName = opts.cookieName ?? SEATLOCK_COOKIE;
  const ipOf = opts.getIp ?? ((r: Request) => getClientIp(r, opts.trustProxy ?? true));

  function browserIdFor(req: Request): { id: string; setCookie?: string } {
    const existing = readBrowserId(req, cookieName);
    if (existing) return { id: existing };
    const id = globalThis.crypto.randomUUID();
    const secure = new URL(req.url).protocol === "https:" ? "; Secure" : "";
    return { id, setCookie: `${cookieName}=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=34560000${secure}` };
  }

  async function GET(req: Request): Promise<Response> {
    const { id, setCookie } = browserIdFor(req);
    const user = await opts.getUser(req);
    if (!user) return json({ status: "signed-out" }, 401, setCookie);
    const status = await seatlock.verify(user.id, id);
    const devices = status === "active" ? await seatlock.list(user.id, id) : [];
    return json({ status, maxDevices: seatlock.maxDevices, devices }, 200, setCookie);
  }

  async function POST(req: Request): Promise<Response> {
    if (req.headers.get("x-seatlock") !== "1") return json({ error: "missing x-seatlock header" }, 403);
    const { id, setCookie } = browserIdFor(req);
    const user = await opts.getUser(req);
    if (!user) return json({ status: "signed-out" }, 401, setCookie);

    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return json({ error: "invalid JSON" }, 400, setCookie);
    }

    switch (body.action) {
      case "claim": {
        const r = await seatlock.claim({
          userId: user.id,
          browserId: id,
          sessionRef: user.sessionRef,
          userAgent: req.headers.get("user-agent") ?? undefined,
          ip: ipOf(req),
          signals: cleanSignals(body.signals),
        });
        if (r.status === "revoked") return json({ status: "revoked" }, 200, setCookie);
        if (r.status === "limit") return json({ status: "limit", maxDevices: seatlock.maxDevices, devices: r.devices }, 409, setCookie);
        return json(
          { status: "active", deviceId: r.deviceId, evicted: r.evicted.length, maxDevices: seatlock.maxDevices, devices: await seatlock.list(user.id, id) },
          200,
          setCookie,
        );
      }
      case "revoke":
      case "revoke-others": {
        // A browser that was logged out may not log out others. A signed-in browser
        // without a seat may (e.g. to pick which device to drop when onLimit is "reject").
        if ((await seatlock.verify(user.id, id)) === "revoked") return json({ status: "revoked" }, 403, setCookie);
        if (body.action === "revoke") {
          if (typeof body.deviceId !== "string") return json({ error: "deviceId required" }, 400, setCookie);
          await seatlock.revokeDevice(user.id, body.deviceId);
        } else {
          await seatlock.revokeOthers(user.id, id);
        }
        const now = await seatlock.verify(user.id, id);
        return json({ status: now, maxDevices: seatlock.maxDevices, devices: await seatlock.list(user.id, id) }, 200, setCookie);
      }
      case "release":
        await seatlock.release(user.id, id);
        return json({ status: "released" }, 200, setCookie);
      case "ack":
        await seatlock.acknowledge(user.id, id);
        return json({ status: "ok" }, 200, setCookie);
      default:
        return json({ error: "unknown action" }, 400, setCookie);
    }
  }

  return { GET, POST };
}
