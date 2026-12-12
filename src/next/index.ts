import { cookies, headers } from "next/headers";
import type { SeatLock } from "../core/seatlock";
import type { SeatStatus } from "../core/types";
import { SEATLOCK_COOKIE, createSeatHandler, type SeatHandlerOptions } from "../core/handler";

export { createSeatHandler };
export type { SeatHandlerOptions };

/**
 * Route handler for app/api/seatlock/route.ts:
 *
 *   export const { GET, POST } = createSeatRoute({ seatlock, getUser: authjsUser(auth) });
 */
export const createSeatRoute = createSeatHandler;

/** This browser's seat status, for Server Components, Server Actions and route handlers. */
export async function getSeatStatus(seatlock: SeatLock, userId: string | null | undefined, cookieName = SEATLOCK_COOKIE): Promise<SeatStatus> {
  if (!userId) return "unknown";
  const id = (await cookies()).get(cookieName)?.value;
  if (!id) return "unknown";
  return seatlock.verify(userId, id);
}

/**
 * Throw (or redirect) when this browser was logged out by seatlock.
 * "unknown" passes: a fresh login has no seat until seatlock/react claims one.
 *
 *   const session = await auth();
 *   await requireSeat(seatlock, session?.user?.id, () => redirect("/logged-out"));
 */
export async function requireSeat(
  seatlock: SeatLock,
  userId: string | null | undefined,
  onRevoked: () => never | Promise<never> = () => {
    throw new Error("seatlock: this device was logged out");
  },
): Promise<void> {
  if ((await getSeatStatus(seatlock, userId)) === "revoked") await onRevoked();
}

/** Request headers helper, handy when your getUser needs them inside a Server Action. */
export async function requestHeaders(): Promise<Headers> {
  return new Headers(await headers());
}
