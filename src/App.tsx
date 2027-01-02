import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CloudOff, Disc, History, Settings } from "lucide-react";
import type { BootstrapSnapshot } from "./types";
import { api, subscribeEvents } from "./lib/tauri";
import { AuthUnlockView } from "./views/AuthUnlockView";
import { DashboardView } from "./views/DashboardView";
import { LogsView } from "./views/LogsView";
import { SettingsView } from "./views/SettingsView";
import { LivePrintBanner } from "./components/LivePrintBanner";

type Tab = "spools" | "logs" | "settings";

export function App() {
  const [snapshot, setSnapshot] = useState<BootstrapSnapshot | null>(null);
  const [tab, setTab] = useState<Tab>("spools");
  const [toast, setToast] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);
  const lastFocusSyncRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    api.getBootstrapState().then(setSnapshot).catch(console.error);

    let unlisteners: Array<() => void> = [];
    subscribeEvents({
      onStateUpdated: (snap) => setSnapshot(snap),
      onTelemetry: (telemetry) =>
        setSnapshot((prev) => (prev ? { ...prev, telemetry } : prev)),
      onPreWarning: (pre_print_warnings) =>
        setSnapshot((prev) => (prev ? { ...prev, pre_print_warnings } : prev)),
      onFinalized: (msg) => {
        setToast(msg);
        api.getBootstrapState().then(setSnapshot).catch(console.error);
        if (toastTimerRef.current !== null) {
          window.clearTimeout(toastTimerRef.current);
        }
        toastTimerRef.current = window.setTimeout(() => {
          setToast(null);
          toastTimerRef.current = null;
        }, 5000);
      },
    }).then((fns) => {
      unlisteners = fns;
    });

    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      unlisteners.forEach((fn) => fn());
    };
  }, []);

  useEffect(() => {
    const handleFocus = () => {
      if (!snapshot?.session_user_id || !snapshot?.active_group || !snapshot?.is_unlocked) {
        return;
      }
      const now = Date.now();
      if (now - lastFocusSyncRef.current < 5000) return;
      lastFocusSyncRef.current = now;
      api.syncNow().then(setSnapshot).catch(() => {});
    };
    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, [snapshot?.session_user_id, snapshot?.active_group?.id, snapshot?.is_unlocked]);

  if (!snapshot) {
    return (
      <div className="min-h-screen bg-[#11100F] flex items-center justify-center p-6">
        <div className="w-full max-w-md space-y-3">
          <div className="h-8 w-40 rounded-lg bg-[#181614] border border-[#2E2A26] animate-pulse" />
          <div className="h-28 w-full rounded-xl bg-[#181614] border border-[#2E2A26] animate-pulse" />
          <div className="h-28 w-full rounded-xl bg-[#181614] border border-[#2E2A26] animate-pulse" />
        </div>
      </div>
    );
  }

  const readyForDashboard = Boolean(
    snapshot.session_user_id && snapshot.active_group && snapshot.is_unlocked,
  );

  const partnerName =
    snapshot.group_members.find((m) => m.user_id !== snapshot.session_user_id)?.display_name ??
    "Amico";

  return (
    <div className="min-h-screen bg-[#11100F] text-[#F3EFEA] flex flex-col">
      {/* Rams Instrument Header */}
      <header className="sticky top-0 z-20 border-b border-[#2E2A26] bg-[#11100F]/95 px-4 py-2.5">
        <div className="max-w-3xl mx-auto flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <svg
              viewBox="0 0 28 28"
              className="w-7 h-7 shrink-0"
              aria-hidden="true"
            >
              <rect
                x="1"
                y="1"
                width="26"
                height="26"
                rx="6"
                fill="#181614"
                stroke="#2E2A26"
                strokeWidth="1.25"
              />
              <path
                d="M 14 21 A 7 7 0 0 1 14 7"
                fill="none"
                stroke="#FF5C1B"
                strokeWidth="2.4"
                strokeLinecap="round"
              />
              <path
                d="M 14 21 A 7 7 0 0 0 14 7"
                fill="none"
                stroke="#5BC0EB"
                strokeWidth="2.4"
                strokeLinecap="round"
              />
              <circle cx="14" cy="14" r="2.2" fill="#F3EFEA" />
            </svg>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-sm tracking-tight text-[#F3EFEA]">
                  SpoolSplit
                </span>
                {snapshot.active_group && (
                  <span className="hidden sm:inline text-xs text-[#A8A095] truncate">
                    · {snapshot.active_group.name}
                  </span>
                )}
              </div>
            </div>
            {snapshot.pending_sync_count > 0 && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-[#E0A44B]/15 border border-[#E0A44B]/40 text-[#E0A44B] font-mono tabular-nums">
                <CloudOff className="w-3 h-3" />
                {snapshot.pending_sync_count}
              </span>
            )}
          </div>

          {readyForDashboard && (
            <nav
              role="tablist"
              aria-label="Navigazione principale"
              className="inline-flex rounded-lg bg-[#0C0B0A] p-0.5 border border-[#2E2A26]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={tab === "spools"}
                onClick={() => setTab("spools")}
                className={`tactile-btn inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                  tab === "spools"
                    ? "bg-[#1E1B18] text-[#F3EFEA] border border-[#433D37]"
                    : "text-[#A8A095] hover:text-[#F3EFEA] border border-transparent"
                }`}
              >
                <Disc className="w-3.5 h-3.5 text-[#FF5C1B]" /> Bobine
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "logs"}
                onClick={() => setTab("logs")}
                className={`tactile-btn inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                  tab === "logs"
                    ? "bg-[#1E1B18] text-[#F3EFEA] border border-[#433D37]"
                    : "text-[#A8A095] hover:text-[#F3EFEA] border border-transparent"
                }`}
              >
                <History className="w-3.5 h-3.5" /> Log
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "settings"}
                onClick={() => setTab("settings")}
                className={`tactile-btn inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                  tab === "settings"
                    ? "bg-[#1E1B18] text-[#F3EFEA] border border-[#433D37]"
                    : "text-[#A8A095] hover:text-[#F3EFEA] border border-transparent"
                }`}
              >
                <Settings className="w-3.5 h-3.5" /> Impostazioni
              </button>
            </nav>
          )}
        </div>
      </header>

      <main className="flex-1 p-4 max-w-3xl w-full mx-auto space-y-3.5">
        {toast && (
          <div
            role="status"
            aria-live="polite"
            className="rounded-xl border border-[#34D399]/45 bg-[#34D399]/10 px-3.5 py-2 text-xs text-[#A7F3D0]"
          >
            {toast}
          </div>
        )}

        {actionErr && (
          <div
            role="alert"
            className="rounded-xl border border-[#F04438]/45 bg-[#F04438]/12 px-3.5 py-2 text-xs text-[#FECACA] flex items-center justify-between gap-2"
          >
            <span>{actionErr}</span>
            <button
              type="button"
              onClick={() => setActionErr(null)}
              className="text-xs underline cursor-pointer shrink-0"
            >
              Chiudi
            </button>
          </div>
        )}

        {readyForDashboard && snapshot.anycubic_token_expired && (
          <div
            role="alert"
            className="rounded-xl border border-[#F04438]/55 bg-[#F04438]/12 px-3.5 py-2.5 text-xs text-[#FECACA] flex items-center justify-between gap-2"
          >
            <span className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[#F04438] shrink-0" />
              <span>
                Token Anycubic scaduto: basta che uno dei due lo aggiorni nelle Impostazioni.
              </span>
            </span>
            <button
              type="button"
              onClick={() => setTab("settings")}
              className="tactile-btn px-2.5 py-1 rounded-lg bg-[#F04438] text-white font-semibold shrink-0 cursor-pointer"
            >
              Aggiorna
            </button>
          </div>
        )}

        {!readyForDashboard ? (
          <AuthUnlockView snapshot={snapshot} onUpdated={setSnapshot} />
        ) : (
          <>
            <LivePrintBanner
              snapshot={snapshot}
              partnerName={partnerName}
              onUpdated={setSnapshot}
              onChangeAssignment={async (a) => {
                setActionErr(null);
                try {
                  setSnapshot(await api.setPrintAssignment(a));
                } catch (err) {
                  setActionErr(`Errore cambio assegnazione: ${String(err)}`);
                }
              }}
            />

            {tab === "spools" && (
              <DashboardView snapshot={snapshot} onUpdated={setSnapshot} />
            )}
            {tab === "logs" && <LogsView snapshot={snapshot} />}
            {tab === "settings" && (
              <SettingsView snapshot={snapshot} onUpdated={setSnapshot} />
            )}
          </>
        )}
      </main>
    </div>
  );
}

export default App;
