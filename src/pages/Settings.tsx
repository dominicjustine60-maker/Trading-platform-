import { type FormEvent, useEffect, useState } from "react";
import { Card, PageHeader } from "../components/ui";
import { PWAInstallButton } from "../components/PWAInstallButton";
import { api, ApiError, setToken, type User } from "../lib/api";

const field = "w-full rounded-lg border border-line bg-ink px-3 py-2.5 text-sm text-white";
const btn = "rounded-lg bg-accent px-4 py-2.5 text-sm font-bold text-white hover:bg-accent/90 disabled:opacity-60";

export default function Settings() {
  const [user, setUser] = useState<User | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [profileMsg, setProfileMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pwMsg, setPwMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const zones: string[] = (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf
    ? (Intl as { supportedValuesOf: (key: string) => string[] }).supportedValuesOf("timeZone")
    : ["Africa/Dar_es_Salaam", "UTC"];

  useEffect(() => { api<User>("/auth/me").then(setUser).catch((e) => setLoadErr(e.message)); }, []);

  const saveProfile = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true); setProfileMsg(null);
    try {
      setUser(await api<User>("/auth/me", { method: "PATCH", body: { name: f.get("name"), timezone: f.get("timezone") } }));
      setProfileMsg({ ok: true, text: "Profile saved." });
    } catch (err) { setProfileMsg({ ok: false, text: (err as ApiError).message }); }
    setBusy(false);
  };

  const changePw = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    setBusy(true); setPwMsg(null);
    try {
      const out = await api<{ access_token: string }>("/auth/change-password", { method: "POST", body: { current_password: f.get("current"), new_password: f.get("next") } });
      setToken(out.access_token);
      setPwMsg({ ok: true, text: "Password changed." });
      form.reset();
    } catch (err) { setPwMsg({ ok: false, text: (err as ApiError).message }); }
    setBusy(false);
  };

  const note = (m: { ok: boolean; text: string } | null) =>
    m && <p role={m.ok ? "status" : "alert"} className={`text-sm ${m.ok ? "text-profit" : "text-loss"}`}>{m.text}</p>;

  return (
    <>
      <PageHeader title="Settings" subtitle="Your profile, password, and mobile app installation. Reports use your timezone; trades are stored in UTC." />
      {loadErr && <p role="alert" className="mb-4 text-sm text-loss">{loadErr}</p>}
      {!user && !loadErr && <p className="text-sm text-muted">Loading...</p>}
      {user && (
        <div className="grid max-w-3xl gap-4 lg:grid-cols-2">
          <Card>
            <h2 className="mb-4 text-sm font-semibold text-white">Profile</h2>
            <form onSubmit={saveProfile} className="space-y-3">
              <label className="block text-xs text-muted">Email<input className={`${field} mt-1 opacity-60`} value={user.email} disabled /></label>
              <label className="block text-xs text-muted">Name<input name="name" className={`${field} mt-1`} defaultValue={user.name} required maxLength={120} /></label>
              <label className="block text-xs text-muted">Timezone
                <select name="timezone" className={`${field} mt-1`} defaultValue={user.timezone}>
                  {zones.map((z) => <option key={z} value={z}>{z}</option>)}
                </select>
              </label>
              <button className={btn} disabled={busy}>Save profile</button>
              {note(profileMsg)}
            </form>
          </Card>
          <Card>
            <h2 className="mb-4 text-sm font-semibold text-white">Change password</h2>
            <form onSubmit={changePw} className="space-y-3">
              <input name="current" type="password" className={field} placeholder="Current password" required autoComplete="current-password" />
              <input name="next" type="password" className={field} placeholder="New password (8+ characters)" minLength={8} maxLength={72} required autoComplete="new-password" />
              <button className={btn} disabled={busy}>Change password</button>
              {note(pwMsg)}
            </form>
          </Card>
          <Card className="lg:col-span-2">
            <h2 className="mb-2 text-sm font-semibold text-white">Mobile App (PWA)</h2>
            <p className="mb-3 text-xs text-muted">Install DominicFX on your Android phone or iPhone for full-screen launch and offline access.</p>
            <PWAInstallButton variant="card" />
          </Card>
        </div>
      )}
    </>
  );
}
