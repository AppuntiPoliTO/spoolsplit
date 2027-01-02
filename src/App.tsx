import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CloudOff,
  History,
  Layers,
  Monitor,
  Moon,
  PackageOpen,
  RefreshCw,
  Settings,
  Sun,
} from "lucide-react";
import type { BootstrapSnapshot } from "./types";
import { api, subscribeEvents } from "./lib/tauri";
import { formatUserError } from "./lib/errors";
import {
  getSavedAccent,
  getSavedThemeMode,
  saveAndApplyTheme,
  type ThemeMode,
} from "./lib/theme";
import { AuthUnlockView } from "./views/AuthUnlockView";
import { DashboardView } from "./views/DashboardView";
import { LogsView } from "./views/LogsView";
import { SettingsView } from "./views/SettingsView";
import { LivePrintBanner } from "./components/LivePrintBanner";

type NavSection = "overview" | "shelf" | "logs" | "settings";

export function App() {
  const [snapshot, setSnapshot] = useState<BootstrapSnapshot | null>(null);
  const [section, setSection] = useState<NavSection>("overview");
  const [toast, setToast] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [themeMode, setThemeMode] = useState<ThemeMode>(getSavedThemeMode);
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

  const cycleTheme = () => {
    const order: ThemeMode[] = ["system", "light", "dark"];
    const next = order[(order.indexOf(themeMode) + 1) % order.length];
    setThemeMode(next);
    saveAndApplyTheme(next, getSavedAccent());
  };

  const handleManualSync = async () => {
    setSyncing(true);
    setActionErr(null);
    try {
      setSnapshot(await api.syncNow());
    } catch (err) {
      setActionErr(formatUserError(err));
    } finally {
      setSyncing(false);
    }
  };

  if (!snapshot) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="w-full max-w-md space-y-3">
          <div className="h-8 w-40 rounded-xl apple-surface animate-pulse" />
          <div className="h-28 w-full rounded-2xl apple-surface animate-pulse" />
          <div className="h-28 w-full rounded-2xl apple-surface animate-pulse" />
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

  const pendingCloudCount = snapshot.pending_cloud_projects?.length ?? 0;
  const hasUpdate = Boolean(snapshot.available_update?.update_available);
  const printerOnline =
    snapshot.telemetry.printer_online ||
    Boolean(snapshot.active_group?.connected_printer_online);
  const printerName =
    snapshot.active_group?.connected_printer_name ||
    snapshot.telemetry.printer_name ||
    "Kobra 3";

  const navItems: Array<{
    id: NavSection;
    label: string;
    icon: typeof Layers;
    badge?: number;
    dot?: boolean;
  }> = [
    { id: "overview", label: "Panoramica", icon: Layers },
    { id: "shelf", label: "Scaffale", icon: PackageOpen },
    {
      id: "logs",
      label: "Cronologia",
      icon: History,
      badge: pendingCloudCount > 0 ? pendingCloudCount : undefined,
    },
    { id: "settings", label: "Impostazioni", icon: Settings, dot: hasUpdate },
  ];

  const ThemeIcon = themeMode === "light" ? Sun : themeMode === "dark" ? Moon : Monitor;
  const themeLabel =
    themeMode === "light" ? "Chiaro" : themeMode === "dark" ? "Scuro" : "Sistema";

  if (!readyForDashboard) {
    return (
      <div className="min-h-screen flex flex-col">
        <header
          className="px-5 py-3 flex items-center justify-between border-b"
          style={{ borderColor: "var(--hairline)" }}
        >
          <div className="flex items-center gap-2.5">
            <AppLogo />
            <span className="font-semibold text-sm tracking-tight">SpoolSplit</span>
          </div>
          <button
            type="button"
            onClick={cycleTheme}
            className="tactile-btn inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg apple-well text-xs font-medium cursor-pointer"
            style={{ color: "var(--ink-2)" }}
            title="Cambia tema (Sistema / Chiaro / Scuro)"
          >
            <ThemeIcon className="w-3.5 h-3.5" />
            {themeLabel}
          </button>
        </header>
        <main className="flex-1 flex items-center justify-center p-4">
          <AuthUnlockView snapshot={snapshot} onUpdated={setSnapshot} />
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col md:flex-row">
      {/* Desktop macOS Sidebar */}
      <aside
        className="hidden md:flex md:w-58 md:shrink-0 md:flex-col md:sticky md:top-0 md:h-screen border-r backdrop-blur-xl px-3 py-4 justify-between"
        style={{
          backgroundColor: "var(--surface-sidebar)",
          borderColor: "var(--hairline)",
        }}
      >
        <div className="space-y-5">
          {/* App Brand */}
          <div className="flex items-center gap-2.5 px-2">
            <AppLogo />
            <div className="min-w-0">
              <div className="text-[14px] font-semibold tracking-tight leading-tight">
                SpoolSplit
              </div>
              {snapshot.active_group && (
                <div
                  className="text-[11px] truncate leading-tight mt-0.5"
                  style={{ color: "var(--ink-2)" }}
                >
                  {snapshot.active_group.name}
                </div>
              )}
            </div>
          </div>

          {/* Primary Navigation */}
          <nav aria-label="Navigazione principale" className="space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSection(item.id)}
                  className="tactile-btn w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-[13px] font-medium cursor-pointer"
                  style={{
                    backgroundColor: active ? "var(--accent-soft)" : "transparent",
                    color: active ? "var(--accent)" : "var(--ink-1)",
                  }}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.badge !== undefined && (
                    <span
                      className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold tabular-nums"
                      style={{
                        backgroundColor: "var(--accent)",
                        color: "var(--accent-fg)",
                      }}
                    >
                      {item.badge}
                    </span>
                  )}
                  {item.dot && !item.badge && (
                    <span
                      className="w-2 h-2 rounded-full"
                      style={{ backgroundColor: "var(--accent)" }}
                    />
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Live Printer & Sync Dock */}
        <div className="space-y-2.5 pt-3 border-t" style={{ borderColor: "var(--hairline)" }}>
          <div className="rounded-xl apple-well p-2.5 space-y-1.5 text-[11px]">
            <div className="flex items-center justify-between gap-1.5">
              <span className="flex items-center gap-1.5 font-medium truncate">
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{
                    backgroundColor: printerOnline ? "var(--ok)" : "var(--ink-3)",
                  }}
                />
                <span className="truncate">{printerName}</span>
              </span>
              <button
                type="button"
                disabled={syncing}
                onClick={handleManualSync}
                className="tactile-btn p-1 rounded-md cursor-pointer disabled:opacity-50"
                style={{ color: "var(--ink-2)" }}
                title="Sincronizza ora"
                aria-label="Sincronizza ora"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
              </button>
            </div>

            <div className="flex items-center justify-between gap-1" style={{ color: "var(--ink-2)" }}>
              <span>
                {snapshot.last_sync_at
                  ? `Sync ${new Date(snapshot.last_sync_at).toLocaleTimeString("it-IT", {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}`
                  : "In attesa sync"}
              </span>
              {snapshot.pending_sync_count > 0 && (
                <span
                  className="inline-flex items-center gap-1 font-medium tabular-nums"
                  style={{ color: "var(--warn)" }}
                >
                  <CloudOff className="w-3 h-3" />
                  {snapshot.pending_sync_count}
                </span>
              )}
            </div>

            {snapshot.dead_letter_count > 0 && (
              <div className="text-[10px] font-medium" style={{ color: "var(--danger)" }}>
                {snapshot.dead_letter_count} op. non sincronizzabile
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={cycleTheme}
            className="tactile-btn w-full flex items-center justify-between px-2.5 py-1.5 rounded-xl text-xs cursor-pointer"
            style={{ color: "var(--ink-2)" }}
          >
            <span className="flex items-center gap-2">
              <ThemeIcon className="w-3.5 h-3.5" />
              Tema: {themeLabel}
            </span>
          </button>
        </div>
      </aside>

      {/* Compact Top Bar for narrow tray/window sizes (< md) */}
      <header
        className="md:hidden sticky top-0 z-20 backdrop-blur-xl border-b px-3.5 py-2.5 space-y-2"
        style={{
          backgroundColor: "var(--surface-sidebar)",
          borderColor: "var(--hairline)",
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <AppLogo />
            <span className="font-semibold text-sm tracking-tight truncate">SpoolSplit</span>
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: printerOnline ? "var(--ok)" : "var(--ink-3)" }}
              title={printerName}
            />
            {snapshot.pending_sync_count > 0 && (
              <span
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium tabular-nums"
                style={{ backgroundColor: "var(--warn-soft)", color: "var(--warn)" }}
              >
                <CloudOff className="w-3 h-3" />
                {snapshot.pending_sync_count}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={syncing}
              onClick={handleManualSync}
              className="tactile-btn p-1.5 rounded-lg apple-well cursor-pointer"
              aria-label="Sincronizza ora"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={cycleTheme}
              className="tactile-btn p-1.5 rounded-lg apple-well cursor-pointer"
              aria-label="Cambia tema"
            >
              <ThemeIcon className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <nav
          role="tablist"
          aria-label="Navigazione compatta"
          className="grid grid-cols-4 rounded-xl apple-well p-0.5"
        >
          {navItems.map((item) => {
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSection(item.id)}
                className="tactile-btn py-1.5 px-2 rounded-[10px] text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer truncate"
                style={{
                  backgroundColor: active ? "var(--surface-card)" : "transparent",
                  color: active ? "var(--ink-1)" : "var(--ink-2)",
                  boxShadow: active ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
                }}
              >
                <span className="truncate">{item.label}</span>
                {item.badge !== undefined && (
                  <span
                    className="px-1.5 rounded-full text-[10px] font-semibold"
                    style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 min-w-0 p-4 md:p-6">
        <div className="max-w-4xl mx-auto space-y-4">
          {toast && (
            <div
              role="status"
              aria-live="polite"
              className="rounded-xl px-3.5 py-2.5 text-xs font-medium border"
              style={{
                backgroundColor: "var(--ok-soft)",
                borderColor: "var(--ok)",
                color: "var(--ok)",
              }}
            >
              {toast}
            </div>
          )}

          {actionErr && (
            <div
              role="alert"
              className="rounded-xl px-3.5 py-2.5 text-xs flex items-center justify-between gap-2 border"
              style={{
                backgroundColor: "var(--danger-soft)",
                borderColor: "var(--danger)",
                color: "var(--danger)",
              }}
            >
              <span>{actionErr}</span>
              <button
                type="button"
                onClick={() => setActionErr(null)}
                className="font-medium underline cursor-pointer shrink-0"
              >
                Chiudi
              </button>
            </div>
          )}

          {snapshot.anycubic_token_expired && (
            <div
              role="alert"
              className="rounded-xl px-3.5 py-2.5 text-xs flex items-center justify-between gap-3 border"
              style={{
                backgroundColor: "var(--danger-soft)",
                borderColor: "var(--danger)",
                color: "var(--ink-1)",
              }}
            >
              <span className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" style={{ color: "var(--danger)" }} />
                <span>
                  Token Anycubic Cloud scaduto: basta che uno dei due lo aggiorni nelle Impostazioni.
                </span>
              </span>
              <button
                type="button"
                onClick={() => setSection("settings")}
                className="tactile-btn px-3 py-1 rounded-lg text-xs font-semibold shrink-0 cursor-pointer"
                style={{ backgroundColor: "var(--danger)", color: "#FFFFFF" }}
              >
                Aggiorna
              </button>
            </div>
          )}

          {section !== "settings" && (
            <LivePrintBanner
              snapshot={snapshot}
              partnerName={partnerName}
              onUpdated={setSnapshot}
              onChangeAssignment={async (a) => {
                setActionErr(null);
                try {
                  setSnapshot(await api.setPrintAssignment(a));
                } catch (err) {
                  setActionErr(formatUserError(err));
                }
              }}
            />
          )}

          {(section === "overview" || section === "shelf") && (
            <DashboardView
              snapshot={snapshot}
              viewMode={section}
              onUpdated={setSnapshot}
            />
          )}
          {section === "logs" && (
            <LogsView
              snapshot={snapshot}
              onUpdated={setSnapshot}
              onRequestUnlock={() => api.lockGroup().then(setSnapshot).catch(() => {})}
            />
          )}
          {section === "settings" && (
            <SettingsView snapshot={snapshot} onUpdated={setSnapshot} />
          )}
        </div>
      </main>
    </div>
  );
}

function AppLogo() {
  return (
    <svg viewBox="0 0 28 28" className="w-7 h-7 shrink-0" aria-hidden="true">
      <rect
        x="1"
        y="1"
        width="26"
        height="26"
        rx="7"
        fill="var(--surface-well)"
        stroke="var(--hairline-strong)"
        strokeWidth="1.25"
      />
      <path
        d="M 14 21 A 7 7 0 0 1 14 7"
        fill="none"
        stroke="var(--accent)"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <path
        d="M 14 21 A 7 7 0 0 0 14 7"
        fill="none"
        stroke="var(--partner)"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <circle cx="14" cy="14" r="2.2" fill="var(--ink-1)" />
    </svg>
  );
}

export default App;
