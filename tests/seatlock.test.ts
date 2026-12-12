import { describe, expect, it, vi } from "vitest";
import { createSeatLock, kvStore, memoryStore, normalizeGpu, scoreDevice, type DeviceSignals } from "../src/index";

const mk = (o: Parameters<typeof createSeatLock>[0] = {}) => createSeatLock({ store: memoryStore(), ...o });

const UA = {
  winChrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  winEdge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
  winFirefox: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
  android: "Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
};

const fonts = ["Arial", "Calibri", "Cambria", "Consolas", "Segoe UI", "Tahoma", "Times New Roman", "Verdana", "Nirmala UI", "Vrinda"];

const laptopChrome: DeviceSignals = {
  screen: "1920x1080", colorDepth: 24, cores: 8, memory: 8, timezone: "Asia/Dhaka", touch: false, fonts,
  gpu: "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Laptop GPU (0x00002560) Direct3D11 vs_5_0 ps_5_0, D3D11)",
};
const laptopFirefox: DeviceSignals = {
  screen: "1920x1080", colorDepth: 24, cores: 8, timezone: "Asia/Dhaka", touch: false, fonts: fonts.slice(0, 9),
  gpu: "NVIDIA GeForce RTX 3060 Laptop GPU/PCIe/SSE2, or similar",
};
const otherPc: DeviceSignals = {
  screen: "1366x768", colorDepth: 24, cores: 4, memory: 4, timezone: "Asia/Dhaka", touch: false, fonts,
  gpu: "ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11)",
};
const phone: DeviceSignals = { screen: "915x412", cores: 8, timezone: "Asia/Dhaka", touch: true, gpu: "Adreno (TM) 710" };

function clock() {
  let t = 1_700_000_000_000;
  return { now: () => t, tick: (ms = 1000) => (t += ms) };
}

describe("gpu normalisation", () => {
  it("matches Chrome and Firefox strings for the same GPU", () => {
    const a = normalizeGpu(laptopChrome.gpu);
    const b = normalizeGpu(laptopFirefox.gpu);
    expect(a.vendor).toBe("nvidia");
    expect(b.vendor).toBe("nvidia");
    expect(a.model).toContain("3060");
    expect(b.model).toContain("3060");
  });
});

describe("claim + limit", () => {
  it("allows 2 devices and logs out the oldest on the 3rd", async () => {
    const c = clock();
    const onEvict = vi.fn();
    const sl = mk({ now: c.now, onEvict });
    const a = await sl.claim({ userId: "u", browserId: "b1", userAgent: UA.winChrome, ip: "1.1.1.1", signals: laptopChrome });
    c.tick();
    const b = await sl.claim({ userId: "u", browserId: "b2", userAgent: UA.android, ip: "2.2.2.2", signals: phone });
    c.tick();
    expect(a.status).toBe("ok");
    expect(b.status).toBe("ok");
    const third = await sl.claim({ userId: "u", browserId: "b3", userAgent: UA.mac, ip: "3.3.3.3", signals: {} });
    expect(third.status === "ok" && third.evicted.length).toBe(1);
    expect(await sl.verify("u", "b1")).toBe("revoked");
    expect(await sl.verify("u", "b2")).toBe("active");
    expect(await sl.verify("u", "b3")).toBe("active");
    expect(onEvict).toHaveBeenCalledOnce();
    expect(onEvict.mock.calls[0][0].browsers[0].browserId).toBe("b1");
  });

  it("evict-idle logs out the least recently used device", async () => {
    const c = clock();
    const sl = mk({ now: c.now, onLimit: "evict-idle", touchInterval: 0 });
    await sl.claim({ userId: "u", browserId: "b1", userAgent: UA.winChrome, ip: "1.1.1.1" });
    c.tick();
    await sl.claim({ userId: "u", browserId: "b2", userAgent: UA.android, ip: "2.2.2.2" });
    c.tick();
    await sl.verify("u", "b1"); // b1 used again
    c.tick();
    await sl.claim({ userId: "u", browserId: "b3", userAgent: UA.mac, ip: "3.3.3.3" });
    expect(await sl.verify("u", "b1")).toBe("active");
    expect(await sl.verify("u", "b2")).toBe("revoked");
  });

  it("reject mode refuses and lists devices", async () => {
    const sl = mk({ maxDevices: 1, onLimit: "reject" });
    await sl.claim({ userId: "u", browserId: "b1", userAgent: UA.winChrome });
    const r = await sl.claim({ userId: "u", browserId: "b2", userAgent: UA.android });
    expect(r.status).toBe("limit");
    expect(r.status === "limit" && r.devices[0].label).toBe("Windows · Chrome");
  });

  it("re-claiming the same browser does not use a new seat", async () => {
    const sl = mk({ maxDevices: 1 });
    await sl.claim({ userId: "u", browserId: "b1", userAgent: UA.winChrome });
    const r = await sl.claim({ userId: "u", browserId: "b1", userAgent: UA.winChrome });
    expect(r.status === "ok" && r.newDevice).toBe(false);
    expect(await sl.list("u")).toHaveLength(1);
  });
});

describe("same machine, several browsers", () => {
  it("groups Chrome + Firefox + Edge on one laptop into one device", async () => {
    const sl = mk();
    await sl.claim({ userId: "u", browserId: "chrome", userAgent: UA.winChrome, ip: "103.1.2.3", signals: laptopChrome });
    await sl.claim({ userId: "u", browserId: "firefox", userAgent: UA.winFirefox, ip: "103.1.2.3", signals: laptopFirefox });
    await sl.claim({ userId: "u", browserId: "edge", userAgent: UA.winEdge, ip: "103.1.2.3", signals: laptopChrome });
    const list = await sl.list("u", "firefox");
    expect(list).toHaveLength(1);
    expect(list[0].label).toBe("Windows · Chrome, Firefox, Edge");
    expect(list[0].current).toBe(true);
  });

  it("keeps a different PC on the same Wi-Fi as a separate device", async () => {
    const sl = mk();
    await sl.claim({ userId: "u", browserId: "a", userAgent: UA.winChrome, ip: "103.1.2.3", signals: laptopChrome });
    await sl.claim({ userId: "u", browserId: "b", userAgent: UA.winFirefox, ip: "103.1.2.3", signals: otherPc });
    expect(await sl.list("u")).toHaveLength(2);
  });

  it("does not group across networks (a faked fingerprint elsewhere still costs a seat)", async () => {
    const sl = mk();
    await sl.claim({ userId: "u", browserId: "a", userAgent: UA.winChrome, ip: "103.1.2.3", signals: laptopChrome });
    await sl.claim({ userId: "u", browserId: "b", userAgent: UA.winChrome, ip: "45.9.9.9", signals: laptopChrome });
    expect(await sl.list("u")).toHaveLength(2);
  });

  it("falls back to one seat per browser when signals are missing", async () => {
    const sl = mk();
    await sl.claim({ userId: "u", browserId: "a", userAgent: UA.winChrome, ip: "103.1.2.3", signals: laptopChrome });
    await sl.claim({ userId: "u", browserId: "b", userAgent: UA.winFirefox, ip: "103.1.2.3", signals: {} });
    expect(await sl.list("u")).toHaveLength(2);
  });

  it("caps browsers per device", async () => {
    const sl = mk({ maxBrowsersPerDevice: 2 });
    const c = { userId: "u", userAgent: UA.winChrome, ip: "103.1.2.3", signals: laptopChrome };
    await sl.claim({ ...c, browserId: "a" });
    await sl.claim({ ...c, browserId: "b" });
    const r = await sl.claim({ ...c, browserId: "c" });
    expect(r.status === "ok" && r.evicted.length).toBe(1);
    expect((await sl.list("u"))[0].browsers).toHaveLength(2);
  });

  it("crossBrowser:false counts every browser", async () => {
    const sl = mk({ crossBrowser: false });
    await sl.claim({ userId: "u", browserId: "a", userAgent: UA.winChrome, ip: "103.1.2.3", signals: laptopChrome });
    await sl.claim({ userId: "u", browserId: "b", userAgent: UA.winFirefox, ip: "103.1.2.3", signals: laptopFirefox });
    expect(await sl.list("u")).toHaveLength(2);
  });

  it("scores same subnet IPv6", () => {
    const device = { deviceId: "d", os: "Windows", signals: laptopChrome, ip: "2001:db8:1:2::10", browsers: [], createdAt: 0, lastSeenAt: 0 };
    expect(scoreDevice({ os: "Windows", ip: "2001:db8:1:2:abcd::1", signals: laptopFirefox }, device, { threshold: 0.8, ipMatch: "subnet" })).toBeGreaterThan(0.8);
  });
});

describe("revocation", () => {
  it("remote logout + ack lets a fresh login claim again", async () => {
    const sl = mk();
    await sl.claim({ userId: "u", browserId: "a", userAgent: UA.winChrome });
    const r = await sl.claim({ userId: "u", browserId: "b", userAgent: UA.android });
    const list = await sl.list("u", "b");
    const other = list.find((d) => !d.current)!;
    expect(await sl.revokeDevice("u", other.deviceId)).toBe(true);
    expect(r.status).toBe("ok");
    expect(await sl.verify("u", "a")).toBe("revoked");
    expect((await sl.claim({ userId: "u", browserId: "a", userAgent: UA.winChrome })).status).toBe("revoked");
    await sl.acknowledge("u", "a");
    expect(await sl.verify("u", "a")).toBe("unknown");
    expect((await sl.claim({ userId: "u", browserId: "a", userAgent: UA.winChrome })).status).toBe("ok");
  });

  it("with sessionRef, the kicked session stays refused until a new login", async () => {
    const sl = mk({ maxDevices: 1 });
    await sl.claim({ userId: "u", browserId: "a", sessionRef: "s1", userAgent: UA.winChrome });
    await sl.claim({ userId: "u", browserId: "b", sessionRef: "s2", userAgent: UA.android });
    await sl.acknowledge("u", "a");
    expect((await sl.claim({ userId: "u", browserId: "a", sessionRef: "s1", userAgent: UA.winChrome })).status).toBe("revoked");
    expect((await sl.claim({ userId: "u", browserId: "a", sessionRef: "s3", userAgent: UA.winChrome })).status).toBe("ok");
    expect(await sl.verify("u", "b")).toBe("revoked");
  });

  it("revokeOthers keeps only this device; release frees a seat", async () => {
    const sl = mk({ maxDevices: 3 });
    for (const [id, ua] of [["a", UA.winChrome], ["b", UA.android], ["c", UA.mac]]) await sl.claim({ userId: "u", browserId: id, userAgent: ua });
    expect(await sl.revokeOthers("u", "b")).toBe(2);
    expect(await sl.list("u")).toHaveLength(1);
    await sl.release("u", "b");
    expect(await sl.list("u")).toHaveLength(0);
    expect(await sl.verify("u", "b")).toBe("unknown");
  });
});

describe("kvStore", () => {
  it("persists through a string key-value store", async () => {
    const m = new Map<string, string>();
    const store = kvStore({ get: (k) => m.get(k), set: (k, v) => void m.set(k, v), del: (k) => void m.delete(k) });
    const sl = mk({ store, maxDevices: 1 });
    await sl.claim({ userId: "u1", browserId: "a", userAgent: UA.winChrome });
    expect([...m.keys()]).toEqual(["seatlock:u1"]);
    const sl2 = mk({ store, maxDevices: 1 });
    expect(await sl2.verify("u1", "a")).toBe("active");
  });
});
