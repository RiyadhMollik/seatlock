export async function POST(req: Request) {
  const { user } = (await req.json()) as { user?: string };
  const res = Response.json({ ok: true });
  res.headers.append("set-cookie", user ? `demo_user=${encodeURIComponent(user)}; Path=/; HttpOnly; SameSite=Lax` : "demo_user=; Path=/; Max-Age=0");
  return res;
}
