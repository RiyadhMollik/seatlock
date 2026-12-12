import { createSeatLock } from "seatlock";

// Demo login: a plain "demo_user" cookie. Use authjsUser(auth) or betterAuthSeatlock(auth) in a real app.
export const seatlock = createSeatLock({ maxDevices: Number(process.env.MAX_DEVICES ?? 2) });

export function userFrom(cookieHeader: string | null) {
  const m = cookieHeader?.match(/(?:^|;\s*)demo_user=([^;]+)/);
  return m ? { id: decodeURIComponent(m[1]) } : null;
}
