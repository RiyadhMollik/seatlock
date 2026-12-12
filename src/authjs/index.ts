import type { SeatUser } from "../core/handler";

/* Duck types so seatlock does not depend on next-auth. */
type AnySession = { user?: { id?: string | null } | null; seatRef?: string } | null | undefined;
type AuthFn = (...args: any[]) => Promise<AnySession | unknown>;

async function sha256(text: string): Promise<string> {
  const buf = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

/**
 * Callbacks that give every Auth.js login its own `seatRef` and put
 * `user.id` on the session. Merge them into your NextAuth config:
 *
 *   callbacks: { ...seatlockCallbacks }            // nothing else to add
 *   callbacks: { jwt: (p) => myJwt(seatlockCallbacks.jwt(p)), ... }
 *
 * With a seatRef, a browser that was logged out stays refused until the user
 * really signs in again (a new login gets a new seatRef).
 */
export const seatlockCallbacks = {
  jwt({ token, user }: { token: Record<string, unknown>; user?: unknown }) {
    if (user || !token.seatRef) token.seatRef = globalThis.crypto.randomUUID();
    return token;
  },
  async session(params: { session: any; token?: Record<string, unknown>; user?: { id?: string } }) {
    const { session, token, user } = params;
    if (session.user) session.user.id ??= user?.id ?? (token?.sub as string | undefined);
    if (token?.seatRef) session.seatRef = token.seatRef;
    // Database strategy: derive a stable ref from the session token without exposing it.
    else if (typeof session.sessionToken === "string") session.seatRef = await sha256(session.sessionToken);
    return session;
  },
};

/**
 * getUser for createSeatHandler / requireSeat with Auth.js v5:
 *
 *   import { auth } from "@/auth";
 *   createSeatHandler({ seatlock, getUser: authjsUser(auth) })
 */
export function authjsUser(auth: AuthFn): () => Promise<SeatUser | null> {
  return async () => {
    const s = (await auth()) as AnySession;
    const id = s?.user?.id;
    if (!id) return null;
    return { id, sessionRef: s?.seatRef };
  };
}

