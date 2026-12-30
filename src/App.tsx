import { useEffect, useState } from "react";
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
        setTimeout(() => setToast(null), 5000);
      },
    }).then((fns) => {
      unlisteners = fns;
    });

    return () => {
      unlisteners.forEach((fn) => fn());
    };
  }, []);

  if (!snapshot) {
    return (
      <div className="min-h-screen bg-[#0D0F12] flex items-center justify-center p-6">
        <div className="w-full max-w-md space-y-3">
          <div className="h-8 w-40 rounded-lg bg-[#14181E] animate-pulse" />
          <div className="h-28 w-full rounded-xl bg-[#14181E] animate-pulse" />
          <div className="h-28 w-full rounded-xl bg-[#14181E] animate-pulse" />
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
    <div className="min-h-screen bg-[#0D0F12] text-[#E6E9EF] flex flex-col">
      {/* Top Bar */}
      <header className="sticky top-0 z-20 border-b border-[#262E3A] bg-[#0D0F12]/95 px-4 py-2.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 rounded-md bg-[#F97316] flex items-center justify-center text-[#0D0F12] font-bold text-xs">
            S
          </div>
          <span className="font-semibold text-sm tracking-tight">SpoolSplit</span>
          {snapshot.pending_sync_count > 0 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-[#F59E0B]/15 border border-[#F59E0B]/40 text-[#FCD34D] tabular-nums">
              <CloudOff className="w-3 h-3" />
              {snapshot.pending_sync_count} in coda
            </span>
          )}
        </div>

        {readyForDashboard && (
          <nav className="inline-flex rounded-lg bg-[#14181E] p-0.5 border border-[#262E3A]">
            <button
              type="button"
              onClick={() => setTab("spools")}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                tab === "spools"
                  ? "bg-[#1B2129] text-[#E6E9EF]"
                  : "text-[#94A3B8] hover:text-[#E6E9EF]"
              }`}
            >
              <Disc className="w-3.5 h-3.5 text-[#F97316]" /> Bobine
            </button>
            <button
              type="button"
              onClick={() => setTab("logs")}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                tab === "logs"
                  ? "bg-[#1B2129] text-[#E6E9EF]"
                  : "text-[#94A3B8] hover:text-[#E6E9EF]"
              }`}
            >
              <History className="w-3.5 h-3.5" /> Log
            </button>
            <button
              type="button"
              onClick={() => setTab("settings")}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                tab === "settings"
                  ? "bg-[#1B2129] text-[#E6E9EF]"
                  : "text-[#94A3B8] hover:text-[#E6E9EF]"
              }`}
            >
              <Settings className="w-3.5 h-3.5" /> Impostazioni
            </button>
          </nav>
        )}
      </header>

      <main className="flex-1 p-4 max-w-2xl w-full mx-auto space-y-3.5">
        {toast && (
          <div className="rounded-lg border border-[#22C55E]/40 bg-[#22C55E]/15 px-3 py-2 text-xs text-[#86EFAC]">
            {toast}
          </div>
        )}

        {readyForDashboard && snapshot.anycubic_token_expired && (
          <div className="rounded-lg border border-[#EF4444]/50 bg-[#EF4444]/15 px-3 py-2 text-xs text-[#FECACA] flex items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" />
              <span>
                Token Anycubic scaduto: basta che uno dei due lo aggiorni nelle Impostazioni.
              </span>
            </span>
            <button
              type="button"
              onClick={() => setTab("settings")}
              className="px-2 py-1 rounded bg-[#EF4444] text-white font-semibold shrink-0 cursor-pointer"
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
              telemetry={snapshot.telemetry}
              activeGcodeMap={snapshot.active_gcode_map}
              assignment={snapshot.print_assignment}
              activeClaim={snapshot.active_print_claim}
              members={snapshot.group_members}
              warnings={snapshot.pre_print_warnings}
              partnerName={partnerName}
              onChangeAssignment={async (a) => setSnapshot(await api.setPrintAssignment(a))}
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
