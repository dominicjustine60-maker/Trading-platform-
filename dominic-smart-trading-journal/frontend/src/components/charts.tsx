import type { ReactElement } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Card } from "./ui";
import type { BucketRow, CurvePoint } from "../lib/analytics";

export const GRID = "#1C2842";
export const AXIS = "#8A97B1";
export const BLUE = "#3B82F6";
export const TIP = { background: "#0F172A", border: "1px solid #1C2842", borderRadius: 8, color: "#E2E8F0" };

function EmptyChart({ message = "No data in this date range yet." }: { message?: string }) {
  return <div className="flex h-64 items-center justify-center text-sm text-muted">{message}</div>;
}

export function ChartCard({
  title,
  empty,
  children,
}: {
  title: string;
  empty?: string | false;
  children: ReactElement;
}) {
  return (
    <Card>
      <h2 className="mb-4 text-sm font-semibold text-white">{title}</h2>
      {empty ? (
        <EmptyChart message={empty} />
      ) : (
        <div className="h-64">
          <ResponsiveContainer width="100%" height="100%">
            {children}
          </ResponsiveContainer>
        </div>
      )}
    </Card>
  );
}

export function PLBars({ data }: { data: BucketRow[] }) {
  const formatted = data.map((d) => ({ ...d, short: d.key.length === 10 ? d.key.slice(5) : d.key }));
  return (
    <BarChart data={formatted}>
      <CartesianGrid stroke={GRID} vertical={false} />
      <XAxis dataKey="short" stroke={AXIS} fontSize={11} tickLine={false} minTickGap={20} />
      <YAxis stroke={AXIS} fontSize={11} tickLine={false} width={52} />
      <Tooltip contentStyle={TIP} />
      <Bar dataKey="net" name="Net P/L" radius={[3, 3, 0, 0]}>
        {formatted.map((d, i) => (
          <Cell key={i} fill={d.net >= 0 ? "#22C55E" : "#EF4444"} />
        ))}
      </Bar>
    </BarChart>
  );
}

export function EquityCurveChart({ data }: { data: CurvePoint[] }) {
  if (!data.length) return <EmptyChart />;
  return (
    <div className="h-64">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data}>
          <defs>
            <linearGradient id="eqGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={BLUE} stopOpacity={0.35} />
              <stop offset="100%" stopColor={BLUE} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis dataKey="label" stroke={AXIS} fontSize={11} tickLine={false} minTickGap={24} />
          <YAxis stroke={AXIS} fontSize={11} tickLine={false} width={60} domain={["auto", "auto"]} />
          <Tooltip contentStyle={TIP} />
          <Area type="monotone" dataKey="equity" name="Equity" stroke={BLUE} strokeWidth={2} fill="url(#eqGrad)" />
          <Area type="monotone" dataKey="balance" name="Balance" stroke={AXIS} strokeWidth={1.5} fill="none" strokeDasharray="4 4" />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export function CumulativePnlChart({ data }: { data: CurvePoint[] }) {
  if (!data.length) return <EmptyChart />;
  return (
    <div className="h-64">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data}>
          <defs>
            <linearGradient id="cumGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#22C55E" stopOpacity={0.3} />
              <stop offset="100%" stopColor="#22C55E" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis dataKey="label" stroke={AXIS} fontSize={11} tickLine={false} minTickGap={24} />
          <YAxis stroke={AXIS} fontSize={11} tickLine={false} width={56} domain={["auto", "auto"]} />
          <Tooltip contentStyle={TIP} />
          <Area type="monotone" dataKey="cumulative_pl" name="Cumulative P/L" stroke="#22C55E" strokeWidth={2} fill="url(#cumGrad)" />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export function DrawdownChart({ data }: { data: CurvePoint[] }) {
  if (!data.length) return <EmptyChart />;
  const chartData = data.map((d) => ({ ...d, ddNeg: -d.drawdown_pct }));
  return (
    <div className="h-64">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={chartData}>
          <defs>
            <linearGradient id="ddGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#EF4444" stopOpacity={0.05} />
              <stop offset="100%" stopColor="#EF4444" stopOpacity={0.35} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis dataKey="label" stroke={AXIS} fontSize={11} tickLine={false} minTickGap={24} />
          <YAxis stroke={AXIS} fontSize={11} tickLine={false} width={52} unit="%" />
          <Tooltip contentStyle={TIP} />
          <Area type="monotone" dataKey="ddNeg" name="Drawdown %" stroke="#EF4444" strokeWidth={2} fill="url(#ddGrad)" />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export function DailyPnlBarChart({ data }: { data: BucketRow[] }) {
  if (!data.length) return <EmptyChart />;
  return (
    <div className="h-64">
      <ResponsiveContainer width="100%" height="100%">
        <PLBars data={data} />
      </ResponsiveContainer>
    </div>
  );
}

export function BreakdownBarChart({
  data,
  nameKey = "key",
}: {
  data: { key: string; label?: string; net_profit: number }[];
  nameKey?: "key" | "label";
}) {
  if (!data.length) return <EmptyChart />;
  return (
    <div className="h-64">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data}>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis dataKey={nameKey} stroke={AXIS} fontSize={11} tickLine={false} />
          <YAxis stroke={AXIS} fontSize={11} tickLine={false} width={52} />
          <Tooltip contentStyle={TIP} />
          <Bar dataKey="net_profit" name="Net P/L" radius={[3, 3, 0, 0]}>
            {data.map((d, i) => (
              <Cell key={i} fill={d.net_profit >= 0 ? "#22C55E" : "#EF4444"} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
