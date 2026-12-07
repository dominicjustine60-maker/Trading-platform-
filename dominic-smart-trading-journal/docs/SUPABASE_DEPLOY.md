# Deploying Dominic Smart Trading Journal to Supabase & Mobile (PWA)

## 1. Create the Supabase Tables
1. Open your Supabase project dashboard.
2. Go to **SQL Editor** -> **New query**.
3. Copy the entire contents of `supabase/schema.sql` (from the project root) and click **Run**.
   This creates all 13 tables (`brokers`, `users`, `password_reset_tokens`, `mt5_accounts`, `account_connections`, `trades`, `deals`, `positions`, `daily_stats`, `notifications`, `risk_settings`, `sync_logs`, `account_snapshots`), seeds the 5 supported MT5 brokers, and enables Row Level Security so browser clients cannot query tables directly.

## 2. Configure Server Environment Variables
In your runtime **Secrets / Environment Variables**, set:

- `SUPABASE_URL`: Your Supabase Project URL (`https://<project-ref>.supabase.co`)
- `SUPABASE_SERVICE_ROLE_KEY`: Your Supabase **service_role** key (keep server-side only; never prefix with `VITE_`)
- `JWT_SECRET`: A strong random string (at least 32 characters) so login sessions stay valid across server restarts.

If you are running the standalone FastAPI backend (`dominic-smart-trading-journal/backend`), set `DATABASE_URL` in `backend/.env` using your Supabase **Session Pooler** URI:
```text
DATABASE_URL=postgresql+psycopg://postgres.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres
```
Then run `alembic upgrade head` inside `backend/`.

## 3. Install on Your Phone (PWA)
- **Android (Chrome / Edge / Brave):** Open the app URL in Chrome and tap **Install App** in the menu/Settings, or choose **Add to Home screen**.
- **iPhone / iPad (Safari):** Open the app URL in Safari, tap the **Share** button, then tap **Add to Home Screen**.
