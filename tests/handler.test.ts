import { describe, expect, it } from "vitest";
import { createSeatHandler, createSeatLock, memoryStore } from "../src/index";
import { betterAuthSeatlock } from "../src/better-auth/index";
import { authjsUser, seatlockCallbacks } from "../src/authjs/index";

const mk = (o: Parameters<typeof createSeatLock>[0] = {}) => createSeatLock({ store: memoryStore(), ...o });

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const UA2 = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

function req(method: string, opts: { cookie?: string; body?: unknown; csrf?: boolean; ua?: string; user?: string } = {}) {
  const headers = new Headers({ "user-agent": opts.ua ?? UA, "x-forwarded-for": "103.1.2.3" });
  if (opts.cookie) headers.set("cookie", opts.cookie);
  if (opts.user) headers.set("x-test-user", opts.user);
  if (method === "POST") {
    headers.set("content-type", "application/json");
    if (opts.csrf !== false) headers.set("x-seatlock", "1");
  }
  return new Request("https://example.com/api/seatlock", { method, headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
}

const cookieOf = (res: Response) => res.headers.get("set-cookie")?.split(";")[0];

describe("createSeatHandler", () => {
  const seatlock = mk({ maxDevices: 1 });
  const h = createSeatHandler({ seatlock, getUser: (r) => (r.headers.get("x-test-user") ? { id: r.headers.get("x-test-user")! } : null) });

  it("401 when signed out, but still sets a browser cookie", async () => {
    const res = await h.GET(req("GET"));
    expect(res.status).toBe(401);
    expect(res.headers.get("set-cookie")).toMatch(/seatlock_bid=.+HttpOnly; SameSite=Lax; Max-Age=\d+; Secure/);
  });

  it("refuses POST without the x-seatlock header", async () => {
    const res = await h.POST(req("POST", { user: "u", body: { action: "claim" }, csrf: false }));
    expect(res.status).toBe(403);
  });

  it("claim -> active; second device kicks the first; first sees revoked", async () => {
    const r1 = await h.POST(req("POST", { user: "u", body: { action: "claim", signals: { screen: "1920x1080" } } }));
    const c1 = cookieOf(r1)!;
    expect((await r1.json()).status).toBe("active");
    expect(await (await h.GET(req("GET", { user: "u", cookie: c1 }))).json()).toMatchObject({ status: "active", maxDevices: 1 });

    const r2 = await h.POST(req("POST", { user: "u", ua: UA2, body: { action: "claim" } }));
    const c2 = cookieOf(r2)!;
    expect(await r2.json()).toMatchObject({ status: "active", evicted: 1 });

    expect((await (await h.GET(req("GET", { user: "u", cookie: c1 }))).json()).status).toBe("revoked");
    // A revoked browser cannot log out the others.
    const list = (await (await h.GET(req("GET", { user: "u", cookie: c2 }))).json()).devices;
    const bad = await h.POST(req("POST", { user: "u", cookie: c1, body: { action: "revoke", deviceId: list[0].deviceId } }));
    expect(bad.status).toBe(403);
    // After ack, a fresh login from browser 1 claims again.
    await h.POST(req("POST", { user: "u", cookie: c1, body: { action: "ack" } }));
    expect((await (await h.GET(req("GET", { user: "u", cookie: c1 }))).json()).status).toBe("unknown");
  });
});

describe("auth adapters", () => {
  it("authjs: callbacks add seatRef and user.id; authjsUser reads them", async () => {
    const token = seatlockCallbacks.jwt({ token: { sub: "user-1" }, user: { id: "user-1" } });
    expect(typeof token.seatRef).toBe("string");
    const session = await seatlockCallbacks.session({ session: { user: { name: "R" } }, token });
    expect(session.user.id).toBe("user-1");
    const getUser = authjsUser(async () => session);
    expect(await getUser()).toEqual({ id: "user-1", sessionRef: token.seatRef });
  });

  it("better-auth: deletes evicted sessions", async () => {
    const deleted: string[] = [];
    const auth = {
      api: { getSession: async ({ headers }: { headers: Headers }) => ({ user: { id: "u" }, session: { id: headers.get("x-sid")! } }) },
      $context: Promise.resolve({
        internalAdapter: {
          listSessions: async () => [{ id: "s1", token: "tok1" }, { id: "s2", token: "tok2" }],
          deleteSession: async (t: string) => void deleted.push(t),
        },
      }),
    };
    const { getUser, onEvict } = betterAuthSeatlock(auth);
    const seatlock = mk({ maxDevices: 1, onEvict });
    const h = createSeatHandler({ seatlock, getUser });
    const claimReq = (sid: string, ua: string) => {
      const r = req("POST", { ua, body: { action: "claim" } });
      r.headers.set("x-sid", sid);
      return r;
    };
    await h.POST(claimReq("s1", UA));
    await h.POST(claimReq("s2", UA2));
    expect(deleted).toEqual(["tok1"]);
  });
});
