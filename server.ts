import "dotenv/config";
import crypto from "crypto";
import http from "http";
import path from "path";
import express from "express";
import type { NextFunction, Request, Response } from "express";
import {
  buildPdf,
  buildXlsx,
  fmtDuration,
  toCsv,
  TRADE_COLUMNS,
  tradesCsv,
} from "./server_reports.ts";
import {
  type ConnectionEvent,
  type DailyStatRow,
  deleteAccountDb,
  deleteNotificationDb,
  ensureSupabaseHydrated,
  flushPendingWrites,
  getSupabaseStatus,
  isSupabaseEnabled,
  markAccountStatusIfStale,
  markAllNotificationsReadDb,
  markNotificationReadDb,
  markResetTokenUsed,
  persistAccount,
  persistAccountPatch,
  persistConnectionEvent,
  persistDailyStats,
  persistDealsBatchNow,
  persistNotification,
  persistResetToken,
  persistRiskSettings,
  persistSnapshot,
  persistSyncLog,
  persistTrade,
  persistTradesBatchNow,
  persistUser,
  refreshSupabaseState,
  type ResetRecord,
  type RiskLimits,
  type RuntimeStores,
  type StoredAccount,
  type StoredDeal,
  type StoredNotification,
  type StoredPosition,
  type StoredSnapshot,
  type StoredSyncLog,
  type StoredTrade,
  type StoredUser,
  syncPositionsNow,
} from "./server_supabase.ts";

interface BrokerRecord {
  id: number;
  name: string;
}

const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString("hex");
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const RESET_TTL_MS = 30 * 60 * 1000;
const FAIL_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILS = 5;
const HEARTBEAT_STALE_SECONDS = 60;
const HEARTBEAT_TIMEOUT_SECONDS = 180;
const SNAPSHOT_INTERVAL_MS = 10 * 60 * 1000;
const RECENT_TRADE_MS = 60 * 60 * 1000;

const BROKERS: BrokerRecord[] = [
  { id: 1, name: "Exness" },
  { id: 2, name: "HFM" },
  { id: 3, name: "Deriv" },
  { id: 4, name: "JustMarkets" },
  { id: 5, name: "Other MT5 broker" },
];

const usersByEmail = new Map<string, StoredUser>();
const usersById = new Map<string, StoredUser>();
const resetTokens = new Map<string, ResetRecord>();
const loginFails = new Map<string, number[]>();
const accountsById = new Map<string, StoredAccount>();
const connectionEvents: ConnectionEvent[] = [];
const dealsStore: StoredDeal[] = [];
const tradesStore: StoredTrade[] = [];
const positionsStore: StoredPosition[] = [];
const syncLogsStore: StoredSyncLog[] = [];
const snapshotsStore: StoredSnapshot[] = [];
const notificationsStore: StoredNotification[] = [];
const riskSettingsByUser = new Map<string, RiskLimits>();

const runtimeStores: RuntimeStores = {
  usersByEmail,
  usersById,
  resetTokens,
  accountsById,
  connectionEvents,
  dealsStore,
  tradesStore,
  positionsStore,
  syncLogsStore,
  snapshotsStore,
  notificationsStore,
  riskSettingsByUser,
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const round5 = (n: number) => Math.round(n * 100000) / 100000;

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, stored: string | null): boolean {
  const target = stored ?? `${"0".repeat(32)}:${"0".repeat(128)}`;
  const [salt, hashHex] = target.split(":");
  if (!salt || !hashHex) return false;
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hashHex, "hex");
  const match = candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
  return match && stored !== null;
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function signToken(userId: string, role: string, tokenVersion = 0): string {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const now = Math.floor(Date.now() / 1000);
  const payload = b64url(JSON.stringify({ sub: userId, role, tv: tokenVersion, iat: now, exp: now + Math.floor(TOKEN_TTL_MS / 1000) }));
  const sig = crypto.createHmac("sha256", JWT_SECRET).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${sig}`;
}

function verifyToken(token: string): { sub: string; role: string; tv: number } | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, sig] = parts;
  const expected = crypto.createHmac("sha256", JWT_SECRET).update(`${header}.${payload}`).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return { sub: String(parsed.sub), role: String(parsed.role), tv: Number(parsed.tv ?? 0) };
  } catch {
    return null;
  }
}

function sha256Hex(raw: string): string {
  return crypto.createHash("sha256").update(raw).digest("hex");
}

function newApiKey(): { key: string; prefix: string; hash: string } {
  const key = "dstj_" + crypto.randomBytes(24).toString("base64url");
  return { key, prefix: key.slice(0, 12), hash: sha256Hex(key) };
}

function effectiveStatus(acc: StoredAccount, nowMs = Date.now()): "connected" | "stale" | "disconnected" {
  if (!acc.isEnabled || !acc.lastHeartbeatAt) return "disconnected";
  const hbMs = new Date(acc.lastHeartbeatAt).getTime();
  const ageSec = (nowMs - hbMs) / 1000;
  if (ageSec > HEARTBEAT_TIMEOUT_SECONDS) return "disconnected";
  if (ageSec > HEARTBEAT_STALE_SECONDS) return "stale";
  if (acc.status === "disconnected") {
    const latest = connectionEvents.find((e) => e.accountId === acc.id);
    if (
      latest?.state === "disconnected" &&
      latest.reason === "The MT5 terminal is not connected to the broker." &&
      new Date(latest.occurredAt).getTime() >= hbMs - 2000
    ) {
      return "disconnected";
    }
  }
  return "connected";
}

function addNotification(
  userId: string,
  kind: string,
  title: string,
  body: string,
  accountId: string | null = null
) {
  const notif: StoredNotification = {
    id: crypto.randomUUID(),
    userId,
    accountId,
    kind,
    title,
    body,
    readAt: null,
    createdAt: new Date().toISOString(),
  };
  notificationsStore.unshift(notif);
  persistNotification(notif);
}

function setAccountStatus(
  acc: StoredAccount,
  next: "connected" | "stale" | "disconnected",
  reason: string | null = null,
  notify = true,
  persist = true
) {
  if (acc.status === next) return;
  const previousEvent = connectionEvents.find((e) => e.accountId === acc.id);
  acc.status = next;
  if (persist) {
    persistAccountPatch(acc.id, { status: next });
  }
  if (next === "connected" || next === "disconnected") {
    const ev: ConnectionEvent = {
      accountId: acc.id,
      state: next,
      reason,
      terminalId: acc.terminalId,
      occurredAt: new Date().toISOString(),
    };
    connectionEvents.unshift(ev);
    persistConnectionEvent(ev);
  }
  if (notify) {
    if (next === "disconnected") {
      addNotification(
        acc.userId,
        "connection_lost",
        `MT5 connection lost: ${acc.displayName}`,
        reason || "No heartbeat from the MT5 terminal.",
        acc.id
      );
    } else if (next === "connected" && previousEvent?.state === "disconnected") {
      addNotification(
        acc.userId,
        "connection_restored",
        `MT5 connection restored: ${acc.displayName}`,
        "The terminal is sending heartbeats again.",
        acc.id
      );
    }
  }
}

function accountOut(acc: StoredAccount) {
  const broker = BROKERS.find((b) => b.id === acc.brokerId);
  return {
    id: acc.id,
    display_name: acc.displayName,
    broker_id: acc.brokerId,
    broker_name: broker?.name ?? "Other MT5 broker",
    login: acc.login,
    server: acc.server,
    currency: acc.currency,
    leverage: acc.leverage,
    is_enabled: acc.isEnabled,
    status: effectiveStatus(acc),
    last_heartbeat_at: acc.lastHeartbeatAt,
    terminal_id: acc.terminalId,
    balance: acc.balance,
    equity: acc.equity,
    api_key_prefix: acc.apiKeyPrefix,
    created_at: acc.createdAt,
  };
}

function validatePassword(pw: unknown): string | null {
  if (typeof pw !== "string" || pw.length < 8) return "Password must be at least 8 characters";
  if (Buffer.byteLength(pw, "utf8") > 72) return "Password must be at most 72 bytes";
  return null;
}

function publicUser(u: StoredUser) {
  return { id: u.id, email: u.email, name: u.name, role: u.role, timezone: u.timezone };
}

function isValidTimeZone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function localDateStr(iso: string, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(iso));
}

function vwap(rows: StoredDeal[]): number | null {
  const vol = rows.reduce((s, r) => s + r.volume, 0);
  if (vol <= 0) return null;
  return round5(rows.reduce((s, r) => s + r.price * r.volume, 0) / vol);
}

function rebuildTradeForPosition(
  acc: StoredAccount,
  pid: number,
  collectBatch?: StoredTrade[]
): { kind: "opened" | "closed"; trade: StoredTrade } | null {
  const rows = dealsStore
    .filter((d) => d.accountId === acc.id && d.positionId === pid && (d.kind === "buy" || d.kind === "sell"))
    .sort((a, b) => a.timeSec - b.timeSec || a.ticket - b.ticket);
  let ins = rows.filter((d) => d.entry === "in");
  if (ins.length === 0) ins = rows.filter((d) => d.entry === "inout");
  if (ins.length === 0) return null;
  const outs = rows.filter((d) => d.entry === "out" || d.entry === "inout" || d.entry === "out_by");
  const inVol = round2(ins.reduce((s, d) => s + d.volume, 0));
  const outVol = round2(outs.reduce((s, d) => s + d.volume, 0));
  const closed = outs.length > 0 && outVol + 0.0001 >= inVol;
  const gross = round2(rows.reduce((s, d) => s + d.profit, 0));
  const commission = round2(rows.reduce((s, d) => s + d.commission, 0));
  const swap = round2(rows.reduce((s, d) => s + d.swap, 0));
  const openSec = ins[0].timeSec;
  const closeSec = closed ? outs[outs.length - 1].timeSec : null;
  const sl = [...rows].reverse().find((d) => d.sl)?.sl ?? null;
  const tp = [...rows].reverse().find((d) => d.tp)?.tp ?? null;

  let existing = tradesStore.find((t) => t.accountId === acc.id && t.ticket === pid);
  const oldStatus = existing?.status ?? null;
  if (!existing) {
    existing = {
      id: crypto.randomUUID(),
      accountId: acc.id,
      ticket: pid,
      symbol: ins[0].symbol ?? "",
      side: ins[0].kind === "sell" ? "sell" : "buy",
      volume: inVol,
      openPrice: vwap(ins) ?? 0,
      closePrice: outs.length ? vwap(outs) : null,
      sl,
      tp,
      openTime: new Date(openSec * 1000).toISOString(),
      closeTime: closeSec !== null ? new Date(closeSec * 1000).toISOString() : null,
      durationSeconds: closeSec !== null ? closeSec - openSec : null,
      grossProfit: gross,
      commission,
      swap,
      netProfit: round2(gross + commission + swap),
      magic: ins[0].magic,
      comment: ins[0].comment,
      status: closed ? "closed" : "open",
    };
    tradesStore.push(existing);
  } else {
    existing.symbol = ins[0].symbol ?? "";
    existing.side = ins[0].kind === "sell" ? "sell" : "buy";
    existing.volume = inVol;
    existing.openPrice = vwap(ins) ?? 0;
    existing.closePrice = outs.length ? vwap(outs) : null;
    existing.sl = sl;
    existing.tp = tp;
    existing.openTime = new Date(openSec * 1000).toISOString();
    existing.closeTime = closeSec !== null ? new Date(closeSec * 1000).toISOString() : null;
    existing.durationSeconds = closeSec !== null ? closeSec - openSec : null;
    existing.grossProfit = gross;
    existing.commission = commission;
    existing.swap = swap;
    existing.netProfit = round2(gross + commission + swap);
    existing.magic = ins[0].magic;
    existing.comment = ins[0].comment;
    existing.status = closed ? "closed" : "open";
  }
  if (collectBatch) {
    collectBatch.push(existing);
  } else {
    persistTrade(existing);
  }
  if (existing.status === "closed" && oldStatus !== "closed") {
    return { kind: "closed", trade: existing };
  }
  if (oldStatus === null) {
    return { kind: "opened", trade: existing };
  }
  return null;
}

function syncDailyStatsForAccount(accountId: string, tz: string) {
  const byDay = new Map<string, DailyStatRow>();
  const getDay = (statDate: string): DailyStatRow => {
    let row = byDay.get(statDate);
    if (!row) {
      row = {
        accountId,
        statDate,
        grossProfit: 0,
        grossLoss: 0,
        netProfit: 0,
        commission: 0,
        swap: 0,
        trades: 0,
        wins: 0,
        losses: 0,
        deposits: 0,
        withdrawals: 0,
      };
      byDay.set(statDate, row);
    }
    return row;
  };

  for (const t of tradesStore) {
    if (t.accountId !== accountId || t.status !== "closed" || !t.closeTime) continue;
    const row = getDay(localDateStr(t.closeTime, tz));
    row.trades += 1;
    if (t.netProfit > 0) {
      row.wins += 1;
      row.grossProfit = round2(row.grossProfit + t.netProfit);
    } else if (t.netProfit < 0) {
      row.losses += 1;
      row.grossLoss = round2(row.grossLoss + t.netProfit);
    }
    row.netProfit = round2(row.netProfit + t.netProfit);
    row.commission = round2(row.commission + t.commission);
    row.swap = round2(row.swap + t.swap);
  }

  for (const d of dealsStore) {
    if (d.accountId !== accountId || d.kind !== "balance") continue;
    const row = getDay(localDateStr(d.timeIso, tz));
    if (d.profit > 0) row.deposits = round2(row.deposits + d.profit);
    else if (d.profit < 0) row.withdrawals = round2(row.withdrawals + Math.abs(d.profit));
  }

  persistDailyStats([...byDay.values()]);
}

interface AuthedRequest extends Request {
  user?: StoredUser;
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) {
    res.status(401).json({ detail: "Not authenticated" });
    return;
  }
  const claims = verifyToken(authHeader.slice(7));
  const user = claims ? usersById.get(claims.sub) : undefined;
  if (!user || !user.isActive || (claims?.tv ?? 0) !== user.tokenVersion) {
    res.status(401).json({ detail: "Not authenticated" });
    return;
  }
  req.user = user;
  next();
}

function getOwnedAccount(user: StoredUser, accountId: string): StoredAccount | null {
  const acc = accountsById.get(accountId);
  if (!acc || acc.userId !== user.id) return null;
  return acc;
}

async function startServer() {
  const app = express();
  app.use((req, _res, next) => {
    if (req.url.startsWith("//")) {
      req.url = req.url.replace(/^\/+/, "/");
    }
    next();
  });
  app.use(express.json({ limit: "10mb" }));

  app.get("/api/health", async (_req, res) => {
    try {
      await ensureSupabaseHydrated(runtimeStores);
    } catch {
      // report status below
    }
    const sb = getSupabaseStatus();
    res.json({
      status: "ok",
      storage: !sb.enabled ? "memory" : sb.hydrated ? "supabase" : "supabase_error",
      key_role: sb.keyRole,
      error_code: sb.errorCode,
      error_detail: sb.errorDetail,
    });
  });

  app.use(["/api", "/bridge"], async (req, res, next) => {
    if (req.path === "/health") {
      next();
      return;
    }
    try {
      await ensureSupabaseHydrated(runtimeStores);
      await refreshSupabaseState(runtimeStores, false);
      next();
    } catch (err) {
      console.error("[supabase] Hydration error:", err instanceof Error ? err.message : String(err));
      const sb = getSupabaseStatus();
      res.status(503).json({
        detail: sb.errorDetail || "Database temporarily unavailable",
      });
    }
  });

  let lastRiskTick = 0;
  let monitorBusy = false;
  setInterval(async () => {
    if (monitorBusy) return;
    monitorBusy = true;
    try {
      if (isSupabaseEnabled()) {
        await refreshSupabaseState(runtimeStores, true);
      }
      const now = Date.now();
      const staleCutoffIso = new Date(now - HEARTBEAT_STALE_SECONDS * 1000).toISOString();
      const timeoutCutoffIso = new Date(now - HEARTBEAT_TIMEOUT_SECONDS * 1000).toISOString();
      const candidates = [...accountsById.values()].filter(
        (acc) => acc.isEnabled && (acc.status === "connected" || acc.status === "stale")
      );
      for (const acc of candidates) {
        const eff = effectiveStatus(acc, now);
        if (eff === "stale" && acc.status !== "stale") {
          const ok = await markAccountStatusIfStale(acc.id, "stale", ["connected"], staleCutoffIso);
          if (ok) {
            setAccountStatus(acc, "stale", null, false, false);
          }
        } else if (eff === "disconnected") {
          const ok = await markAccountStatusIfStale(acc.id, "disconnected", ["connected", "stale"], timeoutCutoffIso);
          if (ok) {
            setAccountStatus(acc, "disconnected", "No heartbeat from the MT5 terminal.", true, false);
          }
        }
      }
      if (now - lastRiskTick >= 60_000) {
        lastRiskTick = now;
        const activeUsers = new Set([...accountsById.values()].filter((a) => a.isEnabled).map((a) => a.userId));
        for (const uid of activeUsers) {
          const u = usersById.get(uid);
          if (!u) continue;
          raiseAlerts(u);
          raiseDailyReport(u);
        }
      }
    } catch (err) {
      console.warn("[monitor] Tick warning:", err instanceof Error ? err.message : String(err));
    } finally {
      monitorBusy = false;
    }
  }, 15000);

  app.post("/api/auth/register", (req, res) => {
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const password = req.body?.password;

    if (!email || !email.includes("@")) {
      res.status(422).json({ detail: "Valid email is required" });
      return;
    }
    if (!name || name.length > 120) {
      res.status(422).json({ detail: "Name must be between 1 and 120 characters" });
      return;
    }
    const pwErr = validatePassword(password);
    if (pwErr) {
      res.status(422).json({ detail: pwErr });
      return;
    }
    if (usersByEmail.has(email)) {
      res.status(409).json({ detail: "An account with this email already exists" });
      return;
    }

    const user: StoredUser = {
      id: crypto.randomUUID(),
      email,
      name,
      passwordHash: hashPassword(password),
      role: "user",
      timezone: "Africa/Dar_es_Salaam",
      isActive: true,
      tokenVersion: 0,
    };
    usersByEmail.set(email, user);
    usersById.set(user.id, user);
    const defaultRisk: RiskLimits = {
      daily_profit_target: null,
      daily_max_loss: null,
      max_drawdown_pct: null,
      risk_per_trade_pct: null,
      max_trades_per_day: null,
    };
    riskSettingsByUser.set(user.id, defaultRisk);
    persistUser(user);
    persistRiskSettings(user.id, defaultRisk);

    res.status(201).json({
      access_token: signToken(user.id, user.role, user.tokenVersion),
      token_type: "bearer",
      user: publicUser(user),
    });
  });

  app.post("/api/auth/login", (req, res) => {
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const key = `${req.ip}|${email}`;
    const now = Date.now();
    const recent = (loginFails.get(key) ?? []).filter((t) => now - t < FAIL_WINDOW_MS);
    loginFails.set(key, recent);
    if (recent.length >= MAX_FAILS) {
      res.status(429).json({ detail: "Too many failed attempts. Try again in 15 minutes." });
      return;
    }

    const user = usersByEmail.get(email);
    if (!verifyPassword(password, user ? user.passwordHash : null) || !user?.isActive) {
      recent.push(now);
      loginFails.set(key, recent);
      res.status(401).json({ detail: "Wrong email or password" });
      return;
    }

    loginFails.delete(key);
    res.json({
      access_token: signToken(user.id, user.role, user.tokenVersion),
      token_type: "bearer",
      user: publicUser(user),
    });
  });

  app.post("/api/auth/logout", requireAuth, (_req, res) => {
    res.json({ message: "Logged out" });
  });

  app.get("/api/auth/me", requireAuth, (req: AuthedRequest, res) => {
    res.json(publicUser(req.user!));
  });

  app.patch("/api/auth/me", requireAuth, (req: AuthedRequest, res) => {
    const user = req.user!;
    if (req.body?.name !== undefined) {
      const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
      if (!name || name.length > 120) {
        res.status(422).json({ detail: "Name must be between 1 and 120 characters" });
        return;
      }
      user.name = name;
    }
    if (req.body?.timezone !== undefined) {
      const tz = typeof req.body.timezone === "string" ? req.body.timezone : "";
      if (!tz || !isValidTimeZone(tz)) {
        res.status(422).json({ detail: "Unknown timezone" });
        return;
      }
      user.timezone = tz;
    }
    persistUser(user);
    res.json(publicUser(user));
  });

  app.post("/api/auth/change-password", requireAuth, (req: AuthedRequest, res) => {
    const user = req.user!;
    const currentPassword = typeof req.body?.current_password === "string" ? req.body.current_password : "";
    const newPassword = req.body?.new_password;

    if (!verifyPassword(currentPassword, user.passwordHash)) {
      res.status(400).json({ detail: "Current password is wrong" });
      return;
    }
    const pwErr = validatePassword(newPassword);
    if (pwErr) {
      res.status(422).json({ detail: pwErr });
      return;
    }
    user.passwordHash = hashPassword(newPassword);
    user.tokenVersion += 1;
    persistUser(user);
    res.json({
      access_token: signToken(user.id, user.role, user.tokenVersion),
      token_type: "bearer",
      user: publicUser(user),
    });
  });

  app.post("/api/auth/forgot-password", (req, res) => {
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const user = usersByEmail.get(email);
    if (user && user.isActive) {
      const raw = crypto.randomBytes(32).toString("base64url");
      const hash = sha256Hex(raw);
      const rec: ResetRecord = { userId: user.id, expiresAt: Date.now() + RESET_TTL_MS, used: false };
      resetTokens.set(hash, rec);
      persistResetToken(hash, rec);
      console.warn(`Password reset link for ${user.email}: /login?reset_token=${raw}`);
    }
    res.json({ message: "If that email is registered, a reset link has been sent." });
  });

  app.post("/api/auth/reset-password", (req, res) => {
    const token = typeof req.body?.token === "string" ? req.body.token : "";
    const password = req.body?.password;
    const pwErr = validatePassword(password);
    if (pwErr) {
      res.status(422).json({ detail: pwErr });
      return;
    }
    const tokenHash = sha256Hex(token);
    const rec = resetTokens.get(tokenHash);
    if (!rec || rec.used || rec.expiresAt < Date.now()) {
      res.status(400).json({ detail: "This reset link is invalid or has expired" });
      return;
    }
    const user = usersById.get(rec.userId);
    if (!user) {
      res.status(400).json({ detail: "This reset link is invalid or has expired" });
      return;
    }
    user.passwordHash = hashPassword(password);
    user.tokenVersion += 1;
    rec.used = true;
    persistUser(user);
    markResetTokenUsed(tokenHash);
    res.json({ message: "Password updated. You can log in now." });
  });

  // Stage 3: Brokers & MT5 Accounts
  app.get("/api/brokers", requireAuth, (_req, res) => {
    res.json(BROKERS);
  });

  app.get("/api/accounts", requireAuth, (req: AuthedRequest, res) => {
    const user = req.user!;
    const rows = [...accountsById.values()]
      .filter((a) => a.userId === user.id)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map(accountOut);
    res.json(rows);
  });

  app.post("/api/accounts", requireAuth, (req: AuthedRequest, res) => {
    const user = req.user!;
    const displayName = typeof req.body?.display_name === "string" ? req.body.display_name.trim() : "";
    const brokerId = Number(req.body?.broker_id);
    const login = Number(req.body?.login);
    const server = typeof req.body?.server === "string" ? req.body.server.trim() : "";

    if (!displayName || displayName.length > 120) {
      res.status(422).json({ detail: "Account name must be 1 to 120 characters" });
      return;
    }
    if (!BROKERS.some((b) => b.id === brokerId)) {
      res.status(400).json({ detail: "Unknown broker" });
      return;
    }
    if (!Number.isInteger(login) || login <= 0) {
      res.status(422).json({ detail: "Valid MT5 account number is required" });
      return;
    }
    if (!server || server.length > 120) {
      res.status(422).json({ detail: "Server is required" });
      return;
    }
    const duplicate = [...accountsById.values()].some(
      (a) => a.userId === user.id && a.login === login && a.server === server
    );
    if (duplicate) {
      res.status(409).json({ detail: "This account number and server are already added" });
      return;
    }

    const { key, prefix, hash } = newApiKey();
    const acc: StoredAccount = {
      id: crypto.randomUUID(),
      userId: user.id,
      brokerId,
      displayName,
      login,
      server,
      currency: null,
      leverage: null,
      apiKeyHash: hash,
      apiKeyPrefix: prefix,
      isEnabled: true,
      status: "disconnected",
      terminalId: null,
      lastHeartbeatAt: null,
      balance: 0,
      equity: 0,
      createdAt: new Date().toISOString(),
    };
    accountsById.set(acc.id, acc);
    persistAccount(acc);
    res.status(201).json({ ...accountOut(acc), api_key: key });
  });

  app.get("/api/accounts/:id", requireAuth, (req: AuthedRequest, res) => {
    const acc = getOwnedAccount(req.user!, String(req.params.id));
    if (!acc) { res.status(404).json({ detail: "Account not found" }); return; }
    res.json(accountOut(acc));
  });

  app.patch("/api/accounts/:id", requireAuth, (req: AuthedRequest, res) => {
    const acc = getOwnedAccount(req.user!, String(req.params.id));
    if (!acc) { res.status(404).json({ detail: "Account not found" }); return; }
    if (req.body?.display_name !== undefined) {
      const name = typeof req.body.display_name === "string" ? req.body.display_name.trim() : "";
      if (!name || name.length > 120) { res.status(422).json({ detail: "Invalid name" }); return; }
      acc.displayName = name;
    }
    if (req.body?.broker_id !== undefined) {
      const bid = Number(req.body.broker_id);
      if (!BROKERS.some((b) => b.id === bid)) { res.status(400).json({ detail: "Unknown broker" }); return; }
      acc.brokerId = bid;
    }
    if (req.body?.server !== undefined) {
      const srv = typeof req.body.server === "string" ? req.body.server.trim() : "";
      if (!srv || srv.length > 120) { res.status(422).json({ detail: "Invalid server" }); return; }
      const duplicate = [...accountsById.values()].some(
        (a) => a.id !== acc.id && a.userId === acc.userId && a.login === acc.login && a.server === srv
      );
      if (duplicate) { res.status(409).json({ detail: "This account number and server are already added" }); return; }
      acc.server = srv;
    }
    persistAccountPatch(acc.id, {
      display_name: acc.displayName,
      broker_id: acc.brokerId,
      server: acc.server,
    });
    res.json(accountOut(acc));
  });

  app.post("/api/accounts/:id/connect", requireAuth, (req: AuthedRequest, res) => {
    const acc = getOwnedAccount(req.user!, String(req.params.id));
    if (!acc) { res.status(404).json({ detail: "Account not found" }); return; }
    acc.isEnabled = true;
    persistAccountPatch(acc.id, { is_enabled: true });
    res.json(accountOut(acc));
  });

  app.post("/api/accounts/:id/disconnect", requireAuth, (req: AuthedRequest, res) => {
    const acc = getOwnedAccount(req.user!, String(req.params.id));
    if (!acc) { res.status(404).json({ detail: "Account not found" }); return; }
    acc.isEnabled = false;
    setAccountStatus(acc, "disconnected", "Disconnected by user", true, false);
    persistAccountPatch(acc.id, { is_enabled: false, status: "disconnected" });
    res.json(accountOut(acc));
  });

  app.post("/api/accounts/:id/rotate-key", requireAuth, (req: AuthedRequest, res) => {
    const acc = getOwnedAccount(req.user!, String(req.params.id));
    if (!acc) { res.status(404).json({ detail: "Account not found" }); return; }
    const { key, prefix, hash } = newApiKey();
    acc.apiKeyHash = hash;
    acc.apiKeyPrefix = prefix;
    persistAccountPatch(acc.id, { api_key_hash: hash, api_key_prefix: prefix });
    res.json({ ...accountOut(acc), api_key: key });
  });

  app.get("/api/accounts/:id/connections", requireAuth, (req: AuthedRequest, res) => {
    const acc = getOwnedAccount(req.user!, String(req.params.id));
    if (!acc) { res.status(404).json({ detail: "Account not found" }); return; }
    res.json(
      connectionEvents
        .filter((e) => e.accountId === acc.id)
        .slice(0, 50)
        .map((e) => ({
          state: e.state,
          reason: e.reason,
          terminal_id: e.terminalId,
          occurred_at: e.occurredAt,
        }))
    );
  });

  app.delete("/api/accounts/:id", requireAuth, (req: AuthedRequest, res) => {
    const acc = getOwnedAccount(req.user!, String(req.params.id));
    if (!acc) { res.status(404).json({ detail: "Account not found" }); return; }
    accountsById.delete(acc.id);
    deleteAccountDb(acc.id);
    for (let i = dealsStore.length - 1; i >= 0; i--) if (dealsStore[i].accountId === acc.id) dealsStore.splice(i, 1);
    for (let i = tradesStore.length - 1; i >= 0; i--) if (tradesStore[i].accountId === acc.id) tradesStore.splice(i, 1);
    for (let i = positionsStore.length - 1; i >= 0; i--) if (positionsStore[i].accountId === acc.id) positionsStore.splice(i, 1);
    for (let i = snapshotsStore.length - 1; i >= 0; i--) if (snapshotsStore[i].accountId === acc.id) snapshotsStore.splice(i, 1);
    res.json({ message: "Account removed" });
  });

  // Stage 4: Trades, Live Positions, Sync Logs
  app.get("/api/trades", requireAuth, (req: AuthedRequest, res) => {
    const user = req.user!;
    const accountId = typeof req.query.account_id === "string" && req.query.account_id ? req.query.account_id : null;
    if (accountId && !getOwnedAccount(user, accountId)) {
      res.status(404).json({ detail: "Account not found" });
      return;
    }
    const statusFilter = typeof req.query.status === "string" ? req.query.status : "";
    const symbol = typeof req.query.symbol === "string" ? req.query.symbol.toLowerCase() : "";
    const side = typeof req.query.side === "string" ? req.query.side : "";
    const result = typeof req.query.result === "string" ? req.query.result : "";
    const dateFrom = typeof req.query.date_from === "string" ? req.query.date_from : "";
    const dateTo = typeof req.query.date_to === "string" ? req.query.date_to : "";
    const sort = typeof req.query.sort === "string" ? req.query.sort : "close_time";
    const order = req.query.order === "asc" ? "asc" : "desc";
    const page = Math.max(1, Number(req.query.page ?? 1));
    const pageSize = Math.min(100, Math.max(1, Number(req.query.page_size ?? 25)));

    const userAccounts = new Map<string, StoredAccount>();
    for (const acc of accountsById.values()) {
      if (acc.userId === user.id) userAccounts.set(acc.id, acc);
    }

    let filtered = tradesStore.filter((t) => userAccounts.has(t.accountId));
    if (accountId) filtered = filtered.filter((t) => t.accountId === accountId);
    if (statusFilter) filtered = filtered.filter((t) => t.status === statusFilter);
    if (symbol) filtered = filtered.filter((t) => t.symbol.toLowerCase().includes(symbol));
    if (side) filtered = filtered.filter((t) => t.side === side);
    if (result === "win") filtered = filtered.filter((t) => t.netProfit > 0);
    else if (result === "loss") filtered = filtered.filter((t) => t.netProfit < 0);
    else if (result === "breakeven") filtered = filtered.filter((t) => t.netProfit === 0);
    if (dateFrom) filtered = filtered.filter((t) => localDateStr(t.closeTime ?? t.openTime, user.timezone) >= dateFrom);
    if (dateTo) filtered = filtered.filter((t) => localDateStr(t.closeTime ?? t.openTime, user.timezone) <= dateTo);

    const netProfitTotal = round2(filtered.reduce((s, t) => s + t.netProfit, 0));

    filtered.sort((a, b) => {
      let cmp = 0;
      if (sort === "open_time") cmp = a.openTime.localeCompare(b.openTime);
      else if (sort === "net_profit") cmp = a.netProfit - b.netProfit;
      else if (sort === "gross_profit") cmp = a.grossProfit - b.grossProfit;
      else if (sort === "volume") cmp = a.volume - b.volume;
      else if (sort === "duration") cmp = (a.durationSeconds ?? -1) - (b.durationSeconds ?? -1);
      else cmp = (a.closeTime ?? a.openTime).localeCompare(b.closeTime ?? b.openTime);
      if (cmp !== 0) return order === "asc" ? cmp : -cmp;
      return b.ticket - a.ticket;
    });

    const total = filtered.length;
    const items = filtered.slice((page - 1) * pageSize, page * pageSize).map((t) => {
      const acc = userAccounts.get(t.accountId)!;
      const brokerName = BROKERS.find((b) => b.id === acc.brokerId)?.name ?? "Other MT5 broker";
      return {
        id: t.id,
        account_id: t.accountId,
        account_name: acc.displayName,
        broker_name: brokerName,
        ticket: t.ticket,
        symbol: t.symbol,
        side: t.side,
        volume: t.volume,
        open_price: t.openPrice,
        close_price: t.closePrice,
        sl: t.sl,
        tp: t.tp,
        open_time: t.openTime,
        close_time: t.closeTime,
        duration_seconds: t.durationSeconds,
        gross_profit: t.grossProfit,
        commission: t.commission,
        swap: t.swap,
        net_profit: t.netProfit,
        magic: t.magic,
        comment: t.comment,
        status: t.status,
      };
    });

    res.json({ items, total, page, page_size: pageSize, net_profit_total: netProfitTotal });
  });

  app.get("/api/positions", requireAuth, (req: AuthedRequest, res) => {
    const user = req.user!;
    const accountId = typeof req.query.account_id === "string" && req.query.account_id ? req.query.account_id : null;
    if (accountId && !getOwnedAccount(user, accountId)) {
      res.status(404).json({ detail: "Account not found" });
      return;
    }
    const userAccounts = new Map<string, StoredAccount>();
    for (const acc of accountsById.values()) {
      if (acc.userId === user.id) userAccounts.set(acc.id, acc);
    }

    const items = positionsStore
      .filter((p) => userAccounts.has(p.accountId) && (!accountId || p.accountId === accountId))
      .map((p) => ({
        id: p.id,
        account_id: p.accountId,
        account_name: userAccounts.get(p.accountId)!.displayName,
        ticket: p.ticket,
        kind: p.kind,
        order_type: p.orderType,
        symbol: p.symbol,
        side: p.side,
        volume: p.volume,
        open_price: p.openPrice,
        current_price: p.currentPrice,
        sl: p.sl,
        tp: p.tp,
        profit: p.profit,
        swap: p.swap,
        magic: p.magic,
        comment: p.comment,
        open_time: p.openTime,
      }));
    const live = items.filter((i) => i.kind === "position");
    res.json({
      items,
      position_count: live.length,
      pending_count: items.length - live.length,
      floating_profit: round2(live.reduce((s, i) => s + i.profit + i.swap, 0)),
    });
  });

  app.get("/api/sync-logs", requireAuth, (req: AuthedRequest, res) => {
    const user = req.user!;
    const accountId = typeof req.query.account_id === "string" && req.query.account_id ? req.query.account_id : null;
    if (accountId && !getOwnedAccount(user, accountId)) {
      res.status(404).json({ detail: "Account not found" });
      return;
    }
    const userAccountIds = new Set([...accountsById.values()].filter((a) => a.userId === user.id).map((a) => a.id));
    res.json(
      syncLogsStore
        .filter((l) => userAccountIds.has(l.accountId) && (!accountId || l.accountId === accountId))
        .slice(0, 20)
        .map((l) => ({
          account_id: l.accountId,
          started_at: l.startedAt,
          finished_at: l.finishedAt,
          status: l.status,
          deals_received: l.dealsReceived,
          deals_inserted: l.dealsInserted,
          error: l.error,
        }))
    );
  });

  // Bridge auth helper
  async function getBridgeAccount(req: Request, res: Response): Promise<StoredAccount | null> {
    const apiKey = req.header("x-api-key");
    if (!apiKey) { res.status(401).json({ detail: "Missing API key" }); return null; }
    const hash = sha256Hex(apiKey);
    let acc = [...accountsById.values()].find((a) => a.apiKeyHash === hash);
    if (!acc && isSupabaseEnabled()) {
      await refreshSupabaseState(runtimeStores, true);
      acc = [...accountsById.values()].find((a) => a.apiKeyHash === hash);
    }
    if (!acc) { res.status(401).json({ detail: "Invalid API key" }); return null; }
    return acc;
  }

  const handleHeartbeat = async (req: Request, res: Response) => {
    const acc = await getBridgeAccount(req, res);
    if (!acc) return;
    if (Number(req.body?.login) !== acc.login) {
      res.status(403).json({ detail: "This key belongs to a different MT5 account number" });
      return;
    }
    if (!acc.isEnabled) {
      res.status(403).json({ detail: "This account is disconnected in the journal" });
      return;
    }
    const nowIso = new Date().toISOString();
    acc.lastHeartbeatAt = nowIso;
    if (typeof req.body?.terminal_id === "string" && req.body.terminal_id) {
      acc.terminalId = req.body.terminal_id.slice(0, 64);
    }
    acc.balance = Number(req.body?.balance ?? acc.balance);
    acc.equity = Number(req.body?.equity ?? acc.equity);
    if (typeof req.body?.currency === "string" && req.body.currency) {
      acc.currency = req.body.currency.slice(0, 8);
    }
    if (typeof req.body?.leverage === "number" && req.body.leverage > 0) {
      acc.leverage = req.body.leverage;
    }
    if (req.body?.terminal_connected !== false) {
      setAccountStatus(acc, "connected", null, true, false);
      const lastSnap = snapshotsStore
        .filter((s) => s.accountId === acc.id)
        .reduce<number>((m, s) => Math.max(m, new Date(s.takenAtIso).getTime()), 0);
      if (!lastSnap || Date.now() - lastSnap >= SNAPSHOT_INTERVAL_MS) {
        const snap: StoredSnapshot = {
          accountId: acc.id,
          takenAtIso: nowIso,
          balance: acc.balance,
          equity: acc.equity,
        };
        snapshotsStore.push(snap);
        persistSnapshot(snap);
      }
    } else {
      setAccountStatus(acc, "disconnected", "The MT5 terminal is not connected to the broker.", true, false);
    }
    persistAccountPatch(acc.id, {
      status: acc.status,
      terminal_id: acc.terminalId,
      last_heartbeat_at: acc.lastHeartbeatAt,
      balance: acc.balance,
      equity: acc.equity,
      currency: acc.currency,
      leverage: acc.leverage,
    });
    await flushPendingWrites();
    res.json({ ok: true, server_time: nowIso });
  };

  const handleSyncState = async (req: Request, res: Response) => {
    const acc = await getBridgeAccount(req, res);
    if (!acc) return;
    if (!acc.isEnabled) {
      res.status(403).json({ detail: "This account is disconnected in the journal" });
      return;
    }
    const mine = dealsStore.filter((d) => d.accountId === acc.id);
    const last = mine.reduce((m, d) => Math.max(m, d.timeSec), 0);
    res.json({ last_deal_time: last, deal_count: mine.length });
  };

  const handleSync = async (req: Request, res: Response) => {
    const acc = await getBridgeAccount(req, res);
    if (!acc) return;
    if (!acc.isEnabled) {
      res.status(403).json({ detail: "This account is disconnected in the journal" });
      return;
    }
    const startedAt = new Date().toISOString();
    const latestConnEvent = connectionEvents.find((e) => e.accountId === acc.id);
    const brokerDisconnected =
      acc.status === "disconnected" &&
      latestConnEvent?.state === "disconnected" &&
      latestConnEvent.reason === "The MT5 terminal is not connected to the broker.";
    if (!brokerDisconnected) {
      acc.lastHeartbeatAt = startedAt;
      setAccountStatus(acc, "connected", null, true, false);
      persistAccountPatch(acc.id, {
        last_heartbeat_at: startedAt,
        status: "connected",
      });
    }
    const dealsIn = Array.isArray(req.body?.deals) ? req.body.deals : [];
    const positionsIn = req.body?.positions;

    const existingTickets = new Set(dealsStore.filter((d) => d.accountId === acc.id).map((d) => d.ticket));
    const insertedDeals: StoredDeal[] = [];
    let inserted = 0;
    const touched = new Set<number>();

    for (const d of dealsIn) {
      if (typeof d?.ticket !== "number" || typeof d?.kind !== "string" || typeof d?.time !== "number") {
        res.status(422).json({ detail: "Invalid deal payload" });
        return;
      }
      if (existingTickets.has(d.ticket)) continue;
      existingTickets.add(d.ticket);
      const kind = String(d.kind).trim().toLowerCase();
      const entry = typeof d.entry === "string" && d.entry.trim() ? d.entry.trim().toLowerCase() : null;
      const posId = typeof d.position_id === "number" && d.position_id ? d.position_id : null;
      const dealRow: StoredDeal = {
        accountId: acc.id,
        ticket: d.ticket,
        order: typeof d.order === "number" ? d.order : null,
        positionId: posId,
        kind,
        entry,
        symbol: typeof d.symbol === "string" && d.symbol ? d.symbol : null,
        volume: round2(Number(d.volume ?? 0)),
        price: round5(Number(d.price ?? 0)),
        profit: round2(Number(d.profit ?? 0)),
        commission: round2(Number(d.commission ?? 0)),
        swap: round2(Number(d.swap ?? 0)),
        sl: round5(Number(d.sl ?? 0)),
        tp: round5(Number(d.tp ?? 0)),
        magic: Number(d.magic ?? 0),
        comment: typeof d.comment === "string" ? d.comment : null,
        timeSec: d.time,
        timeIso: new Date(d.time * 1000).toISOString(),
      };
      dealsStore.push(dealRow);
      insertedDeals.push(dealRow);
      inserted++;
      if ((kind === "buy" || kind === "sell") && posId) touched.add(posId);
    }
    const syncEvents: { kind: "opened" | "closed"; trade: StoredTrade }[] = [];
    const touchedTrades: StoredTrade[] = [];
    for (const pid of touched) {
      const ev = rebuildTradeForPosition(acc, pid, touchedTrades);
      if (ev) syncEvents.push(ev);
    }

    let nextPositions: StoredPosition[] = [];
    if (Array.isArray(positionsIn)) {
      for (let i = positionsStore.length - 1; i >= 0; i--) {
        if (positionsStore[i].accountId === acc.id) positionsStore.splice(i, 1);
      }
      for (const p of positionsIn) {
        const kind = p.kind === "pending" ? "pending" : "position";
        const side = p.side === "sell" ? "sell" : "buy";
        const posRow: StoredPosition = {
          id: crypto.randomUUID(),
          accountId: acc.id,
          ticket: Number(p.ticket),
          kind,
          orderType: typeof p.order_type === "string" ? p.order_type : null,
          symbol: String(p.symbol ?? ""),
          side,
          volume: round2(Number(p.volume ?? 0)),
          openPrice: round5(Number(p.open_price ?? 0)),
          currentPrice: p.current_price !== null && p.current_price !== undefined ? round5(Number(p.current_price)) : null,
          sl: p.sl ? round5(Number(p.sl)) : null,
          tp: p.tp ? round5(Number(p.tp)) : null,
          profit: round2(Number(p.profit ?? 0)),
          swap: round2(Number(p.swap ?? 0)),
          magic: Number(p.magic ?? 0),
          comment: typeof p.comment === "string" ? p.comment : null,
          openTime: new Date(Number(p.time ?? 0) * 1000).toISOString(),
        };
        positionsStore.push(posRow);
        nextPositions.push(posRow);
      }
    }

    const [dealsErr, tradesErr, posErr] = await Promise.all([
      persistDealsBatchNow(insertedDeals),
      persistTradesBatchNow(touchedTrades),
      Array.isArray(positionsIn) ? syncPositionsNow(acc.id, nextPositions) : Promise.resolve(null),
    ]);
    const dbErr = dealsErr || tradesErr || posErr;
    if (dbErr) {
      const errLog: StoredSyncLog = {
        accountId: acc.id,
        startedAt,
        finishedAt: new Date().toISOString(),
        status: "error",
        dealsReceived: dealsIn.length,
        dealsInserted: 0,
        error: dbErr,
      };
      syncLogsStore.unshift(errLog);
      persistSyncLog(errLog);
      await flushPendingWrites();
      res.status(500).json({ detail: dbErr });
      return;
    }

    const logEntry: StoredSyncLog = {
      accountId: acc.id,
      startedAt,
      finishedAt: new Date().toISOString(),
      status: "ok",
      dealsReceived: dealsIn.length,
      dealsInserted: inserted,
      error: null,
    };
    syncLogsStore.unshift(logEntry);
    persistSyncLog(logEntry);

    if (!req.body?.backfill) {
      const nowMs = Date.now();
      const cur = acc.currency ? ` ${acc.currency}` : "";
      for (const ev of syncEvents) {
        const t = ev.trade;
        if (ev.kind === "opened" && nowMs - new Date(t.openTime).getTime() <= RECENT_TRADE_MS) {
          addNotification(
            acc.userId,
            "trade_opened",
            `Trade opened: ${t.side.toUpperCase()} ${t.volume} ${t.symbol}`,
            `${acc.displayName} at ${t.openPrice}`,
            acc.id
          );
        } else if (ev.kind === "closed" && t.closeTime && nowMs - new Date(t.closeTime).getTime() <= RECENT_TRADE_MS) {
          const sign = t.netProfit >= 0 ? "+" : "";
          addNotification(
            acc.userId,
            "trade_closed",
            `Trade closed: ${t.symbol} ${sign}${t.netProfit.toFixed(2)}`,
            `${acc.displayName}: ${t.side.toUpperCase()} ${t.volume} lots, net P/L ${sign}${t.netProfit.toFixed(2)}${cur}`,
            acc.id
          );
        }
      }
    }

    const owner = usersById.get(acc.userId);
    if (inserted > 0) {
      syncDailyStatsForAccount(acc.id, owner?.timezone ?? "Africa/Dar_es_Salaam");
    }
    if (owner) {
      try {
        raiseAlerts(owner);
      } catch {
        // alerts must never break sync
      }
    }

    await flushPendingWrites();
    res.json({
      ok: true,
      deals_received: dealsIn.length,
      deals_inserted: inserted,
      trades_updated: touched.size,
    });
  };

  app.post("/api/bridge/heartbeat", handleHeartbeat);
  app.post("/bridge/heartbeat", handleHeartbeat);
  app.get("/api/bridge/sync-state", handleSyncState);
  app.get("/bridge/sync-state", handleSyncState);
  app.post("/api/bridge/sync", handleSync);
  app.post("/bridge/sync", handleSync);

  // Stage 5: Analytics, Calendar & Account Comparison
  const SESSIONS: [string, string, string][] = [
    ["asian", "Asian", "00-07"],
    ["london", "London", "07-12"],
    ["overlap", "London / NY", "12-16"],
    ["new_york", "New York", "16-21"],
    ["off_hours", "Off-hours", "21-24"],
  ];
  const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

  function sessionKey(iso: string): string {
    const h = new Date(iso).getUTCHours();
    if (h < 7) return "asian";
    if (h < 12) return "london";
    if (h < 16) return "overlap";
    if (h < 21) return "new_york";
    return "off_hours";
  }

  function mondayOf(isoDate: string): string {
    const [y, m, d] = isoDate.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    const wd = (dt.getUTCDay() + 6) % 7;
    dt.setUTCDate(dt.getUTCDate() - wd);
    return dt.toISOString().slice(0, 10);
  }

  function weekdayIndex(isoDate: string): number {
    const [y, m, d] = isoDate.split("-").map(Number);
    return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
  }

  function periodKey(isoDate: string, gran: string): string {
    if (gran === "weekly") return mondayOf(isoDate);
    if (gran === "monthly") return isoDate.slice(0, 7);
    if (gran === "yearly") return isoDate.slice(0, 4);
    return isoDate;
  }

  function computeMetrics(trades: StoredTrade[]) {
    const ordered = [...trades].sort(
      (a, b) => (a.closeTime ?? a.openTime).localeCompare(b.closeTime ?? b.openTime) || a.openTime.localeCompare(b.openTime)
    );
    const nets = ordered.map((t) => t.netProfit);
    const total = nets.length;
    const wins = nets.filter((n) => n > 0).length;
    const losses = nets.filter((n) => n < 0).length;
    const breakeven = nets.filter((n) => n === 0).length;
    const grossProfit = round2(nets.filter((n) => n > 0).reduce((s, n) => s + n, 0));
    const grossLoss = round2(nets.filter((n) => n < 0).reduce((s, n) => s + n, 0));
    const netProfit = round2(nets.reduce((s, n) => s + n, 0));
    const commission = round2(ordered.reduce((s, t) => s + t.commission, 0));
    const swap = round2(ordered.reduce((s, t) => s + t.swap, 0));
    const winRate = total ? Math.round((wins / total) * 1000) / 10 : 0;
    const profitFactor = grossLoss < 0 ? round2(grossProfit / Math.abs(grossLoss)) : grossProfit > 0 ? null : 0;
    const avgWin = wins ? round2(grossProfit / wins) : 0;
    const avgLoss = losses ? round2(Math.abs(grossLoss) / losses) : 0;
    const avgRr = avgLoss > 0 ? round2(avgWin / avgLoss) : null;
    const expectancy = total ? round2(netProfit / total) : 0;
    const bestTrade = total ? round2(Math.max(...nets)) : null;
    const worstTrade = total ? round2(Math.min(...nets)) : null;

    let ws = 0, maxWs = 0, ls = 0, maxLs = 0;
    for (const n of nets) {
      if (n > 0) { ws++; ls = 0; maxWs = Math.max(maxWs, ws); }
      else if (n < 0) { ls++; ws = 0; maxLs = Math.max(maxLs, ls); }
      else { ws = 0; ls = 0; }
    }
    const durs = ordered.map((t) => t.durationSeconds).filter((d): d is number => d !== null);
    const avgDuration = durs.length ? Math.round(durs.reduce((s, d) => s + d, 0) / durs.length) : null;
    const totalLots = round2(ordered.reduce((s, t) => s + t.volume, 0));

    return {
      trades: total,
      wins,
      losses,
      breakeven,
      win_rate: winRate,
      total_profit: grossProfit,
      total_loss: grossLoss,
      gross_profit: grossProfit,
      gross_loss: grossLoss,
      net_profit: netProfit,
      commission,
      swap,
      profit_factor: profitFactor,
      avg_win: avgWin,
      avg_loss: avgLoss,
      avg_rr: avgRr,
      rr_basis: "payoff",
      expectancy,
      best_trade: bestTrade,
      worst_trade: worstTrade,
      max_win_streak: maxWs,
      max_loss_streak: maxLs,
      avg_duration_seconds: avgDuration,
      total_lots: totalLots,
    };
  }

  function buildBuckets(trades: StoredTrade[], cashDeals: StoredDeal[], tz: string, gran: string) {
    const tMap = new Map<string, StoredTrade[]>();
    const cMap = new Map<string, StoredDeal[]>();
    for (const t of trades) {
      const k = periodKey(localDateStr(t.closeTime ?? t.openTime, tz), gran);
      const arr = tMap.get(k) ?? [];
      arr.push(t);
      tMap.set(k, arr);
    }
    for (const d of cashDeals) {
      const k = periodKey(localDateStr(d.timeIso, tz), gran);
      const arr = cMap.get(k) ?? [];
      arr.push(d);
      cMap.set(k, arr);
    }
    const keys = [...new Set([...tMap.keys(), ...cMap.keys()])].sort();
    return keys.map((k) => {
      const m = computeMetrics(tMap.get(k) ?? []);
      const cash = cMap.get(k) ?? [];
      const deposits = round2(cash.filter((b) => b.profit > 0).reduce((s, b) => s + b.profit, 0));
      const withdrawals = round2(-cash.filter((b) => b.profit < 0).reduce((s, b) => s + b.profit, 0));
      return {
        key: k,
        period: k,
        trades: m.trades,
        wins: m.wins,
        losses: m.losses,
        breakeven: m.breakeven,
        win_rate: m.win_rate,
        profit: m.gross_profit,
        loss: m.gross_loss,
        net: m.net_profit,
        gross_profit: m.gross_profit,
        gross_loss: m.gross_loss,
        net_profit: m.net_profit,
        commission: m.commission,
        swap: m.swap,
        lots: m.total_lots,
        deposits,
        withdrawals,
      };
    });
  }

  function buildCurves(
    allTrades: StoredTrade[],
    allCash: StoredDeal[],
    snaps: StoredSnapshot[],
    currentBalance: number,
    currentEquity: number,
    tz: string,
    dateFrom: string,
    dateTo: string
  ) {
    const totalAllTrades = allTrades.reduce((s, t) => s + t.netProfit, 0);
    const totalAllCash = allCash.reduce((s, d) => s + d.profit, 0);
    const anchorStart = Math.max(0, currentBalance - totalAllTrades - totalAllCash);

    const tradeByDay = new Map<string, number>();
    const cashByDay = new Map<string, number>();
    let preTrade = 0;
    let preCash = 0;

    for (const t of allTrades) {
      const d = localDateStr(t.closeTime ?? t.openTime, tz);
      if (dateTo && d > dateTo) continue;
      if (dateFrom && d < dateFrom) preTrade += t.netProfit;
      else tradeByDay.set(d, (tradeByDay.get(d) ?? 0) + t.netProfit);
    }
    for (const b of allCash) {
      const d = localDateStr(b.timeIso, tz);
      if (dateTo && d > dateTo) continue;
      if (dateFrom && d < dateFrom) preCash += b.profit;
      else cashByDay.set(d, (cashByDay.get(d) ?? 0) + b.profit);
    }

    const floatByDay = new Map<string, number>();
    const snapDates = new Set<string>();
    for (const s of [...snaps].sort((a, b) => a.takenAtIso.localeCompare(b.takenAtIso))) {
      const d = localDateStr(s.takenAtIso, tz);
      if (dateFrom && d < dateFrom) continue;
      if (dateTo && d > dateTo) continue;
      snapDates.add(d);
      floatByDay.set(d, s.equity - s.balance);
    }

    const todayStr = localDateStr(new Date().toISOString(), tz);
    const daySet = new Set<string>([...tradeByDay.keys(), ...cashByDay.keys(), ...snapDates]);
    if ((!dateFrom || todayStr >= dateFrom) && (!dateTo || todayStr <= dateTo) && Math.abs(currentEquity - currentBalance) > 0.005) {
      daySet.add(todayStr);
      floatByDay.set(todayStr, currentEquity - currentBalance);
    }
    const days = [...daySet].sort();

    let runningBalance = anchorStart + preTrade + preCash;
    let peak = runningBalance;
    let cumPl = 0;
    let maxDd = 0;
    let maxDdPct = 0;

    const points = days.map((d) => {
      const cash = cashByDay.get(d) ?? 0;
      const dayNet = tradeByDay.get(d) ?? 0;
      if (cash !== 0) {
        if (runningBalance > 0 && runningBalance + cash > 0) {
          peak *= (runningBalance + cash) / runningBalance;
          runningBalance += cash;
        } else {
          runningBalance += cash;
          peak = Math.max(runningBalance, peak + cash);
        }
      }
      runningBalance += dayNet;
      cumPl += dayNet;
      const floating = floatByDay.get(d) ?? 0;
      const eq = runningBalance + floating;
      peak = Math.max(peak, eq);
      const dd = Math.max(0, peak - eq);
      const ddPct = peak > 0 ? round2((dd / peak) * 100) : 0;
      maxDd = Math.max(maxDd, dd);
      maxDdPct = Math.max(maxDdPct, ddPct);
      return {
        date: d,
        label: d.slice(5),
        balance: round2(runningBalance),
        equity: round2(eq),
        net_profit: round2(dayNet),
        cumulative_pl: round2(cumPl),
        drawdown: round2(dd),
        drawdown_pct: ddPct,
      };
    });

    return { points, maxDd: round2(maxDd), maxDdPct: points.length ? round2(maxDdPct) : null };
  }

  function inRange(d: string, from: string, to: string): boolean {
    if (from && d < from) return false;
    if (to && d > to) return false;
    return true;
  }

  function buildOverviewPayload(
    user: StoredUser,
    accountId: string | null,
    symbol: string,
    dateFrom: string,
    dateTo: string,
    gran: string
  ) {
    const scopedAccounts = [...accountsById.values()].filter(
      (a) => a.userId === user.id && (!accountId || a.id === accountId)
    );
    const accIds = new Set(scopedAccounts.map((a) => a.id));
    const currencies = new Set(scopedAccounts.map((a) => a.currency).filter((c): c is string => Boolean(c)));
    const currency = currencies.size === 1 ? [...currencies][0] : null;
    const totalBal = round2(scopedAccounts.reduce((s, a) => s + a.balance, 0));
    const totalEq = round2(scopedAccounts.reduce((s, a) => s + a.equity, 0));
    const connected = scopedAccounts.filter((a) => effectiveStatus(a) === "connected").length;
    const floatingProfit = round2(
      positionsStore.filter((p) => accIds.has(p.accountId) && p.kind === "position").reduce((s, p) => s + p.profit + p.swap, 0)
    );

    const allTrades = tradesStore.filter((t) => accIds.has(t.accountId) && t.status === "closed" && t.closeTime !== null);
    const scopedTrades = symbol
      ? allTrades.filter((t) => t.symbol.toLowerCase().includes(symbol.toLowerCase()))
      : allTrades;
    const allCash = dealsStore.filter((d) => accIds.has(d.accountId) && d.kind === "balance");
    const allSnaps = snapshotsStore.filter((s) => accIds.has(s.accountId));

    const filteredTrades = scopedTrades.filter((t) => inRange(localDateStr(t.closeTime!, user.timezone), dateFrom, dateTo));
    const filteredCash = allCash.filter((b) => inRange(localDateStr(b.timeIso, user.timezone), dateFrom, dateTo));

    const todayStr = localDateStr(new Date().toISOString(), user.timezone);
    const todayM = computeMetrics(scopedTrades.filter((t) => localDateStr(t.closeTime!, user.timezone) === todayStr));
    const summaryBase = computeMetrics(filteredTrades);
    const { points, maxDd, maxDdPct } = buildCurves(scopedTrades, allCash, allSnaps, totalBal, totalEq, user.timezone, dateFrom, dateTo);

    const dailyRows = buildBuckets(filteredTrades, filteredCash, user.timezone, "daily");
    const weeklyRows = buildBuckets(filteredTrades, filteredCash, user.timezone, "weekly");
    const monthlyRows = buildBuckets(filteredTrades, filteredCash, user.timezone, "monthly");
    const yearlyRows = buildBuckets(filteredTrades, filteredCash, user.timezone, "yearly");
    const tradeDays = dailyRows.filter((d) => d.trades > 0);
    const bestDay = tradeDays.length ? tradeDays.reduce((a, b) => (b.net > a.net ? b : a)) : null;
    const worstDay = tradeDays.length ? tradeDays.reduce((a, b) => (b.net < a.net ? b : a)) : null;

    const symGroups = new Map<string, StoredTrade[]>();
    for (const t of filteredTrades) {
      const arr = symGroups.get(t.symbol || "UNKNOWN") ?? [];
      arr.push(t);
      symGroups.set(t.symbol || "UNKNOWN", arr);
    }
    const bySymbol = [...symGroups.entries()]
      .map(([key, items]) => {
        const m = computeMetrics(items);
        return {
          symbol: key,
          key,
          trades: m.trades,
          wins: m.wins,
          losses: m.losses,
          win_rate: m.win_rate,
          profit: m.gross_profit,
          loss: m.gross_loss,
          net: m.net_profit,
          gross_profit: m.gross_profit,
          gross_loss: m.gross_loss,
          net_profit: m.net_profit,
          lots: m.total_lots,
          profit_factor: m.profit_factor,
        };
      })
      .sort((a, b) => b.net_profit - a.net_profit || b.trades - a.trades || a.key.localeCompare(b.key));

    const mostProf = bySymbol[0] ?? null;
    const leastProf = bySymbol.length
      ? bySymbol.reduce((a, b) => (b.net < a.net || (b.net === a.net && b.symbol < a.symbol) ? b : a))
      : null;

    const summary = {
      ...summaryBase,
      max_drawdown: maxDd,
      max_drawdown_pct: maxDdPct,
      deposits: round2(filteredCash.filter((b) => b.profit > 0).reduce((s, b) => s + b.profit, 0)),
      withdrawals: round2(-filteredCash.filter((b) => b.profit < 0).reduce((s, b) => s + b.profit, 0)),
      trading_days: tradeDays.length,
      best_day: bestDay ? { key: bestDay.key, net: bestDay.net } : null,
      worst_day: worstDay ? { key: worstDay.key, net: worstDay.net } : null,
      most_profitable: mostProf ? { symbol: mostProf.symbol, net: mostProf.net } : null,
      least_profitable: leastProf ? { symbol: leastProf.symbol, net: leastProf.net } : null,
    };

    const bySession = SESSIONS.map(([key, session, hours_utc]) => {
      const m = computeMetrics(filteredTrades.filter((t) => sessionKey(t.openTime) === key));
      return {
        key,
        session,
        hours_utc,
        label: `${session} (${hours_utc} UTC)`,
        trades: m.trades,
        wins: m.wins,
        losses: m.losses,
        win_rate: m.win_rate,
        net: m.net_profit,
        net_profit: m.net_profit,
        lots: m.total_lots,
      };
    });

    const bySide = (["buy", "sell"] as const).map((side) => {
      const m = computeMetrics(filteredTrades.filter((t) => t.side === side));
      return {
        key: side,
        trades: m.trades,
        wins: m.wins,
        losses: m.losses,
        win_rate: m.win_rate,
        net: m.net_profit,
        net_profit: m.net_profit,
        lots: m.total_lots,
      };
    });

    const byWeekday = WEEKDAYS.map((label, idx) => {
      const m = computeMetrics(filteredTrades.filter((t) => weekdayIndex(localDateStr(t.closeTime!, user.timezone)) === idx));
      return {
        key: String(idx),
        label,
        trades: m.trades,
        wins: m.wins,
        losses: m.losses,
        win_rate: m.win_rate,
        net: m.net_profit,
        net_profit: m.net_profit,
      };
    });

    const granMap: Record<string, typeof dailyRows> = {
      daily: dailyRows,
      weekly: weeklyRows,
      monthly: monthlyRows,
      yearly: yearlyRows,
    };

    return {
      has_accounts: scopedAccounts.length > 0,
      has_trades: allTrades.length > 0,
      currency,
      mixed_currencies: currencies.size > 1,
      accounts: {
        total: scopedAccounts.length,
        connected,
        balance: totalBal,
        equity: totalEq,
        floating_profit: floatingProfit,
      },
      today: {
        profit: todayM.gross_profit,
        loss: todayM.gross_loss,
        net: todayM.net_profit,
        total_profit: todayM.gross_profit,
        total_loss: todayM.gross_loss,
        net_profit: todayM.net_profit,
        trades: todayM.trades,
        wins: todayM.wins,
        losses: todayM.losses,
      },
      summary,
      curve: points,
      curves: points,
      daily: dailyRows,
      weekly: weeklyRows,
      monthly: monthlyRows,
      yearly: yearlyRows,
      buckets: granMap[gran] ?? dailyRows,
      by_symbol: bySymbol,
      by_session: bySession,
      by_side: bySide,
      by_weekday: byWeekday,
    };
  }

  app.get("/api/analytics/overview", requireAuth, (req: AuthedRequest, res) => {
    const user = req.user!;
    const accountId = typeof req.query.account_id === "string" && req.query.account_id ? req.query.account_id : null;
    if (accountId && !getOwnedAccount(user, accountId)) {
      res.status(404).json({ detail: "Account not found" });
      return;
    }
    const dateFrom = typeof req.query.date_from === "string" ? req.query.date_from : "";
    const dateTo = typeof req.query.date_to === "string" ? req.query.date_to : "";
    if (dateFrom && dateTo && dateFrom > dateTo) {
      res.status(400).json({ detail: "date_from must be on or before date_to" });
      return;
    }
    const symbol = typeof req.query.symbol === "string" ? req.query.symbol.trim() : "";
    const gran =
      req.query.granularity === "weekly" || req.query.granularity === "monthly" || req.query.granularity === "yearly"
        ? req.query.granularity
        : "daily";
    res.json(buildOverviewPayload(user, accountId, symbol, dateFrom, dateTo, gran));
  });

  app.get("/api/analytics/accounts", requireAuth, (req: AuthedRequest, res) => {
    const user = req.user!;
    const dateFrom = typeof req.query.date_from === "string" ? req.query.date_from : "";
    const dateTo = typeof req.query.date_to === "string" ? req.query.date_to : "";
    if (dateFrom && dateTo && dateFrom > dateTo) {
      res.status(400).json({ detail: "date_from must be on or before date_to" });
      return;
    }
    const userAccounts = [...accountsById.values()]
      .filter((a) => a.userId === user.id)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

    const out = userAccounts.map((acc) => {
      const brokerName = BROKERS.find((b) => b.id === acc.brokerId)?.name ?? "Other MT5 broker";
      const allT = tradesStore.filter((t) => t.accountId === acc.id && t.status === "closed" && t.closeTime !== null);
      const allC = dealsStore.filter((d) => d.accountId === acc.id && d.kind === "balance");
      const allS = snapshotsStore.filter((s) => s.accountId === acc.id);
      const filtered = allT.filter((t) => inRange(localDateStr(t.closeTime!, user.timezone), dateFrom, dateTo));
      const m = computeMetrics(filtered);
      const { maxDd, maxDdPct } = buildCurves(allT, allC, allS, acc.balance, acc.equity, user.timezone, dateFrom, dateTo);
      return {
        id: acc.id,
        display_name: acc.displayName,
        broker_name: brokerName,
        login: acc.login,
        status: effectiveStatus(acc),
        currency: acc.currency,
        leverage: acc.leverage,
        balance: acc.balance,
        equity: acc.equity,
        trades: m.trades,
        wins: m.wins,
        losses: m.losses,
        win_rate: m.win_rate,
        gross_profit: m.gross_profit,
        gross_loss: m.gross_loss,
        net_profit: m.net_profit,
        profit_factor: m.profit_factor,
        avg_rr: m.avg_rr ?? 0,
        total_lots: m.total_lots,
        max_drawdown: maxDd,
        max_drawdown_pct: maxDdPct ?? 0,
      };
    });
    res.json(out);
  });

  app.get("/api/analytics/calendar", requireAuth, (req: AuthedRequest, res) => {
    const user = req.user!;
    const accountId = typeof req.query.account_id === "string" && req.query.account_id ? req.query.account_id : null;
    if (accountId && !getOwnedAccount(user, accountId)) {
      res.status(404).json({ detail: "Account not found" });
      return;
    }
    const todayStr = localDateStr(new Date().toISOString(), user.timezone);
    const month = typeof req.query.month === "string" && req.query.month ? req.query.month : todayStr.slice(0, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      res.status(400).json({ detail: "month must be YYYY-MM" });
      return;
    }
    const accIds = new Set(
      [...accountsById.values()].filter((a) => a.userId === user.id && (!accountId || a.id === accountId)).map((a) => a.id)
    );
    const mTrades = tradesStore.filter(
      (t) => accIds.has(t.accountId) && t.status === "closed" && t.closeTime !== null && localDateStr(t.closeTime, user.timezone).startsWith(month)
    );
    const mCash = dealsStore.filter(
      (d) => accIds.has(d.accountId) && d.kind === "balance" && localDateStr(d.timeIso, user.timezone).startsWith(month)
    );
    const days = buildBuckets(mTrades, mCash, user.timezone, "daily").map((r) => ({
      date: r.period,
      trades: r.trades,
      wins: r.wins,
      losses: r.losses,
      breakeven: r.breakeven,
      gross_profit: r.gross_profit,
      gross_loss: r.gross_loss,
      net_profit: r.net_profit,
      deposits: r.deposits,
      withdrawals: r.withdrawals,
    }));

    res.json({
      month,
      timezone: user.timezone,
      month_net: round2(days.reduce((s, d) => s + d.net_profit, 0)),
      month_trades: days.reduce((s, d) => s + d.trades, 0),
      winning_days: days.filter((d) => d.net_profit > 0).length,
      losing_days: days.filter((d) => d.net_profit < 0).length,
      days,
    });
  });

  // Stage 6: Risk Management (ALERT ONLY)
  const RISK_WARN_AT = 80.0;
  const RISK_TITLES: Record<string, string> = {
    profit_target_reached: "Daily profit target reached",
    daily_loss_limit: "Daily loss limit reached",
    drawdown_limit: "Maximum drawdown limit reached",
    risk_per_trade_limit: "Risk per trade limit exceeded",
    max_trades_limit: "Maximum trades per day exceeded",
  };
  const RISK_KIND: Record<string, string> = {
    daily_profit_target: "profit_target_reached",
    daily_max_loss: "daily_loss_limit",
    max_drawdown_pct: "drawdown_limit",
    risk_per_trade_pct: "risk_per_trade_limit",
    max_trades_per_day: "max_trades_limit",
  };
  const RISK_ONLY = " The journal only warns you; it never closes or changes trades.";
  const fmtMoneyText = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  function getRiskLimits(userId: string): RiskLimits {
    let lim = riskSettingsByUser.get(userId);
    if (!lim) {
      lim = {
        daily_profit_target: null,
        daily_max_loss: null,
        max_drawdown_pct: null,
        risk_per_trade_pct: null,
        max_trades_per_day: null,
      };
      riskSettingsByUser.set(userId, lim);
    }
    return lim;
  }

  function evalRiskItem(
    key: keyof RiskLimits,
    label: string,
    unit: "amount" | "percent" | "count",
    limit: number | null,
    value: number | null,
    overOnly = false
  ) {
    const base = {
      key,
      label,
      unit,
      limit,
      value,
      utilization: null as number | null,
      state: "unset",
      message: "No limit set.",
    };
    if (limit === null) return base;
    if (value === null) {
      return {
        ...base,
        state: "unknown",
        message: "Not enough data yet (needs a balance from a connected terminal).",
      };
    }
    const util = (value / limit) * 100;
    const breached = overOnly ? value > limit : value >= limit;
    const state = breached ? "breached" : util >= RISK_WARN_AT ? "warning" : "ok";
    return { ...base, utilization: Math.round(util * 10) / 10, state };
  }

  function evaluateRisk(
    limits: RiskLimits,
    facts: {
      realized_today: number;
      floating: number;
      trades_opened_today: number;
      drawdown_pct: number | null;
      worst_loss_pct: number | null;
    }
  ) {
    const items = [];
    const target = limits.daily_profit_target;
    const realized = facts.realized_today;
    const profitItem = {
      key: "daily_profit_target" as keyof RiskLimits,
      label: "Daily profit target",
      unit: "amount" as const,
      limit: target,
      value: round2(realized),
      utilization: null as number | null,
      state: "unset",
      message: "No limit set.",
    };
    if (target !== null) {
      profitItem.utilization = Math.round((Math.max(realized, 0) / target) * 1000) / 10;
      const reached = realized >= target;
      profitItem.state = reached ? "reached" : "ok";
      profitItem.message = reached
        ? `Today's profit is ${fmtMoneyText(realized)}, which reaches your target of ${fmtMoneyText(target)}.`
        : `${fmtMoneyText(realized)} of ${fmtMoneyText(target)} so far today.`;
    }
    items.push(profitItem);

    const lossLimit = limits.daily_max_loss;
    const loss = Math.max(0, -(realized + facts.floating));
    const lossItem = evalRiskItem("daily_max_loss", "Daily maximum loss", "amount", lossLimit, round2(loss));
    if (lossItem.state === "breached") {
      lossItem.message =
        `Today's loss, including open trades, is ${fmtMoneyText(loss)}. This reaches your daily limit of ${fmtMoneyText(lossLimit!)}.` +
        RISK_ONLY;
    } else if (lossLimit !== null) {
      lossItem.message = `Today's loss is ${fmtMoneyText(loss)}: ${Math.round(lossItem.utilization ?? 0)}% of your ${fmtMoneyText(lossLimit)} limit.`;
    }
    items.push(lossItem);

    const ddLimit = limits.max_drawdown_pct;
    const dd = facts.drawdown_pct;
    const ddItem = evalRiskItem("max_drawdown_pct", "Maximum drawdown", "percent", ddLimit, dd === null ? null : round2(dd));
    if (ddItem.state === "breached") {
      ddItem.message = `Current drawdown is ${dd!.toFixed(2)}%, at or above your ${ddLimit}% limit.` + RISK_ONLY;
    } else if (ddItem.state === "ok" || ddItem.state === "warning") {
      ddItem.message = `Current drawdown is ${dd!.toFixed(2)}%: ${Math.round(ddItem.utilization ?? 0)}% of your ${ddLimit}% limit.`;
    }
    items.push(ddItem);

    const rptLimit = limits.risk_per_trade_pct;
    const worstPct = facts.worst_loss_pct;
    const rptItem = evalRiskItem(
      "risk_per_trade_pct",
      "Risk per trade",
      "percent",
      rptLimit,
      worstPct === null ? null : round2(worstPct)
    );
    if (rptItem.state === "breached") {
      rptItem.message = `Your largest loss today is ${worstPct!.toFixed(2)}% of the balance, at or above your ${rptLimit}% limit.` + RISK_ONLY;
    } else if (rptItem.state === "ok" || rptItem.state === "warning") {
      rptItem.message = `Largest loss today is ${worstPct!.toFixed(2)}% of the balance (limit ${rptLimit}%).`;
    }
    items.push(rptItem);

    const maxTradesLimit = limits.max_trades_per_day;
    const openedToday = facts.trades_opened_today;
    const tradesItem = evalRiskItem(
      "max_trades_per_day",
      "Maximum trades per day",
      "count",
      maxTradesLimit,
      openedToday,
      true
    );
    if (tradesItem.state === "breached") {
      tradesItem.message = `You opened ${openedToday} trades today, more than your limit of ${maxTradesLimit}.` + RISK_ONLY;
    } else if (maxTradesLimit !== null) {
      tradesItem.message = `${openedToday} of ${maxTradesLimit} trades opened today.`;
    }
    items.push(tradesItem);

    return items;
  }

  function shiftDateStr(iso: string, delta: number): string {
    const [y, m, d] = iso.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
  }

  function gatherRiskFacts(user: StoredUser, accountId: string | null, full: boolean, needDd: boolean) {
    const scopedAccounts = [...accountsById.values()].filter(
      (a) => a.userId === user.id && (!accountId || a.id === accountId)
    );
    const accIds = new Set(scopedAccounts.map((a) => a.id));
    const todayStr = localDateStr(new Date().toISOString(), user.timezone);
    const closedToday = tradesStore.filter(
      (t) => accIds.has(t.accountId) && t.status === "closed" && t.closeTime !== null && localDateStr(t.closeTime, user.timezone) === todayStr
    );
    const nets = closedToday.map((t) => t.netProfit);
    const openedToday = tradesStore.filter(
      (t) => accIds.has(t.accountId) && localDateStr(t.openTime, user.timezone) === todayStr
    ).length;
    const floats = positionsStore
      .filter((p) => accIds.has(p.accountId) && p.kind === "position")
      .map((p) => p.profit + p.swap);
    const balance = round2(scopedAccounts.reduce((s, a) => s + a.balance, 0));
    const equity = round2(scopedAccounts.reduce((s, a) => s + a.equity, 0));
    const worstLoss = Math.max(0, ...[...nets, ...floats].filter((n) => n < 0).map((n) => -n));
    const currencies = new Set(scopedAccounts.map((a) => a.currency).filter((c): c is string => Boolean(c)));

    let drawdownPct: number | null = null;
    let maxDrawdownPct: number | null = null;
    let consistency: {
      trading_days: number;
      winning_days: number;
      green_day_rate: number | null;
      best_day_share: number | null;
    } | null = null;

    if (full || needDd) {
      const allT = tradesStore.filter((t) => accIds.has(t.accountId) && t.status === "closed" && t.closeTime !== null);
      const allC = dealsStore.filter((d) => accIds.has(d.accountId) && d.kind === "balance");
      const allS = snapshotsStore.filter((s) => accIds.has(s.accountId));
      const c = buildCurves(allT, allC, allS, balance, equity, user.timezone, "", "");
      drawdownPct = c.points.length ? c.points[c.points.length - 1].drawdown_pct : 0.0;
      maxDrawdownPct = c.maxDdPct;
      if (full) {
        const from30 = shiftDateStr(todayStr, -29);
        const last30 = allT.filter((t) => inRange(localDateStr(t.closeTime!, user.timezone), from30, todayStr));
        const days = buildBuckets(last30, [], user.timezone, "daily");
        const winners = days.filter((d) => d.net > 0).map((d) => d.net);
        const totalPos = winners.reduce((s, w) => s + w, 0);
        consistency = {
          trading_days: days.length,
          winning_days: winners.length,
          green_day_rate: days.length ? Math.round((winners.length / days.length) * 1000) / 10 : null,
          best_day_share: winners.length && totalPos > 0 ? Math.round((Math.max(...winners) / totalPos) * 1000) / 10 : null,
        };
      }
    }

    return {
      realized_today: nets.reduce((s, n) => s + n, 0),
      floating: floats.reduce((s, n) => s + n, 0),
      trades_opened_today: openedToday,
      balance,
      worst_loss_pct: balance > 0 ? (worstLoss / balance) * 100 : null,
      drawdown_pct: drawdownPct,
      max_drawdown_pct: maxDrawdownPct,
      consistency,
      mixed: currencies.size > 1,
      currency: currencies.size === 1 ? [...currencies][0] : null,
    };
  }

  function raiseAlerts(user: StoredUser): string[] {
    const limits = getRiskLimits(user.id);
    if (Object.values(limits).every((v) => v === null)) return [];
    const hasAcc = [...accountsById.values()].some((a) => a.userId === user.id);
    if (!hasAcc) return [];
    const facts = gatherRiskFacts(user, null, false, limits.max_drawdown_pct !== null);
    const todayStr = localDateStr(new Date().toISOString(), user.timezone);
    const created: string[] = [];
    for (const it of evaluateRisk(limits, facts)) {
      if (it.state !== "breached" && it.state !== "reached") continue;
      const kind = RISK_KIND[it.key];
      const sentToday = notificationsStore.some(
        (n) => n.userId === user.id && n.kind === kind && localDateStr(n.createdAt, user.timezone) === todayStr
      );
      if (sentToday) continue;
      addNotification(user.id, kind, RISK_TITLES[kind], it.message);
      created.push(kind);
    }
    return created;
  }

  function raiseDailyReport(user: StoredUser): boolean {
    const todayStr = localDateStr(new Date().toISOString(), user.timezone);
    const yestStr = shiftDateStr(todayStr, -1);
    const prefix = `Daily report ${yestStr}`;
    if (notificationsStore.some((n) => n.userId === user.id && n.kind === "daily_report" && n.title.startsWith(prefix))) {
      return false;
    }
    const accIds = new Set([...accountsById.values()].filter((a) => a.userId === user.id).map((a) => a.id));
    if (accIds.size === 0) return false;
    const rows = tradesStore.filter(
      (t) => accIds.has(t.accountId) && t.status === "closed" && t.closeTime !== null && localDateStr(t.closeTime, user.timezone) === yestStr
    );
    if (rows.length === 0) return false;
    const m = computeMetrics(rows);
    const sign = m.net_profit >= 0 ? "+" : "";
    addNotification(
      user.id,
      "daily_report",
      `${prefix}: ${sign}${m.net_profit.toFixed(2)}`,
      `${m.trades} trades, ${m.wins} wins, ${m.losses} losses, win rate ${m.win_rate.toFixed(1)}%. Open the Reports page to download it as a PDF.`
    );
    return true;
  }

  app.get("/api/risk/settings", requireAuth, (req: AuthedRequest, res) => {
    res.json(getRiskLimits(req.user!.id));
  });

  app.put("/api/risk/settings", requireAuth, (req: AuthedRequest, res) => {
    const body = req.body ?? {};
    const numField = (k: keyof RiskLimits, max: number): { val: number | null; err?: string } => {
      const raw = body[k];
      if (raw === null || raw === undefined) return { val: null };
      const n = Number(raw);
      if (!Number.isFinite(n) || n <= 0 || n > max) return { val: null, err: `${k} must be between 0 and ${max}` };
      return { val: n };
    };
    const f1 = numField("daily_profit_target", 1e12);
    const f2 = numField("daily_max_loss", 1e12);
    const f3 = numField("max_drawdown_pct", 100);
    const f4 = numField("risk_per_trade_pct", 100);
    const rawTrades = body.max_trades_per_day;
    let f5: number | null = null;
    let err5: string | undefined;
    if (rawTrades !== null && rawTrades !== undefined) {
      const n = Number(rawTrades);
      if (!Number.isInteger(n) || n < 1 || n > 10000) err5 = "max_trades_per_day must be an integer between 1 and 10000";
      else f5 = n;
    }
    const err = f1.err || f2.err || f3.err || f4.err || err5;
    if (err) {
      res.status(422).json({ detail: err });
      return;
    }
    const next: RiskLimits = {
      daily_profit_target: f1.val,
      daily_max_loss: f2.val,
      max_drawdown_pct: f3.val,
      risk_per_trade_pct: f4.val,
      max_trades_per_day: f5,
    };
    riskSettingsByUser.set(req.user!.id, next);
    persistRiskSettings(req.user!.id, next);
    try {
      raiseAlerts(req.user!);
    } catch {
      // non-fatal
    }
    res.json(next);
  });

  app.get("/api/risk/status", requireAuth, (req: AuthedRequest, res) => {
    const user = req.user!;
    const accountId = typeof req.query.account_id === "string" && req.query.account_id ? req.query.account_id : null;
    if (accountId && !getOwnedAccount(user, accountId)) {
      res.status(404).json({ detail: "Account not found" });
      return;
    }
    const limits = getRiskLimits(user.id);
    const facts = gatherRiskFacts(user, accountId, true, true);
    const items = evaluateRisk(limits, facts);
    const loss = items.find((i) => i.key === "daily_max_loss")!;
    res.json({
      alert_only: true,
      settings: limits,
      items,
      alerts: items.filter((i) => i.state === "breached" || i.state === "reached"),
      warnings: items.filter((i) => i.state === "warning"),
      daily_risk_utilization: loss.utilization,
      consistency: facts.consistency,
      today: {
        realized: round2(facts.realized_today),
        floating: round2(facts.floating),
        trades_opened: facts.trades_opened_today,
        balance: round2(facts.balance),
      },
      currency: facts.currency,
      mixed_currencies: facts.mixed,
    });
  });

  // Stage 6: Notifications
  app.get("/api/notifications", requireAuth, (req: AuthedRequest, res) => {
    const user = req.user!;
    const unreadOnly = req.query.unread_only === "true" || req.query.unread_only === "1";
    const kind = typeof req.query.kind === "string" ? req.query.kind.trim() : "";
    const page = Math.max(1, Number(req.query.page ?? 1));
    const pageSize = Math.min(100, Math.max(1, Number(req.query.page_size ?? 20)));

    const mine = notificationsStore.filter((n) => n.userId === user.id);
    const unread = mine.filter((n) => n.readAt === null).length;
    let filtered = mine;
    if (unreadOnly) filtered = filtered.filter((n) => n.readAt === null);
    if (kind) filtered = filtered.filter((n) => n.kind === kind);

    const total = filtered.length;
    const items = filtered.slice((page - 1) * pageSize, page * pageSize).map((n) => ({
      id: n.id,
      kind: n.kind,
      title: n.title,
      body: n.body,
      account_id: n.accountId,
      read_at: n.readAt,
      created_at: n.createdAt,
    }));

    res.json({ items, total, unread, page, page_size: pageSize });
  });

  app.get("/api/notifications/unread-count", requireAuth, (req: AuthedRequest, res) => {
    const count = notificationsStore.filter((n) => n.userId === req.user!.id && n.readAt === null).length;
    res.json({ count });
  });

  app.post("/api/notifications/read-all", requireAuth, (req: AuthedRequest, res) => {
    const now = new Date().toISOString();
    for (const n of notificationsStore) {
      if (n.userId === req.user!.id && n.readAt === null) n.readAt = now;
    }
    markAllNotificationsReadDb(req.user!.id, now);
    res.json({ message: "All notifications marked as read" });
  });

  app.post("/api/notifications/:id/read", requireAuth, (req: AuthedRequest, res) => {
    const n = notificationsStore.find((x) => x.id === String(req.params.id) && x.userId === req.user!.id);
    if (!n) {
      res.status(404).json({ detail: "Notification not found" });
      return;
    }
    if (n.readAt === null) {
      n.readAt = new Date().toISOString();
      markNotificationReadDb(n.id, n.readAt);
    }
    res.json({
      id: n.id,
      kind: n.kind,
      title: n.title,
      body: n.body,
      account_id: n.accountId,
      read_at: n.readAt,
      created_at: n.createdAt,
    });
  });

  app.delete("/api/notifications/:id", requireAuth, (req: AuthedRequest, res) => {
    const id = String(req.params.id);
    const idx = notificationsStore.findIndex((x) => x.id === id && x.userId === req.user!.id);
    if (idx === -1) {
      res.status(404).json({ detail: "Notification not found" });
      return;
    }
    notificationsStore.splice(idx, 1);
    deleteNotificationDb(id);
    res.json({ message: "Notification deleted" });
  });

  // Stage 6: Reports (CSV, Excel, PDF)
  const REPORT_MEDIA: Record<string, string> = {
    csv: "text/csv; charset=utf-8",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    pdf: "application/pdf",
  };

  function stampLocal(iso: string | null, tz: string): string {
    if (!iso) return "";
    const d = new Date(iso);
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).formatToParts(d);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
    return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
  }

  function reportSubtitle(user: StoredUser, from: string, to: string, accountId: string | null, extra = ""): string {
    const accLabel = accountId ? accountsById.get(accountId)?.displayName || "account" : "all accounts";
    const period = `${from || "start"} to ${to || "today"}`;
    return `${user.name} - ${accLabel} - ${period} - times in ${user.timezone}${extra}`;
  }

  function sendReportFile(res: Response, content: Buffer, fmt: string, name: string) {
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader("Content-Type", REPORT_MEDIA[fmt]);
    res.setHeader("Content-Disposition", `attachment; filename="dominic-journal-${name}-${stamp}.${fmt}"`);
    res.setHeader("Cache-Control", "no-store");
    res.send(content);
  }

  app.get("/api/reports/trades", requireAuth, (req: AuthedRequest, res) => {
    const user = req.user!;
    const fmt = typeof req.query.format === "string" ? req.query.format : "";
    if (fmt !== "csv" && fmt !== "xlsx" && fmt !== "pdf") {
      res.status(422).json({ detail: "format must be csv, xlsx, or pdf" });
      return;
    }
    const accountId = typeof req.query.account_id === "string" && req.query.account_id ? req.query.account_id : null;
    if (accountId && !getOwnedAccount(user, accountId)) {
      res.status(404).json({ detail: "Account not found" });
      return;
    }
    const dateFrom = typeof req.query.date_from === "string" ? req.query.date_from : "";
    const dateTo = typeof req.query.date_to === "string" ? req.query.date_to : "";
    if (dateFrom && dateTo && dateFrom > dateTo) {
      res.status(400).json({ detail: "date_from must not be after date_to" });
      return;
    }
    const statusFilter = typeof req.query.status === "string" ? req.query.status : "";
    const symbol = typeof req.query.symbol === "string" ? req.query.symbol.toLowerCase() : "";
    const side = typeof req.query.side === "string" ? req.query.side : "";
    const result = typeof req.query.result === "string" ? req.query.result : "";

    const userAccounts = new Map<string, StoredAccount>();
    for (const acc of accountsById.values()) {
      if (acc.userId === user.id) userAccounts.set(acc.id, acc);
    }
    let filtered = tradesStore.filter((t) => userAccounts.has(t.accountId));
    if (accountId) filtered = filtered.filter((t) => t.accountId === accountId);
    if (statusFilter) filtered = filtered.filter((t) => t.status === statusFilter);
    if (symbol) filtered = filtered.filter((t) => t.symbol.toLowerCase().includes(symbol));
    if (side) filtered = filtered.filter((t) => t.side === side);
    if (result === "win") filtered = filtered.filter((t) => t.netProfit > 0);
    else if (result === "loss") filtered = filtered.filter((t) => t.netProfit < 0);
    else if (result === "breakeven") filtered = filtered.filter((t) => t.netProfit === 0);
    if (dateFrom) filtered = filtered.filter((t) => localDateStr(t.closeTime ?? t.openTime, user.timezone) >= dateFrom);
    if (dateTo) filtered = filtered.filter((t) => localDateStr(t.closeTime ?? t.openTime, user.timezone) <= dateTo);

    filtered.sort((a, b) => (b.closeTime ?? b.openTime).localeCompare(a.closeTime ?? a.openTime) || b.ticket - a.ticket);
    const limit = fmt === "pdf" ? 2000 : 50000;
    const truncated = filtered.length > limit;
    const rows = filtered.slice(0, limit).map((t) => {
      const acc = userAccounts.get(t.accountId)!;
      const brokerName = BROKERS.find((b) => b.id === acc.brokerId)?.name ?? "Other MT5 broker";
      return {
        account_name: acc.displayName,
        broker_name: brokerName,
        ticket: t.ticket,
        symbol: t.symbol,
        side: t.side.slice(0, 1).toUpperCase() + t.side.slice(1),
        volume: t.volume,
        open_price: t.openPrice,
        close_price: t.closePrice,
        sl: t.sl || null,
        tp: t.tp || null,
        open_time: stampLocal(t.openTime, user.timezone),
        close_time: stampLocal(t.closeTime, user.timezone),
        duration: fmtDuration(t.durationSeconds),
        gross_profit: t.grossProfit,
        commission: t.commission,
        swap: t.swap,
        net_profit: t.netProfit,
        magic: t.magic,
        comment: t.comment ?? "",
        status: t.status,
      };
    });

    if (fmt === "csv") {
      sendReportFile(res, tradesCsv(rows), "csv", "trades");
      return;
    }
    if (fmt === "xlsx") {
      const keys = TRADE_COLUMNS.map(([, k]) => k);
      const buf = buildXlsx([
        {
          name: "Trades",
          header: TRADE_COLUMNS.map(([label]) => label),
          rows: rows.map((r) => keys.map((k) => (r as Record<string, unknown>)[k])),
        },
      ]);
      sendReportFile(res, buf, "xlsx", "trades");
      return;
    }
    const pdfRows = rows.map((r) => [
      r.account_name,
      r.ticket,
      r.symbol,
      r.side,
      r.volume,
      r.open_time,
      r.close_time || "open",
      r.open_price,
      r.close_price ?? "",
      r.duration,
      r.net_profit,
    ]);
    const blocks = [
      {
        type: "table" as const,
        header: ["Account", "Ticket", "Symbol", "Type", "Lots", "Opened", "Closed", "Entry", "Exit", "Duration", "Net P/L"],
        rows: pdfRows,
        widths: [88, 52, 50, 32, 34, 90, 90, 56, 56, 52, 58],
      },
      ...(truncated
        ? [{ type: "text" as const, text: "Only the newest 2,000 trades are shown. Use CSV or Excel for the full list." }]
        : []),
    ];
    sendReportFile(
      res,
      buildPdf("Trade history", reportSubtitle(user, dateFrom, dateTo, accountId), blocks, true),
      "pdf",
      "trades"
    );
  });

  app.get("/api/reports/performance", requireAuth, (req: AuthedRequest, res) => {
    const user = req.user!;
    const fmt = typeof req.query.format === "string" ? req.query.format : "";
    if (fmt !== "csv" && fmt !== "xlsx" && fmt !== "pdf") {
      res.status(422).json({ detail: "format must be csv, xlsx, or pdf" });
      return;
    }
    const accountId = typeof req.query.account_id === "string" && req.query.account_id ? req.query.account_id : null;
    if (accountId && !getOwnedAccount(user, accountId)) {
      res.status(404).json({ detail: "Account not found" });
      return;
    }
    const dateFrom = typeof req.query.date_from === "string" ? req.query.date_from : "";
    const dateTo = typeof req.query.date_to === "string" ? req.query.date_to : "";
    if (dateFrom && dateTo && dateFrom > dateTo) {
      res.status(400).json({ detail: "date_from must not be after date_to" });
      return;
    }
    const symbol = typeof req.query.symbol === "string" ? req.query.symbol.trim() : "";
    const data = buildOverviewPayload(user, accountId, symbol, dateFrom, dateTo, "daily");
    const periodHead = ["Period", "Trades", "Wins", "Losses", "Win rate %", "Profit", "Loss", "Net"];
    const periodRows = (list: typeof data.daily) =>
      list.map((b) => [b.key, b.trades, b.wins, b.losses, b.win_rate, b.profit, b.loss, b.net]);

    if (fmt === "csv") {
      sendReportFile(
        res,
        toCsv(["Date", "Trades", "Wins", "Losses", "Win rate %", "Profit", "Loss", "Net P/L"], periodRows(data.daily)),
        "csv",
        "performance"
      );
      return;
    }

    const s = data.summary;
    const fmtDay = (d: { key: string; net: number } | null) =>
      d ? `${d.key} (${d.net >= 0 ? "+" : ""}${d.net.toFixed(2)})` : "-";
    const fmtSym = (x: { symbol: string; net: number } | null) =>
      x ? `${x.symbol} (${x.net >= 0 ? "+" : ""}${x.net.toFixed(2)})` : "-";
    const summaryRows: unknown[][] = [
      ["Trades", s.trades],
      ["Winning trades", s.wins],
      ["Losing trades", s.losses],
      ["Break-even trades", s.breakeven],
      ["Win rate %", s.win_rate],
      ["Total profit", s.total_profit],
      ["Total loss", s.total_loss],
      ["Net profit", s.net_profit],
      ["Commissions", s.commission],
      ["Swaps", s.swap],
      ["Profit factor", s.profit_factor === null ? "-" : s.profit_factor],
      ["Average win", s.avg_win],
      ["Average loss", s.avg_loss],
      ["Best trade", s.best_trade ?? "-"],
      ["Worst trade", s.worst_trade ?? "-"],
      ["Average risk-to-reward", s.avg_rr === null ? "-" : `1 : ${s.avg_rr.toFixed(2)} (${s.rr_basis})`],
      ["Maximum drawdown %", s.max_drawdown_pct ?? "-"],
      ["Trading days", s.trading_days],
      ["Best day", fmtDay(s.best_day)],
      ["Worst day", fmtDay(s.worst_day)],
      ["Most profitable instrument", fmtSym(s.most_profitable)],
      ["Least profitable instrument", fmtSym(s.least_profitable)],
    ];

    if (fmt === "xlsx") {
      const buf = buildXlsx([
        { name: "Summary", header: ["Metric", "Value"], rows: summaryRows },
        { name: "Daily", header: periodHead, rows: periodRows(data.daily) },
        { name: "Weekly", header: periodHead, rows: periodRows(data.weekly) },
        { name: "Monthly", header: periodHead, rows: periodRows(data.monthly) },
        { name: "Yearly", header: periodHead, rows: periodRows(data.yearly) },
        {
          name: "Instruments",
          header: ["Instrument", "Trades", "Net P/L", "Win rate %", "Profit factor"],
          rows: data.by_symbol.map((x) => [x.symbol, x.trades, x.net, x.win_rate, x.profit_factor ?? "-"]),
        },
        {
          name: "Sessions",
          header: ["Session", "UTC hours", "Trades", "Net P/L", "Win rate %"],
          rows: data.by_session.map((x) => [x.session, x.hours_utc, x.trades, x.net, x.win_rate]),
        },
      ]);
      sendReportFile(res, buf, "xlsx", "performance");
      return;
    }

    const blocks = [
      { type: "heading" as const, text: "Summary" },
      { type: "table" as const, header: ["Metric", "Value"], rows: summaryRows as (string | number)[][], widths: [220, 220] },
      ...(data.monthly.length
        ? [
            { type: "heading" as const, text: "By month" },
            { type: "table" as const, header: periodHead, rows: periodRows(data.monthly), widths: [72, 48, 44, 48, 60, 68, 68, 68] },
          ]
        : []),
      { type: "heading" as const, text: "By instrument" },
      {
        type: "table" as const,
        header: ["Instrument", "Trades", "Net P/L", "Win rate %", "Profit factor"],
        rows: data.by_symbol.map((x) => [x.symbol, x.trades, x.net, x.win_rate, x.profit_factor ?? "-"]),
        widths: [110, 60, 80, 80, 80],
      },
      { type: "heading" as const, text: "By trading session (UTC hour of opening)" },
      {
        type: "table" as const,
        header: ["Session", "UTC hours", "Trades", "Net P/L", "Win rate %"],
        rows: data.by_session.map((x) => [x.session, x.hours_utc, x.trades, x.net, x.win_rate]),
        widths: [130, 70, 60, 80, 80],
      },
      ...(data.daily.length
        ? [
            { type: "heading" as const, text: "Daily results" },
            {
              type: "table" as const,
              header: periodHead,
              rows: periodRows(data.daily.slice(-120)),
              widths: [72, 48, 44, 48, 60, 68, 68, 68],
            },
          ]
        : []),
    ];
    const extra = symbol ? ` - ${symbol}` : "";
    sendReportFile(
      res,
      buildPdf("Performance report", reportSubtitle(user, dateFrom, dateTo, accountId, extra), blocks, false),
      "pdf",
      "performance"
    );
  });

  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        allowedHosts: true,
        ws: { server: httpServer },
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  const PORT = Number(process.env.PORT) || 3000;
  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
