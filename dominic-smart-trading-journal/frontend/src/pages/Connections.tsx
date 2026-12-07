import { FormEvent, useCallback, useEffect, useState } from "react";
import { Check, Copy, KeyRound, Pencil, Plus, Power, Trash2 } from "lucide-react";
import { Card, PageHeader } from "../components/ui";
import { api, ApiError } from "../lib/api";
import { Account, AccountCreated, Broker, StatusBadge, fmt, timeAgo } from "../lib/mt5";

const field = "w-full rounded-lg border border-line bg-ink px-3 py-2.5 text-sm text-white placeholder:text-muted";
const btn = "inline-flex items-center gap-1.5 rounded-lg border border-line px-3 py-2 text-xs font-semibold text-slate-200 hover:border-accent/60 disabled:opacity-50";

export default function Connections() {
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [brokers, setBrokers] = useState<Broker[]>([]);
  const [error, setError] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [formErr, setFormErr] = useState("");
  const [busy, setBusy] = useState("");
  const [fresh, setFresh] = useState<AccountCreated | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try { setAccounts(await api<Account[]>("/accounts")); setError(""); }
    catch (e) { setError((e as ApiError).message); }
  }, []);

  useEffect(() => {
    load();
    api<Broker[]>("/brokers").then(setBrokers).catch(() => {});
    const t = setInterval(load, 15000); // status follows the heartbeat; refresh every 15 s
    return () => clearInterval(t);
  }, [load]);

  const add = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setFormErr(""); setBusy("add");
    try {
      const created = await api<AccountCreated>("/accounts", { method: "POST", body: {
        display_name: f.get("name"), broker_id: Number(f.get("broker")), login: Number(f.get("login")), server: f.get("server") } });
      setFresh(created); setCopied(false); setShowForm(false); await load();
    } catch (err) { setFormErr((err as ApiError).message); }
    setBusy("");
  };

  const act = async (id: string, what: string, fn: () => Promise<unknown>) => {
    setBusy(id + what); setError("");
    try { await fn(); await load(); } catch (e) { setError((e as ApiError).message); }
    setBusy("");
  };

  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(true); } catch { setError("Copy failed. Select the key and copy it by hand."); }
  };

  return (
    <>
      <PageHeader title="MT5 Connections"
        subtitle="An account shows Connected only while its MT5 terminal keeps sending heartbeats. No broker password is ever asked for."
        right={<button onClick={() => { setShowForm(!showForm); setFormErr(""); }} className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-bold text-white hover:bg-accent/90"><Plus size={16} /> Add account</button>} />

      {error && <p role="alert" className="mb-4 text-sm text-loss">{error}</p>}

      {fresh && (
        <Card className="mb-4 border-amber-400/40">
          <p className="font-semibold text-white">Bridge key for {fresh.display_name}</p>
          <p className="mt-1 text-sm text-amber-300">Copy it now. It is shown only once.</p>
          <code className="mt-3 block break-all rounded-lg bg-ink p-3 text-sm text-slate-200">{fresh.api_key}</code>
          <div className="mt-3 flex flex-wrap gap-2">
            <button onClick={() => copy(fresh.api_key)} className={btn}>{copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "Copied" : "Copy key"}</button>
            <button onClick={() => setFresh(null)} className={btn}>I saved it</button>
          </div>
          <ol className="mt-4 list-decimal space-y-1 pl-5 text-sm text-muted">
            <li>Put <b>DominicJournalEA.mq5</b> in your MT5 <b>MQL5/Experts</b> folder and compile it.</li>
            <li>In MT5 allow WebRequest for your backend URL (Tools &gt; Options &gt; Expert Advisors).</li>
            <li>Drag the EA on a chart, paste this key in <b>ApiKey</b> and your backend URL in <b>ApiUrl</b>.</li>
          </ol>
        </Card>
      )}

      {showForm && (
        <Card className="mb-4">
          <form onSubmit={add} className="grid gap-3 sm:grid-cols-2">
            <input name="name" className={field} placeholder="Account name (e.g. Exness Gold)" required maxLength={120} />
            <select name="broker" className={field} required defaultValue="">
              <option value="" disabled>Select broker</option>
              {brokers.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
            <input name="login" className={field} type="number" min={1} placeholder="MT5 account number" required />
            <input name="server" className={field} placeholder="Server (e.g. Exness-MT5Real8)" required maxLength={120} />
            <div className="sm:col-span-2 flex items-center gap-3">
              <button disabled={busy === "add"} className="rounded-lg bg-accent px-4 py-2.5 text-sm font-bold text-white hover:bg-accent/90 disabled:opacity-60">{busy === "add" ? "Adding..." : "Add account"}</button>
              {formErr && <p role="alert" className="text-sm text-loss">{formErr}</p>}
            </div>
          </form>
        </Card>
      )}

      {accounts === null && !error && <p className="text-sm text-muted">Loading...</p>}
      {accounts?.length === 0 && <Card><p className="text-sm text-muted">No accounts yet. Press <b>Add account</b> to connect your first MT5 account.</p></Card>}

      <div className="grid gap-4 xl:grid-cols-2">
        {accounts?.map((a) => (
          <Card key={a.id}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="font-bold text-white">{a.display_name}</h2>
                <p className="text-xs text-muted">{a.broker_name} - #{a.login} - {a.server}</p>
              </div>
              <StatusBadge status={a.status} />
            </div>
            <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              <div><dt className="text-xs text-muted">Balance</dt><dd className="font-semibold text-white">{fmt(a.balance, a.currency)}</dd></div>
              <div><dt className="text-xs text-muted">Equity</dt><dd className="font-semibold text-white">{fmt(a.equity, a.currency)}</dd></div>
              <div><dt className="text-xs text-muted">Leverage</dt><dd className="font-semibold text-white">{a.leverage ? `1:${a.leverage}` : "-"}</dd></div>
              <div><dt className="text-xs text-muted">Last heartbeat</dt><dd className="font-semibold text-white">{timeAgo(a.last_heartbeat_at)}</dd></div>
            </dl>
            {a.status !== "connected" && a.is_enabled && <p className="mt-3 text-xs text-muted">Waiting for the MT5 terminal. Check that the EA is running and WebRequest is allowed.</p>}
            {!a.is_enabled && <p className="mt-3 text-xs text-muted">Disconnected by you. The bridge is refused until you connect again.</p>}
            <div className="mt-4 flex flex-wrap gap-2">
              {a.is_enabled
                ? <button className={btn} disabled={busy.startsWith(a.id)} onClick={() => act(a.id, "d", () => api(`/accounts/${a.id}/disconnect`, { method: "POST" }))}><Power size={14} /> Disconnect</button>
                : <button className={btn} disabled={busy.startsWith(a.id)} onClick={() => act(a.id, "c", () => api(`/accounts/${a.id}/connect`, { method: "POST" }))}><Power size={14} /> Connect</button>}
              <button className={btn} disabled={busy.startsWith(a.id)} onClick={() => {
                const name = window.prompt("New account name", a.display_name);
                if (name && name.trim()) act(a.id, "r", () => api(`/accounts/${a.id}`, { method: "PATCH", body: { display_name: name.trim() } }));
              }}><Pencil size={14} /> Rename</button>
              <button className={btn} disabled={busy.startsWith(a.id)} onClick={() => {
                if (window.confirm("Make a new key? The old key stops working right away.")) {
                  act(a.id, "k", async () => { const k = await api<AccountCreated>(`/accounts/${a.id}/rotate-key`, { method: "POST" }); setFresh(k); setCopied(false); });
                }
              }}><KeyRound size={14} /> New key</button>
              <button className={`${btn} !text-loss`} disabled={busy.startsWith(a.id)} onClick={() => {
                if (window.confirm(`Remove ${a.display_name}? Its stored trades will be deleted too.`)) act(a.id, "x", () => api(`/accounts/${a.id}`, { method: "DELETE" }));
              }}><Trash2 size={14} /> Remove</button>
            </div>
          </Card>
        ))}
      </div>
    </>
  );
}
