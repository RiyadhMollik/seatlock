import { cookies } from "next/headers";
import { getSeatStatus } from "seatlock/next";
import { seatlock, userFrom } from "@/lib/seatlock";
import Devices from "./devices/Devices";
import Login from "./devices/Login";

export const dynamic = "force-dynamic";

export default async function Page() {
  const user = userFrom((await cookies()).toString());
  if (!user) return <Login />;
  // Server-side check: a logged-out browser never gets the protected content.
  const status = await getSeatStatus(seatlock, user.id);
  return (
    <main>
      <p>Signed in as <b>{user.id}</b> · server seat status: <span id="server-status">{status}</span></p>
      {status === "revoked" ? <p>This device was logged out.</p> : <p id="secret">Course video goes here.</p>}
      <Devices />
    </main>
  );
}
