import type { ReactNode, SelectHTMLAttributes } from "react";
import { tone } from "../lib/format";

export const DemoBadge = () => (
  <span className="rounded-md border border-amber-400/40 bg-amber-400/10 px-2 py-0.5 text-xs font-semibold text-amber-300">
    DEMO DATA
  </span>
);

export function PageHeader({ title, subtitle, right }: { title: string; subtitle?: string; right?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight text-white">{title}</h1>
        {subtitle && <p className="mt-1 max-w-xl text-sm text-muted">{subtitle}</p>}
      </div>
      {right && <div className="flex flex-wrap items-center gap-2">{right}</div>}
    </div>
  );
}

export const Card = ({ children, className = "" }: { children: ReactNode; className?: string }) => (
  <section className={`rounded-xl2 border border-line bg-panel p-5 ${className}`}>{children}</section>
);

export function Stat({ label, value, n }: { label: string; value: string; n?: number }) {
  return (
    <Card className="!p-4">
      <p className="text-xs font-medium text-muted">{label}</p>
      <p className={`mt-2 text-xl font-bold ${n === undefined ? "text-white" : tone(n)}`}>{value}</p>
    </Card>
  );
}

export const Select = (p: SelectHTMLAttributes<HTMLSelectElement>) => (
  <select {...p} className="rounded-lg border border-line bg-panel px-3 py-2 text-sm text-slate-200 hover:border-accent/60" />
);
