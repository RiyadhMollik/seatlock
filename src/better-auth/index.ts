import type { SeatUser } from "../core/handler";
import type { EvictedDevice } from "../core/types";

/* Duck types so seatlock does not depend on better-auth. */
interface BetterAuthLike {
  api: { getSession(opts: { headers: Headers }): Promise<{ user: { id: string }; session: { id: string } } | null> };
  $context: Promise<{
    internalAdapter: {
      listSessions(userId: string): Promise<{ id: string; token: string }[]>;
      deleteSession(token: string): Promise<unknown>;
    };
  }>;
}

/**
 * getUser for createSeatHandler with better-auth. sessionRef is the
 * better-auth session id (not its token).
 */
export function betterAuthUser(auth: BetterAuthLike) {
  return async (req: Request | { headers: Headers }): Promise<SeatUser | null> => {
    const s = await auth.api.getSession({ headers: req.headers });
    if (!s?.user?.id) return null;
    return { id: s.user.id, sessionRef: s.session.id };
  };
}

/**
 * onEvict for createSeatLock: deletes the better-auth sessions of the
 * browsers seatlock logged out, so they are signed out on their very next
 * request, even without seatlock/react.
 */
export function betterAuthEvict(auth: BetterAuthLike) {
  return async (e: EvictedDevice): Promise<void> => {
    const ids = new Set(e.browsers.map((b) => b.sessionRef).filter(Boolean));
    if (!ids.size) return;
    const ctx = await auth.$context;
    const sessions = await ctx.internalAdapter.listSessions(e.userId);
    await Promise.all(sessions.filter((s) => ids.has(s.id)).map((s) => ctx.internalAdapter.deleteSession(s.token)));
  };
}

/** Both helpers at once. */
export function betterAuthSeatlock(auth: BetterAuthLike) {
  return { getUser: betterAuthUser(auth), onEvict: betterAuthEvict(auth) };
}
