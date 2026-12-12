import { createSeatRoute } from "seatlock/next";
import { seatlock, userFrom } from "@/lib/seatlock";

export const { GET, POST } = createSeatRoute({
  seatlock,
  getUser: (req) => userFrom(req.headers.get("cookie")),
});
