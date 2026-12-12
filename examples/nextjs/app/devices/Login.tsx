"use client";
export default function Login() {
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const user = new FormData(e.currentTarget).get("user");
        await fetch("/api/login", { method: "POST", body: JSON.stringify({ user }) });
        location.reload();
      }}
    >
      <input name="user" defaultValue="student@example.com" /> <button id="login">Log in</button>
    </form>
  );
}
