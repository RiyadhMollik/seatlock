"use client";
import { DeviceList, useSeatLock } from "seatlock/react";

export default function Devices() {
  const seat = useSeatLock({
    interval: 5000,
    onRevoked: async () => {
      await fetch("/api/login", { method: "POST", body: JSON.stringify({}) });
      alert("You were logged out because your account was used on another device.");
      location.reload();
    },
  });
  return (
    <>
      <p>Seat: <span id="seat-status">{seat.status}</span></p>
      <DeviceList seat={seat} />
      <button
        onClick={async () => {
          await seat.release();
          await fetch("/api/login", { method: "POST", body: JSON.stringify({}) });
          location.reload();
        }}
      >
        Sign out
      </button>
    </>
  );
}
