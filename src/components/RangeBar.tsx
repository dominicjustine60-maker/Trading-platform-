import type { ReactNode } from "react";
import { Select } from "./ui";
import { RANGE_OPTIONS, type RangePreset } from "../lib/ranges";
import type { FiltersHandle } from "../lib/useFilters";

const dateInput = "rounded-lg border border-line bg-panel px-2.5 py-2 text-xs text-slate-200";

export default function RangeBar({ f, extra }: { f: FiltersHandle; extra?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      {extra}
      <Select value={f.s.account} onChange={(e) => f.setAccount(e.target.value)} aria-label="Account">
        <option value="">All accounts</option>
        {f.accounts.map((a) => (
          <option key={a.id} value={a.id}>
            {a.display_name}
          </option>
        ))}
      </Select>
      <Select value={f.s.range} onChange={(e) => f.setRange(e.target.value as RangePreset)} aria-label="Date range">
        {RANGE_OPTIONS.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
      {f.s.range === "custom" && (
        <>
          <input
            type="date"
            aria-label="From date"
            className={dateInput}
            value={f.customFrom}
            onChange={(e) => f.setFrom(e.target.value)}
          />
          <input
            type="date"
            aria-label="To date"
            className={dateInput}
            value={f.customTo}
            onChange={(e) => f.setTo(e.target.value)}
          />
        </>
      )}
      {f.invalid && <span className="text-xs text-loss">From date must be on or before To date.</span>}
    </div>
  );
}
