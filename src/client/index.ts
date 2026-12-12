import type { DeviceSignals, DeviceView } from "../core/types";

export type { DeviceSignals, DeviceView };

// Fonts that come with an OS or common software. What is installed is a
// property of the machine, so every browser on it should see roughly the same set.
const PROBE_FONTS = [
  "Arial", "Arial Black", "Bahnschrift", "Calibri", "Cambria", "Candara", "Comic Sans MS", "Consolas",
  "Constantia", "Corbel", "Courier New", "Ebrima", "Franklin Gothic Medium", "Gabriola", "Gadugi",
  "Georgia", "Impact", "Ink Free", "Leelawadee UI", "Lucida Console", "Lucida Sans Unicode",
  "Malgun Gothic", "Microsoft Himalaya", "Microsoft YaHei", "MS Gothic", "Nirmala UI", "Palatino Linotype",
  "Segoe Print", "Segoe Script", "Segoe UI", "Segoe UI Emoji", "SimSun", "Sitka Small", "Sylfaen",
  "Tahoma", "Times New Roman", "Trebuchet MS", "Verdana", "Yu Gothic",
  "Helvetica Neue", "Avenir", "Avenir Next", "Menlo", "Monaco", "Futura", "Geneva", "Gill Sans",
  "Optima", "Didot", "American Typewriter", "Baskerville", "Chalkboard", "Hoefler Text", "Marker Felt",
  "SF Pro", "PingFang SC", "Hiragino Sans",
  "DejaVu Sans", "DejaVu Serif", "Liberation Sans", "Liberation Mono", "Ubuntu", "Ubuntu Mono",
  "Noto Sans", "Noto Serif", "Cantarell", "Droid Sans", "Roboto",
  "Kalpurush", "SolaimanLipi", "Siyam Rupali", "Vrinda", "Shonar Bangla", "Nikosh",
  "Adobe Garamond Pro", "Myriad Pro", "Minion Pro",
];

function detectFonts(): string[] {
  try {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) return [];
    const text = "mmmmmmmmmmlli1WWগ্রন্থ";
    const bases = ["monospace", "sans-serif", "serif"] as const;
    const base: Record<string, number> = {};
    for (const b of bases) {
      ctx.font = `72px ${b}`;
      base[b] = ctx.measureText(text).width;
    }
    return PROBE_FONTS.filter((f) =>
      bases.some((b) => {
        ctx.font = `72px "${f}", ${b}`;
        return ctx.measureText(text).width !== base[b];
      }),
    );
  } catch {
    return [];
  }
}

function detectGpu(): string | undefined {
  try {
    const canvas = document.createElement("canvas");
    const gl = (canvas.getContext("webgl") ?? canvas.getContext("experimental-webgl")) as WebGLRenderingContext | null;
    if (!gl) return undefined;
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return typeof renderer === "string" ? renderer : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Collect machine-level signals that stay mostly the same across browsers
 * on one computer (screen, GPU, fonts, CPU cores, time zone...).
 * No permissions, no storage, no network.
 */
export function collectDeviceSignals(): DeviceSignals {
  if (typeof window === "undefined") return {};
  const nav = navigator as Navigator & { deviceMemory?: number };
  const s = window.screen;
  // Use the larger side first so rotating a phone does not change it.
  const w = Math.max(s.width, s.height);
  const h = Math.min(s.width, s.height);
  return {
    screen: `${w}x${h}`,
    colorDepth: s.colorDepth || undefined,
    cores: nav.hardwareConcurrency || undefined,
    memory: nav.deviceMemory || undefined,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    gpu: detectGpu(),
    fonts: detectFonts(),
    touch: nav.maxTouchPoints > 0,
    platform: nav.platform || undefined,
  };
}

export type SeatState = "active" | "limit" | "revoked" | "unknown" | "signed-out" | "released" | "ok";

export interface SeatResponse {
  status: SeatState;
  maxDevices?: number;
  devices?: DeviceView[];
  deviceId?: string;
  /** How many devices/browsers this claim logged out. */
  evicted?: number;
  error?: string;
}

/** Small fetch wrapper for the seatlock endpoint. */
export function seatClient(endpoint = "/api/seatlock") {
  async function post(body: unknown): Promise<SeatResponse> {
    const res = await fetch(endpoint, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", "x-seatlock": "1" },
      body: JSON.stringify(body),
    });
    return (await res.json()) as SeatResponse;
  }
  return {
    async status(): Promise<SeatResponse> {
      const res = await fetch(endpoint, { credentials: "same-origin", cache: "no-store" });
      return (await res.json()) as SeatResponse;
    },
    claim: () => post({ action: "claim", signals: collectDeviceSignals() }),
    revoke: (deviceId: string) => post({ action: "revoke", deviceId }),
    revokeOthers: () => post({ action: "revoke-others" }),
    /** Call before signing out so the seat is freed. */
    release: () => post({ action: "release" }),
    ack: () => post({ action: "ack" }),
  };
}
