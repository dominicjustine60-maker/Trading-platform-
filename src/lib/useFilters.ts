import { useEffect, useMemo, useState } from "react";
import { api } from "./api";
import type { Account } from "./mt5";
import { type RangePreset, resolveRange } from "./ranges";
import { useTimezone } from "./tz";

export type FilterState = {
  account: string;
  range: RangePreset;
  from: string;
  to: string;
};

export function useFilters(defaultRange: RangePreset = "30d") {
  const tz = useTimezone();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [account, setAccount] = useState("");
  const [range, setRange] = useState<RangePreset>(defaultRange);
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");

  useEffect(() => {
    api<Account[]>("/accounts").then(setAccounts).catch(() => {});
  }, []);

  const { from, to } = useMemo(
    () => resolveRange(range, customFrom, customTo, tz),
    [range, customFrom, customTo, tz]
  );

  const invalid = Boolean(from && to && from > to);

  const qs = useMemo(() => {
    const p = new URLSearchParams();
    if (account) p.set("account_id", account);
    if (from) p.set("date_from", from);
    if (to) p.set("date_to", to);
    return p.toString();
  }, [account, from, to]);

  return {
    tz,
    accounts,
    s: { account, range, from, to } as FilterState,
    setAccount,
    setRange,
    customFrom,
    setFrom: setCustomFrom,
    customTo,
    setTo: setCustomTo,
    from,
    to,
    invalid,
    qs,
    queryString: qs,
  };
}

export type FiltersHandle = ReturnType<typeof useFilters>;
