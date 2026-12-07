import { type FormEvent, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api, ApiError, setToken, type User } from "../lib/api";

type Mode = "login" | "register" | "forgot" | "reset";

export default function Auth() {
  const [params] = useSearchParams();
  const resetToken = params.get("reset_token");
  const [mode, setMode] = useState<Mode>(resetToken ? "reset" : "login");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const nav = useNavigate();
  const field = "w-full rounded-lg border border-line bg-ink px-3 py-2.5 text-sm text-white placeholder:text-muted";

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const v = (k: string) => String(f.get(k) ?? "");
    setError(""); setInfo(""); setBusy(true);
    try {
      if (mode === "login" || mode === "register") {
        const out = await api<{ access_token: string; user: User }>(`/auth/${mode}`, {
          method: "POST", auth: false,
          body: mode === "login" ? { email: v("email"), password: v("password") }
                                 : { email: v("email"), name: v("name"), password: v("password") },
        });
        setToken(out.access_token);
        nav("/");
      } else if (mode === "forgot") {
        const out = await api<{ message: string }>("/auth/forgot-password", { method: "POST", auth: false, body: { email: v("email") } });
        setInfo(out.message);
      } else {
        const out = await api<{ message: string }>("/auth/reset-password", { method: "POST", auth: false, body: { token: resetToken, password: v("password") } });
        setInfo(out.message);
        setMode("login");
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const titles: Record<Mode, string> = {
    login: "Log in to your journal.", register: "Create your account.",
    forgot: "Enter your email and we will send a reset link.", reset: "Choose a new password.",
  };
  const labels: Record<Mode, string> = { login: "Log in", register: "Create account", forgot: "Send reset link", reset: "Save new password" };

  return (
    <div className="flex min-h-full items-center justify-center p-4">
      <form key={mode} onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-xl2 border border-line bg-panel p-7">
        <div>
          <h1 className="text-xl font-extrabold text-white">Dominic Smart Trading Journal</h1>
          <p className="mt-1 text-sm text-muted">{titles[mode]}</p>
        </div>
        {mode === "register" && <input name="name" className={field} placeholder="Full name" required maxLength={120} />}
        {mode !== "reset" && <input name="email" className={field} type="email" placeholder="Email" required autoComplete="email" />}
        {mode !== "forgot" && (
          <input name="password" className={field} type="password" minLength={8} maxLength={72} required
            placeholder={mode === "reset" ? "New password (8+ characters)" : "Password"}
            autoComplete={mode === "login" ? "current-password" : "new-password"} />
        )}
        <button disabled={busy} className="w-full rounded-lg bg-accent py-2.5 text-sm font-bold text-white hover:bg-accent/90 disabled:opacity-60">
          {busy ? "Please wait..." : labels[mode]}
        </button>
        {error && <p role="alert" className="text-sm text-loss">{error}</p>}
        {info && <p className="text-sm text-profit">{info}</p>}
        <div className="flex justify-between text-sm text-muted">
          <button type="button" onClick={() => { setError(""); setInfo(""); setMode(mode === "login" ? "register" : "login"); }} className="hover:text-white">
            {mode === "login" ? "Create account" : "Back to log in"}
          </button>
          {mode === "login" && <button type="button" onClick={() => { setError(""); setInfo(""); setMode("forgot"); }} className="hover:text-white">Forgot password</button>}
        </div>
      </form>
    </div>
  );
}
