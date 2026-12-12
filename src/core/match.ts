import type { DeviceRecord, DeviceSignals } from "./types";

export function parseOs(ua = ""): string {
  if (/CrOS/.test(ua)) return "ChromeOS";
  if (/Android/.test(ua)) return "Android";
  if (/iPhone|iPad|iPod/.test(ua)) return "iOS";
  if (/Windows/.test(ua)) return "Windows";
  if (/Mac OS X|Macintosh/.test(ua)) return "macOS";
  if (/Linux/.test(ua)) return "Linux";
  return "Unknown";
}

export function parseBrowser(ua = ""): string {
  if (/Edg\//.test(ua)) return "Edge";
  if (/OPR\/|Opera/.test(ua)) return "Opera";
  if (/SamsungBrowser/.test(ua)) return "Samsung Internet";
  if (/Brave/.test(ua)) return "Brave";
  if (/Firefox\/|FxiOS/.test(ua)) return "Firefox";
  if (/Chrome\/|CriOS/.test(ua)) return "Chrome";
  if (/Safari\//.test(ua)) return "Safari";
  return "Browser";
}

const GPU_VENDORS = ["nvidia", "amd", "radeon", "intel", "apple", "qualcomm", "adreno", "mali", "arm", "powervr"] as const;
const VENDOR_ALIAS: Record<string, string> = { radeon: "amd", adreno: "qualcomm", mali: "arm" };

/**
 * Chrome, Edge, Firefox and Safari describe the same GPU differently
 * (ANGLE wrappers, driver ids, "or similar"). Reduce it to vendor + model.
 */
export function normalizeGpu(raw?: string): { vendor?: string; model: string } {
  if (!raw) return { model: "" };
  let s = raw.toLowerCase();
  s = s.replace(/^angle\s*\(/, "").replace(/\)\s*$/, "");
  s = s.replace(/\(0x[0-9a-f]+\)/g, " ");
  s = s.replace(/direct3d\d*\w*|d3d\d+|vs_\d_\d|ps_\d_\d|opengl[\w. ]*|vulkan[\w. ]*|metal[\w. -]*|, or similar|\(r\)|\(tm\)|graphics|series|gpu|renderer/g, " ");
  s = s.replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
  const words = s.split(" ");
  const vendorWord = words.find((w) => (GPU_VENDORS as readonly string[]).includes(w));
  const vendor = vendorWord ? VENDOR_ALIAS[vendorWord] ?? vendorWord : undefined;
  const skip = new Set<string>([...GPU_VENDORS, "inc", "corporation", "corp", "geforce", "google", "llvmpipe", "swiftshader"]);
  const model = [...new Set(words.filter((w) => !skip.has(w)))].join(" ");
  return { vendor, model };
}

function gpuSimilarity(a?: string, b?: string): number | undefined {
  if (!a || !b) return undefined;
  const x = normalizeGpu(a);
  const y = normalizeGpu(b);
  if (!x.vendor || !y.vendor) return x.model && x.model === y.model ? 1 : undefined;
  if (x.vendor !== y.vendor) return 0;
  const xs = new Set(x.model.split(" ").filter(Boolean));
  const ys = y.model.split(" ").filter(Boolean);
  // Model numbers (e.g. 3060, 620, m1) are the strongest part.
  const xNums = [...xs].filter((w) => /\d/.test(w));
  const yNums = ys.filter((w) => /\d/.test(w));
  if (xNums.length && yNums.length) return xNums.some((w) => yNums.includes(w)) ? 1 : 0;
  // Safari only says "Apple GPU"; same vendor is weak evidence.
  return 0.5;
}

function jaccard(a?: string[], b?: string[]): number | undefined {
  if (!a?.length || !b?.length) return undefined;
  const x = new Set(a);
  const y = new Set(b);
  let inter = 0;
  for (const v of x) if (y.has(v)) inter++;
  return inter / (x.size + y.size - inter);
}

export function sameNetwork(a: string | undefined, b: string | undefined, mode: IpMatch): boolean {
  if (mode === "ignore") return true;
  if (!a || !b) return false;
  if (a === b) return true;
  if (mode === "exact") return false;
  const v4 = (ip: string) => ip.replace(/^::ffff:/, "");
  const x = v4(a);
  const y = v4(b);
  if (x.includes(".") && y.includes(".")) return x.split(".").slice(0, 3).join(".") === y.split(".").slice(0, 3).join(".");
  if (x.includes(":") && y.includes(":")) {
    const p = (ip: string) => expandV6(ip).slice(0, 4).join(":");
    return p(x) === p(y);
  }
  return false;
}

function expandV6(ip: string): string[] {
  const [head, tail = ""] = ip.split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const fill = ip.includes("::") ? Array(8 - h.length - t.length).fill("0") : [];
  return [...h, ...fill, ...t].map((p) => p.toLowerCase().replace(/^0+(?=.)/, ""));
}

export type IpMatch = "exact" | "subnet" | "ignore";

export interface MatchOptions {
  /** Score (0..1) a browser must reach to join an existing device. Default 0.8. */
  threshold: number;
  /** Network rule for grouping browsers. Default "subnet" (same /24 or /64). */
  ipMatch: IpMatch;
}

export interface MatchCandidate {
  os: string;
  ip?: string;
  signals: DeviceSignals;
}

/**
 * How likely is it that `c` (a new browser) runs on `device`?
 * Returns 0 when a hard rule fails (different OS or network), otherwise the
 * weighted share of signals that agree. Signals one side lacks are skipped,
 * but at least 6 points of evidence (e.g. screen + GPU) are required.
 */
export function scoreDevice(c: MatchCandidate, device: DeviceRecord, opts: MatchOptions): number {
  if (c.os === "Unknown" || c.os !== device.os) return 0;
  if (!sameNetwork(c.ip, device.ip, opts.ipMatch)) return 0;
  const a = c.signals;
  const b = device.signals;
  const checks: [number, number | undefined][] = [
    [3, a.screen && b.screen ? Number(a.screen === b.screen) : undefined],
    [3, gpuSimilarity(a.gpu, b.gpu)],
    [2, (() => { const j = jaccard(a.fonts, b.fonts); return j === undefined ? undefined : j >= 0.7 ? 1 : j >= 0.5 ? 0.5 : 0; })()],
    [1, a.cores && b.cores ? Number(a.cores === b.cores) : undefined],
    [1, a.memory && b.memory ? Number(a.memory === b.memory) : undefined],
    [1, a.timezone && b.timezone ? Number(a.timezone === b.timezone) : undefined],
    [1, a.touch !== undefined && b.touch !== undefined ? Number(a.touch === b.touch) : undefined],
    [1, a.colorDepth && b.colorDepth ? Number(a.colorDepth === b.colorDepth) : undefined],
  ];
  let total = 0;
  let got = 0;
  for (const [w, s] of checks) {
    if (s === undefined) continue;
    total += w;
    got += w * s;
  }
  if (total < 6) return 0;
  return got / total;
}

export function bestDeviceMatch(c: MatchCandidate, devices: DeviceRecord[], opts: MatchOptions): DeviceRecord | undefined {
  let best: DeviceRecord | undefined;
  let bestScore = 0;
  for (const d of devices) {
    const s = scoreDevice(c, d, opts);
    if (s >= opts.threshold && s > bestScore) {
      best = d;
      bestScore = s;
    }
  }
  return best;
}
