import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export interface StoredUser {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  role: string;
  timezone: string;
  isActive: boolean;
  tokenVersion: number;
}

export interface ResetRecord {
  id?: string;
  userId: string;
  expiresAt: number;
  used: boolean;
}

export interface StoredAccount {
  id: string;
  userId: string;
  brokerId: number;
  displayName: string;
  login: number;
  server: string;
  currency: string | null;
  leverage: number | null;
  apiKeyHash: string;
  apiKeyPrefix: string;
  isEnabled: boolean;
  status: "connected" | "stale" | "disconnected";
  terminalId: string | null;
  lastHeartbeatAt: string | null;
  balance: number;
  equity: number;
  createdAt: string;
}

export interface ConnectionEvent {
  id?: string;
  accountId: string;
  state: "connected" | "disconnected";
  reason: string | null;
  terminalId: string | null;
  occurredAt: string;
}

export interface StoredDeal {
  accountId: string;
  ticket: number;
  order: number | null;
  positionId: number | null;
  kind: string;
  entry: string | null;
  symbol: string | null;
  volume: number;
  price: number;
  profit: number;
  commission: number;
  swap: number;
  sl: number;
  tp: number;
  magic: number;
  comment: string | null;
  timeSec: number;
  timeIso: string;
}

export interface StoredTrade {
  id: string;
  accountId: string;
  ticket: number;
  symbol: string;
  side: "buy" | "sell";
  volume: number;
  openPrice: number;
  closePrice: number | null;
  sl: number | null;
  tp: number | null;
  openTime: string;
  closeTime: string | null;
  durationSeconds: number | null;
  grossProfit: number;
  commission: number;
  swap: number;
  netProfit: number;
  magic: number;
  comment: string | null;
  status: "open" | "closed";
}

export interface StoredPosition {
  id: string;
  accountId: string;
  ticket: number;
  kind: "position" | "pending";
  orderType: string | null;
  symbol: string;
  side: "buy" | "sell";
  volume: number;
  openPrice: number;
  currentPrice: number | null;
  sl: number | null;
  tp: number | null;
  profit: number;
  swap: number;
  magic: number;
  comment: string | null;
  openTime: string;
}

export interface StoredSyncLog {
  id?: string;
  accountId: string;
  startedAt: string;
  finishedAt: string | null;
  status: "running" | "ok" | "error";
  dealsReceived: number;
  dealsInserted: number;
  error: string | null;
}

export interface StoredSnapshot {
  id?: string;
  accountId: string;
  takenAtIso: string;
  balance: number;
  equity: number;
}

export interface StoredNotification {
  id: string;
  userId: string;
  accountId: string | null;
  kind: string;
  title: string;
  body: string;
  readAt: string | null;
  createdAt: string;
}

export interface RiskLimits {
  daily_profit_target: number | null;
  daily_max_loss: number | null;
  max_drawdown_pct: number | null;
  risk_per_trade_pct: number | null;
  max_trades_per_day: number | null;
}

export interface DailyStatRow {
  accountId: string;
  statDate: string;
  grossProfit: number;
  grossLoss: number;
  netProfit: number;
  commission: number;
  swap: number;
  trades: number;
  wins: number;
  losses: number;
  deposits: number;
  withdrawals: number;
}

export interface RuntimeStores {
  usersByEmail: Map<string, StoredUser>;
  usersById: Map<string, StoredUser>;
  resetTokens: Map<string, ResetRecord>;
  accountsById: Map<string, StoredAccount>;
  connectionEvents: ConnectionEvent[];
  dealsStore: StoredDeal[];
  tradesStore: StoredTrade[];
  positionsStore: StoredPosition[];
  syncLogsStore: StoredSyncLog[];
  snapshotsStore: StoredSnapshot[];
  notificationsStore: StoredNotification[];
  riskSettingsByUser: Map<string, RiskLimits>;
}

let cachedClient: SupabaseClient | null = null;
let hydrated = false;
let hydrating: Promise<void> | null = null;
let lastSyncedAt = 0;
const REFRESH_TTL_MS = 3000;
const pendingWrites = new Set<Promise<void>>();
let lastSupabaseErrorCode: "invalid_url" | "auth_error" | "schema_missing" | "network_error" | null = null;
let lastSupabaseErrorDetail: string | null = null;

function cleanEnv(raw: string | undefined, varName?: string): string {
  let val = (raw || "").trim();
  if (varName && val.startsWith(`${varName}=`)) {
    val = val.slice(varName.length + 1).trim();
  }
  return val.replace(/^["']|["']$/g, "").trim();
}

function getUrl(): string {
  let val = cleanEnv(process.env.SUPABASE_URL, "SUPABASE_URL");
  if (!val) return "";
  if (/^[a-z0-9-]+\.supabase\.co(\/.*)?$/i.test(val)) {
    val = `https://${val}`;
  }
  if (/^https?:\/\/.+/i.test(val)) {
    try {
      const u = new URL(val);
      if (u.pathname.startsWith("/rest")) {
        return u.origin;
      }
      return val.replace(/\/+$/, "");
    } catch {
      return val;
    }
  }
  return val;
}

function getServiceKey(): string {
  return cleanEnv(process.env.SUPABASE_SERVICE_ROLE_KEY, "SUPABASE_SERVICE_ROLE_KEY");
}

function detectKeyRole(key: string): "anon" | "service_role" | "unknown" {
  if (!key) return "unknown";
  if (key.startsWith("sb_publishable_")) return "anon";
  if (key.startsWith("sb_secret_")) return "service_role";
  const parts = key.split(".");
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
      if (payload?.role === "anon") return "anon";
      if (payload?.role === "service_role") return "service_role";
    } catch {
      // ignore decode error
    }
  }
  return "unknown";
}

export function isSupabaseEnabled(): boolean {
  return Boolean(getUrl() && getServiceKey());
}

export function getSupabaseStatus(): {
  enabled: boolean;
  hydrated: boolean;
  keyRole: "anon" | "service_role" | "unknown";
  errorCode: string | null;
  errorDetail: string | null;
} {
  return {
    enabled: isSupabaseEnabled(),
    hydrated,
    keyRole: detectKeyRole(getServiceKey()),
    errorCode: lastSupabaseErrorCode,
    errorDetail: lastSupabaseErrorDetail,
  };
}

function classifySupabaseError(message: string): {
  code: "invalid_url" | "auth_error" | "schema_missing" | "network_error";
  detail: string;
} {
  const m = message.toLowerCase();
  const url = getUrl();
  const keyRole = detectKeyRole(getServiceKey());
  if (m.includes("invalid supabaseurl") || m.includes("valid http or https url")) {
    if (/^postgres(ql)?:\/\//i.test(url)) {
      return {
        code: "invalid_url",
        detail:
          "Umeweka link ya postgresql:// kwenye SUPABASE_URL. Badilisha iwe Project URL ya https://<project-ref>.supabase.co.",
      };
    }
    if (url.startsWith("eyJ") || url.startsWith("sb_")) {
      return {
        code: "invalid_url",
        detail:
          "Umeweka API key kwenye SUPABASE_URL badala ya Project URL (https://<project-ref>.supabase.co).",
      };
    }
    return {
      code: "invalid_url",
      detail:
        "SUPABASE_URL si sahihi (lazima ianze na https://...supabase.co). Kagua Secrets zako kisha u-refresh.",
    };
  }
  if (keyRole === "anon" || m.includes("anon_key_used")) {
    return {
      code: "auth_error",
      detail:
        "Umeweka anon / publishable key kwenye SUPABASE_SERVICE_ROLE_KEY. Badilisha uweke service_role (au sb_secret_...) key kutoka Supabase -> Project Settings -> API.",
    };
  }
  if (m.includes("permission denied")) {
    return {
      code: "auth_error",
      detail:
        "Supabase imekataa ruhusa ya kusoma majedwali (permission denied). Run upya faili la supabase/schema.sql (au amri ya GRANT kwa service_role) kwenye Supabase SQL Editor.",
    };
  }
  if (m.includes("invalid api key") || m.includes("jwt") || m.includes("unauthorized")) {
    return {
      code: "auth_error",
      detail:
        "Supabase imekataa key. Hakikisha umeweka service_role (au sb_secret_...) key sahihi kwenye SUPABASE_SERVICE_ROLE_KEY.",
    };
  }
  if (
    m.includes("schema cache") ||
    m.includes("does not exist") ||
    m.includes("could not find the table") ||
    m.includes("pgrst205")
  ) {
    return {
      code: "schema_missing",
      detail:
        "Majedwali ya Supabase bado hayajatengenezwa. Fungua Supabase SQL Editor na u-run faili la supabase/schema.sql kwanza.",
    };
  }
  return {
    code: "network_error",
    detail: "Imeshindwa kuwasiliana na Supabase. Kagua SUPABASE_URL na hali ya project yako ya Supabase.",
  };
}

function client(): SupabaseClient | null {
  if (!isSupabaseEnabled()) return null;
  if (!cachedClient) {
    const url = getUrl();
    if (!/^https?:\/\/.+/i.test(url)) {
      throw new Error("Invalid supabaseUrl: Must be a valid HTTP or HTTPS URL.");
    }
    const key = getServiceKey();
    if (detectKeyRole(key) === "anon") {
      throw new Error("anon_key_used: SUPABASE_SERVICE_ROLE_KEY cannot use the public anon key.");
    }
    cachedClient = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return cachedClient;
}

async function selectAll<T>(
  sb: SupabaseClient,
  table: string,
  orderCol?: string,
  ascending = true
): Promise<T[]> {
  const pageSize = 1000;
  const out: T[] = [];
  let offset = 0;
  while (true) {
    let q = sb.from(table).select("*").range(offset, offset + pageSize - 1);
    if (orderCol) q = q.order(orderCol, { ascending });
    const { data, error } = await q;
    if (error) {
      throw new Error(`Supabase read failed (${table}): ${error.message}`);
    }
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < pageSize) break;
    offset += pageSize;
  }
  return out;
}

function trackWrite<T>(p: Promise<T>): Promise<T> {
  const tracked = p.then(
    () => undefined,
    () => undefined
  );
  pendingWrites.add(tracked);
  tracked.finally(() => {
    pendingWrites.delete(tracked);
  });
  return p;
}

export async function flushPendingWrites(): Promise<void> {
  while (pendingWrites.size > 0) {
    await Promise.allSettled([...pendingWrites]);
  }
}

function runWrite(label: string, op: PromiseLike<{ error: { message: string } | null }>): void {
  const p = Promise.resolve(op)
    .then(({ error }) => {
      if (error) console.error(`[supabase] ${label}:`, error.message);
    })
    .catch((err) => {
      console.error(`[supabase] ${label}:`, err instanceof Error ? err.message : String(err));
    });
  trackWrite(p);
}

async function loadFromSupabaseIntoStores(sb: SupabaseClient, stores: RuntimeStores): Promise<void> {
  lastSupabaseErrorCode = null;
  lastSupabaseErrorDetail = null;
      const [
        users,
        resets,
        accounts,
        connections,
        deals,
        trades,
        positions,
        syncLogs,
        snapshots,
        notifications,
        riskSettings,
      ] = await Promise.all([
        selectAll<Record<string, unknown>>(sb, "users"),
        selectAll<Record<string, unknown>>(sb, "password_reset_tokens"),
        selectAll<Record<string, unknown>>(sb, "mt5_accounts", "created_at", true),
        selectAll<Record<string, unknown>>(sb, "account_connections", "occurred_at", false),
        selectAll<Record<string, unknown>>(sb, "deals", "time", true),
        selectAll<Record<string, unknown>>(sb, "trades", "open_time", true),
        selectAll<Record<string, unknown>>(sb, "positions", "open_time", true),
        selectAll<Record<string, unknown>>(sb, "sync_logs", "started_at", false),
        selectAll<Record<string, unknown>>(sb, "account_snapshots", "taken_at", true),
        selectAll<Record<string, unknown>>(sb, "notifications", "created_at", false),
        selectAll<Record<string, unknown>>(sb, "risk_settings"),
      ]);

      stores.usersByEmail.clear();
      stores.usersById.clear();
      for (const r of users) {
        const u: StoredUser = {
          id: String(r.id),
          email: String(r.email).toLowerCase(),
          name: String(r.name),
          passwordHash: String(r.password_hash),
          role: String(r.role || "user"),
          timezone: String(r.timezone || "Africa/Dar_es_Salaam"),
          isActive: Boolean(r.is_active ?? true),
          tokenVersion: Number(r.token_version ?? 0),
        };
        stores.usersByEmail.set(u.email, u);
        stores.usersById.set(u.id, u);
      }

      stores.resetTokens.clear();
      for (const r of resets) {
        stores.resetTokens.set(String(r.token_hash), {
          id: String(r.id),
          userId: String(r.user_id),
          expiresAt: new Date(String(r.expires_at)).getTime(),
          used: Boolean(r.used_at),
        });
      }

      stores.accountsById.clear();
      for (const r of accounts) {
        const acc: StoredAccount = {
          id: String(r.id),
          userId: String(r.user_id),
          brokerId: Number(r.broker_id),
          displayName: String(r.display_name),
          login: Number(r.login),
          server: String(r.server),
          currency: r.currency ? String(r.currency) : null,
          leverage: r.leverage !== null && r.leverage !== undefined ? Number(r.leverage) : null,
          apiKeyHash: String(r.api_key_hash),
          apiKeyPrefix: String(r.api_key_prefix),
          isEnabled: Boolean(r.is_enabled ?? true),
          status:
            r.status === "connected" || r.status === "stale" ? r.status : "disconnected",
          terminalId: r.terminal_id ? String(r.terminal_id) : null,
          lastHeartbeatAt: r.last_heartbeat_at ? new Date(String(r.last_heartbeat_at)).toISOString() : null,
          balance: Number(r.balance ?? 0),
          equity: Number(r.equity ?? 0),
          createdAt: new Date(String(r.created_at)).toISOString(),
        };
        stores.accountsById.set(acc.id, acc);
      }

      stores.connectionEvents.length = 0;
      for (const r of connections) {
        stores.connectionEvents.push({
          id: String(r.id),
          accountId: String(r.account_id),
          state: r.state === "connected" ? "connected" : "disconnected",
          reason: r.reason ? String(r.reason) : null,
          terminalId: r.terminal_id ? String(r.terminal_id) : null,
          occurredAt: new Date(String(r.occurred_at)).toISOString(),
        });
      }

      stores.dealsStore.length = 0;
      for (const r of deals) {
        const timeIso = new Date(String(r.time)).toISOString();
        stores.dealsStore.push({
          accountId: String(r.account_id),
          ticket: Number(r.deal_ticket),
          order: r.order_ticket !== null && r.order_ticket !== undefined ? Number(r.order_ticket) : null,
          positionId: r.position_id !== null && r.position_id !== undefined ? Number(r.position_id) : null,
          kind: String(r.kind),
          entry: r.entry ? String(r.entry) : null,
          symbol: r.symbol ? String(r.symbol) : null,
          volume: Number(r.volume ?? 0),
          price: Number(r.price ?? 0),
          profit: Number(r.profit ?? 0),
          commission: Number(r.commission ?? 0),
          swap: Number(r.swap ?? 0),
          sl: Number(r.sl ?? 0),
          tp: Number(r.tp ?? 0),
          magic: Number(r.magic ?? 0),
          comment: r.comment ? String(r.comment) : null,
          timeSec: Math.floor(new Date(timeIso).getTime() / 1000),
          timeIso,
        });
      }

      stores.tradesStore.length = 0;
      for (const r of trades) {
        stores.tradesStore.push({
          id: String(r.id),
          accountId: String(r.account_id),
          ticket: Number(r.ticket),
          symbol: String(r.symbol),
          side: r.side === "sell" ? "sell" : "buy",
          volume: Number(r.volume ?? 0),
          openPrice: Number(r.open_price ?? 0),
          closePrice: r.close_price !== null && r.close_price !== undefined ? Number(r.close_price) : null,
          sl: r.sl !== null && r.sl !== undefined ? Number(r.sl) : null,
          tp: r.tp !== null && r.tp !== undefined ? Number(r.tp) : null,
          openTime: new Date(String(r.open_time)).toISOString(),
          closeTime: r.close_time ? new Date(String(r.close_time)).toISOString() : null,
          durationSeconds:
            r.duration_seconds !== null && r.duration_seconds !== undefined
              ? Number(r.duration_seconds)
              : null,
          grossProfit: Number(r.gross_profit ?? 0),
          commission: Number(r.commission ?? 0),
          swap: Number(r.swap ?? 0),
          netProfit: Number(r.net_profit ?? 0),
          magic: Number(r.magic ?? 0),
          comment: r.comment ? String(r.comment) : null,
          status: r.status === "closed" ? "closed" : "open",
        });
      }

      stores.positionsStore.length = 0;
      for (const r of positions) {
        stores.positionsStore.push({
          id: String(r.id),
          accountId: String(r.account_id),
          ticket: Number(r.ticket),
          kind: r.kind === "pending" ? "pending" : "position",
          orderType: r.order_type ? String(r.order_type) : null,
          symbol: String(r.symbol),
          side: r.side === "sell" ? "sell" : "buy",
          volume: Number(r.volume ?? 0),
          openPrice: Number(r.open_price ?? 0),
          currentPrice:
            r.current_price !== null && r.current_price !== undefined ? Number(r.current_price) : null,
          sl: r.sl !== null && r.sl !== undefined ? Number(r.sl) : null,
          tp: r.tp !== null && r.tp !== undefined ? Number(r.tp) : null,
          profit: Number(r.profit ?? 0),
          swap: Number(r.swap ?? 0),
          magic: Number(r.magic ?? 0),
          comment: r.comment ? String(r.comment) : null,
          openTime: new Date(String(r.open_time)).toISOString(),
        });
      }

      stores.syncLogsStore.length = 0;
      for (const r of syncLogs) {
        stores.syncLogsStore.push({
          id: String(r.id),
          accountId: String(r.account_id),
          startedAt: new Date(String(r.started_at)).toISOString(),
          finishedAt: r.finished_at ? new Date(String(r.finished_at)).toISOString() : null,
          status: r.status === "ok" || r.status === "error" ? r.status : "running",
          dealsReceived: Number(r.deals_received ?? 0),
          dealsInserted: Number(r.deals_inserted ?? 0),
          error: r.error ? String(r.error) : null,
        });
      }

      stores.snapshotsStore.length = 0;
      for (const r of snapshots) {
        stores.snapshotsStore.push({
          id: String(r.id),
          accountId: String(r.account_id),
          takenAtIso: new Date(String(r.taken_at)).toISOString(),
          balance: Number(r.balance ?? 0),
          equity: Number(r.equity ?? 0),
        });
      }

      stores.notificationsStore.length = 0;
      for (const r of notifications) {
        stores.notificationsStore.push({
          id: String(r.id),
          userId: String(r.user_id),
          accountId: r.account_id ? String(r.account_id) : null,
          kind: String(r.kind),
          title: String(r.title),
          body: String(r.body ?? ""),
          readAt: r.read_at ? new Date(String(r.read_at)).toISOString() : null,
          createdAt: new Date(String(r.created_at)).toISOString(),
        });
      }

      stores.riskSettingsByUser.clear();
      for (const r of riskSettings) {
        stores.riskSettingsByUser.set(String(r.user_id), {
          daily_profit_target:
            r.daily_profit_target !== null && r.daily_profit_target !== undefined
              ? Number(r.daily_profit_target)
              : null,
          daily_max_loss:
            r.daily_max_loss !== null && r.daily_max_loss !== undefined
              ? Number(r.daily_max_loss)
              : null,
          max_drawdown_pct:
            r.max_drawdown_pct !== null && r.max_drawdown_pct !== undefined
              ? Number(r.max_drawdown_pct)
              : null,
          risk_per_trade_pct:
            r.risk_per_trade_pct !== null && r.risk_per_trade_pct !== undefined
              ? Number(r.risk_per_trade_pct)
              : null,
          max_trades_per_day:
            r.max_trades_per_day !== null && r.max_trades_per_day !== undefined
              ? Number(r.max_trades_per_day)
              : null,
        });
      }
}

export async function ensureSupabaseHydrated(stores: RuntimeStores): Promise<void> {
  if (hydrated) return;
  if (!isSupabaseEnabled()) {
    hydrated = true;
    lastSupabaseErrorCode = null;
    lastSupabaseErrorDetail = null;
    return;
  }
  if (hydrating) return hydrating;

  hydrating = (async () => {
    try {
      const sb = client();
      if (!sb) {
        hydrated = true;
        return;
      }
      await loadFromSupabaseIntoStores(sb, stores);
      hydrated = true;
      lastSyncedAt = Date.now();
      console.log(
        `[supabase] Hydrated ${stores.usersById.size} users, ${stores.accountsById.size} accounts, ${stores.tradesStore.length} trades.`
      );
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const classified = classifySupabaseError(rawMsg);
      lastSupabaseErrorCode = classified.code;
      lastSupabaseErrorDetail = classified.detail;
      console.error("[supabase] Hydration error:", rawMsg);
      throw err;
    } finally {
      hydrating = null;
    }
  })();

  return hydrating;
}

export async function refreshSupabaseState(stores: RuntimeStores, force = false): Promise<void> {
  if (!isSupabaseEnabled()) return;
  if (!hydrated) {
    await ensureSupabaseHydrated(stores);
    return;
  }
  if (!force && Date.now() - lastSyncedAt < REFRESH_TTL_MS) return;
  if (hydrating) return hydrating;

  hydrating = (async () => {
    try {
      await flushPendingWrites();
      const sb = client();
      if (!sb) return;
      await loadFromSupabaseIntoStores(sb, stores);
      lastSyncedAt = Date.now();
    } catch (err) {
      lastSyncedAt = Date.now();
      const rawMsg = err instanceof Error ? err.message : String(err);
      console.warn("[supabase] Refresh warning:", rawMsg);
    } finally {
      hydrating = null;
    }
  })();

  return hydrating;
}

export function persistUser(user: StoredUser): void {
  const sb = client();
  if (!sb) return;
  runWrite(
    "upsert user",
    sb.from("users").upsert(
      {
        id: user.id,
        email: user.email,
        name: user.name,
        password_hash: user.passwordHash,
        role: user.role,
        timezone: user.timezone,
        is_active: user.isActive,
        token_version: user.tokenVersion,
      },
      { onConflict: "id" }
    )
  );
}

export function persistResetToken(tokenHash: string, rec: ResetRecord): void {
  const sb = client();
  if (!sb) return;
  runWrite(
    "insert password_reset_tokens",
    sb.from("password_reset_tokens").upsert(
      {
        user_id: rec.userId,
        token_hash: tokenHash,
        expires_at: new Date(rec.expiresAt).toISOString(),
        used_at: rec.used ? new Date().toISOString() : null,
      },
      { onConflict: "token_hash" }
    )
  );
}

export function markResetTokenUsed(tokenHash: string): void {
  const sb = client();
  if (!sb) return;
  runWrite(
    "mark password_reset_tokens used",
    sb
      .from("password_reset_tokens")
      .update({ used_at: new Date().toISOString() })
      .eq("token_hash", tokenHash)
  );
}

export function persistAccount(acc: StoredAccount): void {
  const sb = client();
  if (!sb) return;
  runWrite(
    "upsert mt5_accounts",
    sb.from("mt5_accounts").upsert(
      {
        id: acc.id,
        user_id: acc.userId,
        broker_id: acc.brokerId,
        display_name: acc.displayName,
        login: acc.login,
        server: acc.server,
        currency: acc.currency,
        leverage: acc.leverage,
        api_key_hash: acc.apiKeyHash,
        api_key_prefix: acc.apiKeyPrefix,
        is_enabled: acc.isEnabled,
        status: acc.status,
        terminal_id: acc.terminalId,
        last_heartbeat_at: acc.lastHeartbeatAt,
        balance: acc.balance,
        equity: acc.equity,
        created_at: acc.createdAt,
      },
      { onConflict: "id" }
    )
  );
}

export function persistAccountPatch(accountId: string, fields: Record<string, unknown>): void {
  const sb = client();
  if (!sb) return;
  runWrite("patch mt5_accounts", sb.from("mt5_accounts").update(fields).eq("id", accountId));
}

export async function markAccountStatusIfStale(
  accountId: string,
  nextStatus: "stale" | "disconnected",
  allowedCurrent: ("connected" | "stale")[],
  cutoffIso: string
): Promise<boolean> {
  const sb = client();
  if (!sb) return true;
  const { data, error } = await sb
    .from("mt5_accounts")
    .update({ status: nextStatus })
    .eq("id", accountId)
    .eq("is_enabled", true)
    .in("status", allowedCurrent)
    .or(`last_heartbeat_at.is.null,last_heartbeat_at.lt.${cutoffIso}`)
    .select("id");
  if (error) {
    console.error(`[supabase] conditional status ${nextStatus}:`, error.message);
    return false;
  }
  return Array.isArray(data) && data.length > 0;
}

export function deleteAccountDb(accountId: string): void {
  const sb = client();
  if (!sb) return;
  runWrite("delete mt5_accounts", sb.from("mt5_accounts").delete().eq("id", accountId));
}

export function persistConnectionEvent(ev: ConnectionEvent): void {
  const sb = client();
  if (!sb) return;
  runWrite(
    "insert account_connections",
    sb.from("account_connections").insert({
      account_id: ev.accountId,
      state: ev.state,
      reason: ev.reason,
      terminal_id: ev.terminalId,
      occurred_at: ev.occurredAt,
    })
  );
}

export async function persistDealsBatchNow(deals: StoredDeal[]): Promise<string | null> {
  const sb = client();
  if (!sb || deals.length === 0) return null;
  const chunkSize = 500;
  for (let i = 0; i < deals.length; i += chunkSize) {
    const chunk = deals.slice(i, i + chunkSize).map((d) => ({
      account_id: d.accountId,
      deal_ticket: d.ticket,
      order_ticket: d.order,
      position_id: d.positionId,
      kind: d.kind,
      entry: d.entry,
      symbol: d.symbol,
      volume: d.volume,
      price: d.price,
      profit: d.profit,
      commission: d.commission,
      swap: d.swap,
      sl: d.sl,
      tp: d.tp,
      magic: d.magic,
      comment: d.comment,
      time: d.timeIso,
    }));
    const { error } = await sb
      .from("deals")
      .upsert(chunk, { onConflict: "account_id,deal_ticket", ignoreDuplicates: true });
    if (error) {
      console.error("[supabase] upsert deals:", error.message);
      return `deals save failed: ${error.message}`;
    }
  }
  return null;
}

export function persistDealsBatch(deals: StoredDeal[]): void {
  if (deals.length === 0) return;
  trackWrite(persistDealsBatchNow(deals));
}

export async function persistTradesBatchNow(trades: StoredTrade[]): Promise<string | null> {
  const sb = client();
  if (!sb || trades.length === 0) return null;
  const nowIso = new Date().toISOString();
  const chunkSize = 500;
  for (let i = 0; i < trades.length; i += chunkSize) {
    const chunk = trades.slice(i, i + chunkSize).map((trade) => ({
      id: trade.id,
      account_id: trade.accountId,
      ticket: trade.ticket,
      symbol: trade.symbol,
      side: trade.side,
      volume: trade.volume,
      open_price: trade.openPrice,
      close_price: trade.closePrice,
      sl: trade.sl,
      tp: trade.tp,
      open_time: trade.openTime,
      close_time: trade.closeTime,
      duration_seconds: trade.durationSeconds,
      gross_profit: trade.grossProfit,
      commission: trade.commission,
      swap: trade.swap,
      net_profit: trade.netProfit,
      magic: trade.magic,
      comment: trade.comment,
      status: trade.status,
      updated_at: nowIso,
    }));
    const { error } = await sb.from("trades").upsert(chunk, { onConflict: "account_id,ticket" });
    if (error) {
      console.error("[supabase] upsert trades:", error.message);
      return `trades save failed: ${error.message}`;
    }
  }
  return null;
}

export function persistTrade(trade: StoredTrade): void {
  trackWrite(persistTradesBatchNow([trade]));
}

const positionSyncQueues = new Map<string, Promise<string | null>>();

export function syncPositionsNow(accountId: string, positions: StoredPosition[]): Promise<string | null> {
  const sb = client();
  if (!sb) return Promise.resolve(null);

  const run = async (): Promise<string | null> => {
    const { error: delErr } = await sb.from("positions").delete().eq("account_id", accountId);
    if (delErr) {
      console.error("[supabase] clear positions:", delErr.message);
      return `positions clear failed: ${delErr.message}`;
    }
    if (positions.length === 0) return null;
    const seen = new Set<string>();
    const nowIso = new Date().toISOString();
    const rows = [];
    for (const pos of positions) {
      const dedupKey = `${pos.ticket}:${pos.kind}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      rows.push({
        id: pos.id,
        account_id: pos.accountId,
        ticket: pos.ticket,
        kind: pos.kind,
        order_type: pos.orderType,
        symbol: pos.symbol,
        side: pos.side,
        volume: pos.volume,
        open_price: pos.openPrice,
        current_price: pos.currentPrice,
        sl: pos.sl,
        tp: pos.tp,
        profit: pos.profit,
        swap: pos.swap,
        magic: pos.magic,
        comment: pos.comment,
        open_time: pos.openTime,
        updated_at: nowIso,
      });
    }
    const { error: insertErr } = await sb
      .from("positions")
      .upsert(rows, { onConflict: "account_id,ticket,kind" });
    if (insertErr) {
      console.error("[supabase] upsert positions:", insertErr.message);
      return `positions save failed: ${insertErr.message}`;
    }
    return null;
  };

  const prev = positionSyncQueues.get(accountId) ?? Promise.resolve(null);
  const next = prev.then(run, run);
  const tracked = trackWrite(next);
  positionSyncQueues.set(accountId, tracked);
  tracked.finally(() => {
    if (positionSyncQueues.get(accountId) === tracked) {
      positionSyncQueues.delete(accountId);
    }
  });
  return tracked;
}

export function syncPositionsDb(accountId: string, positions: StoredPosition[]): void {
  syncPositionsNow(accountId, positions);
}

export function persistDailyStats(rows: DailyStatRow[]): void {
  const sb = client();
  if (!sb || rows.length === 0) return;
  const payload = rows.map((r) => ({
    account_id: r.accountId,
    stat_date: r.statDate,
    gross_profit: r.grossProfit,
    gross_loss: r.grossLoss,
    net_profit: r.netProfit,
    commission: r.commission,
    swap: r.swap,
    trades: r.trades,
    wins: r.wins,
    losses: r.losses,
    deposits: r.deposits,
    withdrawals: r.withdrawals,
    updated_at: new Date().toISOString(),
  }));
  runWrite(
    "upsert daily_stats",
    sb.from("daily_stats").upsert(payload, { onConflict: "account_id,stat_date" })
  );
}

export function persistSyncLog(log: StoredSyncLog): void {
  const sb = client();
  if (!sb) return;
  runWrite(
    "insert sync_logs",
    sb.from("sync_logs").insert({
      account_id: log.accountId,
      started_at: log.startedAt,
      finished_at: log.finishedAt,
      status: log.status,
      deals_received: log.dealsReceived,
      deals_inserted: log.dealsInserted,
      error: log.error,
    })
  );
}

export function persistSnapshot(snap: StoredSnapshot): void {
  const sb = client();
  if (!sb) return;
  runWrite(
    "insert account_snapshots",
    sb.from("account_snapshots").insert({
      account_id: snap.accountId,
      taken_at: snap.takenAtIso,
      balance: snap.balance,
      equity: snap.equity,
    })
  );
}

export function persistNotification(n: StoredNotification): void {
  const sb = client();
  if (!sb) return;
  runWrite(
    "insert notifications",
    sb.from("notifications").upsert(
      {
        id: n.id,
        user_id: n.userId,
        account_id: n.accountId,
        kind: n.kind,
        title: n.title,
        body: n.body,
        read_at: n.readAt,
        created_at: n.createdAt,
      },
      { onConflict: "id" }
    )
  );
}

export function markNotificationReadDb(notificationId: string, readAt: string): void {
  const sb = client();
  if (!sb) return;
  runWrite(
    "mark notification read",
    sb.from("notifications").update({ read_at: readAt }).eq("id", notificationId)
  );
}

export function markAllNotificationsReadDb(userId: string, readAt: string): void {
  const sb = client();
  if (!sb) return;
  runWrite(
    "mark all notifications read",
    sb.from("notifications").update({ read_at: readAt }).eq("user_id", userId).is("read_at", null)
  );
}

export function deleteNotificationDb(notificationId: string): void {
  const sb = client();
  if (!sb) return;
  runWrite("delete notification", sb.from("notifications").delete().eq("id", notificationId));
}

export function persistRiskSettings(userId: string, limits: RiskLimits): void {
  const sb = client();
  if (!sb) return;
  runWrite(
    "upsert risk_settings",
    sb.from("risk_settings").upsert(
      {
        user_id: userId,
        daily_profit_target: limits.daily_profit_target,
        daily_max_loss: limits.daily_max_loss,
        max_drawdown_pct: limits.max_drawdown_pct,
        risk_per_trade_pct: limits.risk_per_trade_pct,
        max_trades_per_day: limits.max_trades_per_day,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id" }
    )
  );
}
