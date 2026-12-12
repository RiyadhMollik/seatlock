# seatlock

Limit one account to **N devices** (default 2) on course and subscription sites.
A new login past the limit logs out the oldest device, and users get an
"active devices" list with remote logout.

Works with **Next.js** and **React**, and ships helpers for **Auth.js (next-auth v5)** and **better-auth**.

```bash
npm i seatlock
```

## How it tells devices apart

Every browser gets a random id in an httpOnly cookie. That alone would make
Chrome and Firefox on one laptop count as two devices, so seatlock also
collects machine-level signals in the browser (screen size, GPU model from
WebGL, installed fonts, CPU cores, memory, time zone, touch) and checks them
on the server together with the OS (from the user agent) and the network
(same /24 or /64 IP).

| Situation | Result |
| --- | --- |
| Chrome, Firefox, Edge on the same laptop | one device (up to `maxBrowsersPerDevice`, default 3) |
| Laptop + phone | two devices |
| Two PCs on the same Wi-Fi | two devices (different screen/GPU) |
| Same browser, cookies cleared / incognito | joins its device again by fingerprint |
| Browser hides signals (Tor, Brave strict, Firefox resistFingerprinting) | counts as its own device |

**This is a heuristic, not proof.** Browsers isolate themselves on purpose.
In practice grouping is right most of the time, and when it is unsure it falls
back to one seat per browser, so the limit is never weakened; at worst one
machine uses two seats for a while. Signals come from the client and can be
faked, which is why grouping also needs the same OS and network, and is capped
per device. Set `crossBrowser: false` for a strict one-seat-per-browser rule.

## Quick start (Next.js App Router + Auth.js)

```ts
// lib/seatlock.ts
import { createSeatLock, kvStore } from "seatlock";
import { Redis } from "@upstash/redis";

const redis = Redis.fromEnv();
export const seatlock = createSeatLock({
  maxDevices: 2,
  store: kvStore({ get: (k) => redis.get(k), set: (k, v) => redis.set(k, v), del: (k) => redis.del(k) }),
});
```

```ts
// auth.ts — give each login its own seatRef and put user.id on the session
import NextAuth from "next-auth";
import { seatlockCallbacks } from "seatlock/authjs";

export const { auth, handlers, signIn, signOut } = NextAuth({
  providers: [/* ... */],
  callbacks: { ...seatlockCallbacks },
});
```

```ts
// app/api/seatlock/route.ts
import { createSeatRoute } from "seatlock/next";
import { authjsUser } from "seatlock/authjs";
import { auth } from "@/auth";
import { seatlock } from "@/lib/seatlock";

export const { GET, POST } = createSeatRoute({ seatlock, getUser: authjsUser(auth) });
```

```tsx
// app/(protected)/SeatGuard.tsx
"use client";
import { signOut } from "next-auth/react";
import { useSeatLock, DeviceList } from "seatlock/react";

export function Seat() {
  const seat = useSeatLock({
    onRevoked: () => signOut({ callbackUrl: "/login?reason=other-device" }),
  });
  return <DeviceList seat={seat} />; // or render nothing and show the list on /account
}
```

On the server, block content for a browser that was logged out:

```ts
import { redirect } from "next/navigation";
import { requireSeat } from "seatlock/next";

const session = await auth();
await requireSeat(seatlock, session?.user?.id, () => redirect("/login?reason=other-device"));
```

When the user signs out, call `seat.release()` before `signOut()` to free the seat.

## better-auth

```ts
import { createSeatLock } from "seatlock";
import { betterAuthSeatlock } from "seatlock/better-auth";
import { auth } from "@/lib/auth";

const { getUser, onEvict } = betterAuthSeatlock(auth);
export const seatlock = createSeatLock({ maxDevices: 2, onEvict });
// app/api/seatlock/route.ts
export const { GET, POST } = createSeatRoute({ seatlock, getUser });
```

`onEvict` deletes the better-auth sessions of logged-out browsers, so they are
signed out on their next request even without the React hook.

## Options

```ts
createSeatLock({
  maxDevices: 2,
  onLimit: "evict-oldest",   // "evict-idle" | "reject" (user must pick a device to log out)
  crossBrowser: true,        // group browsers on one machine
  matchThreshold: 0.8,       // 0..1, higher = stricter grouping
  ipMatch: "subnet",         // "exact" | "ignore"
  maxBrowsersPerDevice: 3,
  store,                     // memoryStore() (default) or kvStore(...) or your own SeatStore
  onEvict: (e) => {},        // e.userId, e.device, e.browsers, e.reason
});
```

Server API: `claim`, `verify`, `list`, `revokeDevice`, `revokeOthers`, `release`, `acknowledge`.

## Entry points

| Import | Use |
| --- | --- |
| `seatlock` | `createSeatLock`, stores, `createSeatHandler` (any Fetch-API server) |
| `seatlock/next` | `createSeatRoute`, `getSeatStatus`, `requireSeat` |
| `seatlock/react` | `useSeatLock`, `SeatGuard`, `DeviceList` |
| `seatlock/client` | `collectDeviceSignals`, `seatClient` (no React) |
| `seatlock/authjs` | `seatlockCallbacks`, `authjsUser` |
| `seatlock/better-auth` | `betterAuthSeatlock`, `betterAuthUser`, `betterAuthEvict` |

## Notes

- The default in-memory store is for development and single-server apps. On
  Vercel or several instances use `kvStore` (Redis, Upstash, Vercel KV) or a
  database. `kvStore` is not atomic: two logins in the same instant can
  briefly go one over the limit.
- With a client-side session (Auth.js JWT) seatlock cannot delete the token;
  the logged-out browser is stopped by `requireSeat` on the server and
  `useSeatLock` in the browser. With `seatlockCallbacks` the kicked session
  stays refused until the user signs in again.
- Behind a proxy seatlock reads `cf-connecting-ip`, `x-vercel-forwarded-for`,
  `x-real-ip` or `x-forwarded-for`. If your app is reached directly, pass
  `trustProxy: false` or your own `getIp`.

A runnable demo is in `examples/nextjs`.

## License

MIT
