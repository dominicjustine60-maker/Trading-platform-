import { WifiOff } from "lucide-react";
import { useOnlineStatus } from "../lib/useOnlineStatus";

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center justify-center gap-2 border-b border-amber-500/30 bg-amber-500/15 px-4 py-2 text-xs font-semibold text-amber-200"
    >
      <WifiOff size={14} className="shrink-0" />
      <span>You are offline. Cached screens remain available; live MT5 sync resumes when online.</span>
    </div>
  );
}
