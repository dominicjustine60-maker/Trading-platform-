import { Download, Share, Smartphone, X } from "lucide-react";
import { usePWAInstall } from "../lib/usePWAInstall";

interface Props {
  variant?: "compact" | "card";
}

export function PWAInstallButton({ variant = "compact" }: Props) {
  const { canInstall, isInstalled, isIOS, showIOSGuide, setShowIOSGuide, promptInstall } =
    usePWAInstall();

  if (variant === "compact" && !canInstall) {
    return null;
  }

  return (
    <>
      {variant === "compact" ? (
        <button
          type="button"
          onClick={promptInstall}
          className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-accent/40 bg-accent/15 px-3 py-1.5 text-xs font-bold text-white transition-colors hover:bg-accent/25"
        >
          <Download size={14} />
          <span>Install App</span>
        </button>
      ) : (
        <div className="space-y-3">
          {isInstalled ? (
            <div className="flex items-center gap-2.5 rounded-lg border border-profit/30 bg-profit/10 px-3.5 py-2.5 text-sm font-semibold text-profit">
              <Smartphone size={18} />
              <span>Installed on this device (standalone mode)</span>
            </div>
          ) : canInstall ? (
            <button
              type="button"
              onClick={promptInstall}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-bold text-white hover:bg-accent/90"
            >
              <Download size={16} />
              <span>{isIOS ? "How to Install on iPhone / iPad" : "Install Mobile App"}</span>
            </button>
          ) : (
            <p className="text-xs leading-relaxed text-muted">
              Open this page in Chrome on Android (tap <strong className="text-slate-200">Install app</strong> or <strong className="text-slate-200">Add to Home screen</strong>) or Safari on iPhone (tap <strong className="text-slate-200">Share</strong> then <strong className="text-slate-200">Add to Home Screen</strong>).
            </p>
          )}
        </div>
      )}

      {showIOSGuide && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center">
          <div className="w-full max-w-sm rounded-2xl border border-line bg-navy p-5 shadow-2xl">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-bold text-white">
                <Smartphone size={18} className="text-accent" />
                <span>Install DominicFX on iPhone</span>
              </div>
              <button
                type="button"
                aria-label="Close install instructions"
                onClick={() => setShowIOSGuide(false)}
                className="rounded-lg p-1.5 text-muted hover:bg-white/5 hover:text-white"
              >
                <X size={18} />
              </button>
            </div>
            <ol className="space-y-2.5 text-sm text-slate-300">
              <li className="flex items-start gap-2.5">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-accent/20 text-xs font-bold text-accent">1</span>
                <span>Tap the <Share size={14} className="mx-1 inline text-accent" /> <strong className="text-white">Share</strong> button in Safari.</span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-accent/20 text-xs font-bold text-accent">2</span>
                <span>Scroll down and select <strong className="text-white">Add to Home Screen</strong>.</span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-accent/20 text-xs font-bold text-accent">3</span>
                <span>Tap <strong className="text-white">Add</strong> to launch DominicFX full-screen like a native app.</span>
              </li>
            </ol>
            <button
              type="button"
              onClick={() => setShowIOSGuide(false)}
              className="mt-4 w-full rounded-lg bg-accent py-2.5 text-sm font-bold text-white hover:bg-accent/90"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
}
