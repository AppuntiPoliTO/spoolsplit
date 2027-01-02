import { useEffect, useState, type FormEvent } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Cloud,
  Copy,
  Download,
  Eye,
  EyeOff,
  Lock,
  LogOut,
  MessageSquare,
  Monitor,
  Moon,
  Palette,
  Play,
  RefreshCw,
  ShieldCheck,
  Sun,
  Terminal,
  UserPlus,
  Users,
} from "lucide-react";
import type { AppSettings, BootstrapSnapshot, CloudDiagnosticReport, UpdateInfo } from "../types";
import { api } from "../lib/tauri";
import { formatUserError } from "../lib/errors";
import {
  ACCENT_OPTIONS,
  getSavedAccent,
  getSavedThemeMode,
  saveAndApplyTheme,
  type AccentColor,
  type ThemeMode,
} from "../lib/theme";

interface SettingsViewProps {
  snapshot: BootstrapSnapshot;
  onUpdated: (snap: BootstrapSnapshot) => void;
}

export function SettingsView({ snapshot, onUpdated }: SettingsViewProps) {
  const [form, setForm] = useState<AppSettings>(snapshot.settings);
  const [themeMode, setThemeMode] = useState<ThemeMode>(getSavedThemeMode);
  const [accent, setAccent] = useState<AccentColor>(getSavedAccent);

  const [cloudTokenInput, setCloudTokenInput] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [selectedPrinterId, setSelectedPrinterId] = useState<string>(
    snapshot.selected_printer_id ?? "",
  );
  const [showTokenGuide, setShowTokenGuide] = useState(false);
  const [cloudAction, setCloudAction] = useState<null | "save" | "test" | "refresh" | "cutoff">(null);
  const cloudBusy = cloudAction !== null;
  const [cloudNotice, setCloudNotice] = useState<string | null>(null);
  const [diagReport, setDiagReport] = useState<CloudDiagnosticReport | null>(null);
  const [copiedDump, setCopiedDump] = useState(false);

  const [cutoffDate, setCutoffDate] = useState<string>(() => {
    const ts = snapshot.active_group?.history_since_ts || snapshot.settings.history_since_ts || 1796922045;
    return new Date(ts * 1000).toISOString().slice(0, 10);
  });

  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [copiedHook, setCopiedHook] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [groupBusy, setGroupBusy] = useState(false);
  const [groupNotice, setGroupNotice] = useState<string | null>(null);
  const [showOtherGroupForm, setShowOtherGroupForm] = useState(false);
  const [otherGroupMode, setOtherGroupMode] = useState<"create" | "join">("create");
  const [otherGroupName, setOtherGroupName] = useState("");
  const [otherInviteCode, setOtherInviteCode] = useState("");
  const [otherDisplayName, setOtherDisplayName] = useState("");
  const [otherPassphrase, setOtherPassphrase] = useState("");
  const [otherConfirmPassphrase, setOtherConfirmPassphrase] = useState("");
  const [showOtherPass, setShowOtherPass] = useState(false);
  const [autostartBusy, setAutostartBusy] = useState(false);
  const [hookBusy, setHookBusy] = useState(false);
  const [hookMsg, setHookMsg] = useState<string | null>(null);

  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(snapshot.available_update);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateMsg, setUpdateMsg] = useState<string | null>(null);

  useEffect(() => {
    setForm(snapshot.settings);
  }, [snapshot.settings]);

  useEffect(() => {
    setSelectedPrinterId(snapshot.selected_printer_id ?? "");
  }, [snapshot.selected_printer_id]);

  useEffect(() => {
    setUpdateInfo(snapshot.available_update);
  }, [snapshot.available_update]);

  useEffect(() => {
    const ts = snapshot.active_group?.history_since_ts || snapshot.settings.history_since_ts;
    if (ts > 0) {
      setCutoffDate(new Date(ts * 1000).toISOString().slice(0, 10));
    }
  }, [snapshot.active_group?.history_since_ts, snapshot.settings.history_since_ts]);

  const withTimeout = <T,>(promise: Promise<T>, ms: number, msg: string): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(msg)), ms);
      promise.then(
        (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        },
      );
    });

  const handleThemeChange = (nextMode: ThemeMode, nextAccent: AccentColor) => {
    setThemeMode(nextMode);
    setAccent(nextAccent);
    saveAndApplyTheme(nextMode, nextAccent);
  };

  const handleSaveCloud = async (e: FormEvent) => {
    e.preventDefault();
    setCloudAction("save");
    setCloudNotice(null);
    try {
      const snap = await withTimeout(
        api.saveAnycubicCloudConfig({
          rawToken: cloudTokenInput.trim() ? cloudTokenInput.trim() : null,
          selectedPrinterId: selectedPrinterId || null,
        }),
        20000,
        "Timeout salvataggio token: controlla connessione Internet e riprova.",
      );
      onUpdated(snap);
      setCloudTokenInput("");
      setCloudNotice("Token Anycubic cifrato e sincronizzato con il gruppo.");
    } catch (err) {
      setCloudNotice(formatUserError(err));
    } finally {
      setCloudAction(null);
    }
  };

  const handleTestCloud = async () => {
    setCloudAction("test");
    setCloudNotice(null);
    try {
      if (cloudTokenInput.trim()) {
        const snap = await withTimeout(
          api.saveAnycubicCloudConfig({
            rawToken: cloudTokenInput.trim(),
            selectedPrinterId: selectedPrinterId || null,
          }),
          20000,
          "Timeout salvataggio token prima del test.",
        );
        onUpdated(snap);
        setCloudTokenInput("");
      }
      const report = await withTimeout(
        api.testAnycubicCloudConnection(),
        30000,
        "Timeout connessione Anycubic Cloud (30s).",
      );
      setDiagReport(report);
      setCloudNotice(report.summary);
      if (!selectedPrinterId && report.printers.length > 0) {
        setSelectedPrinterId(report.printers[0].id);
      }
    } catch (err) {
      setCloudNotice(formatUserError(err));
    } finally {
      setCloudAction(null);
    }
  };

  const handleRefreshPrinters = async () => {
    setCloudAction("refresh");
    try {
      const list = await withTimeout(
        api.fetchCloudPrinters(),
        25000,
        "Timeout aggiornamento elenco stampanti.",
      );
      onUpdated({ ...snapshot, cloud_printers: list });
      setCloudNotice(`Trovate ${list.length} stampante/i su Anycubic Cloud.`);
    } catch (err) {
      setCloudNotice(formatUserError(err));
    } finally {
      setCloudAction(null);
    }
  };

  const handleApplyCutoffDate = async () => {
    if (!cutoffDate) return;
    const ts = Math.floor(new Date(`${cutoffDate}T00:00:00Z`).getTime() / 1000);
    if (!Number.isFinite(ts) || ts < 0) return;
    setCloudAction("cutoff");
    setCloudNotice(null);
    try {
      const snap = await api.setGroupHistorySince(ts);
      onUpdated(snap);
      setCloudNotice(`Cutoff storico condiviso aggiornato al ${cutoffDate}.`);
    } catch (err) {
      setCloudNotice(formatUserError(err));
    } finally {
      setCloudAction(null);
    }
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setTestResult(null);
    try {
      const snap = await api.saveSettings(form);
      onUpdated(snap);
      setTestResult("Impostazioni salvate.");
    } catch (err) {
      setTestResult(formatUserError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleOtherGroupSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setGroupBusy(true);
    setGroupNotice(null);
    try {
      if (otherGroupMode === "create" && otherPassphrase !== otherConfirmPassphrase) {
        throw new Error("Le due passphrase non coincidono.");
      }
      const snap =
        otherGroupMode === "create"
          ? await api.createGroup(
              otherGroupName,
              otherDisplayName,
              otherPassphrase,
              form.remember_group_key,
            )
          : await api.joinGroup(
              otherInviteCode,
              otherDisplayName,
              otherPassphrase,
              form.remember_group_key,
            );
      onUpdated(snap);
      setOtherGroupName("");
      setOtherInviteCode("");
      setOtherDisplayName("");
      setOtherPassphrase("");
      setOtherConfirmPassphrase("");
      setShowOtherGroupForm(false);
      setGroupNotice("Gruppo attivato.");
    } catch (err) {
      setGroupNotice(formatUserError(err));
    } finally {
      setGroupBusy(false);
    }
  };

  const handleCheckUpdates = async () => {
    setCheckingUpdate(true);
    setUpdateMsg(null);
    try {
      const info = await api.checkForUpdates();
      setUpdateInfo(info);
      setUpdateMsg(
        info.update_available
          ? `Disponibile la versione v${info.latest_version}.`
          : `Stai già usando l'ultima versione (v${info.current_version}).`,
      );
    } catch (err) {
      setUpdateMsg(formatUserError(err));
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleInstallUpdate = async () => {
    setInstallingUpdate(true);
    setUpdateMsg(null);
    try {
      await api.installAppUpdate();
    } catch (err) {
      setUpdateMsg(formatUserError(err));
      setInstallingUpdate(false);
    }
  };

  const dirtySettings = JSON.stringify(form) !== JSON.stringify(snapshot.settings);

  return (
    <div className="space-y-4 text-xs">
      {/* Aspetto Apple HIG */}
      <section className="rounded-2xl apple-surface p-4 space-y-3.5">
        <h2 className="text-[15px] font-semibold tracking-tight flex items-center gap-2">
          <Palette className="w-4 h-4" style={{ color: "var(--accent)" }} />
          Aspetto e Tema
        </h2>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <span style={{ color: "var(--ink-2)" }}>Modalità tema</span>
          <div className="inline-flex rounded-xl apple-well p-0.5">
            {(
              [
                { id: "system", label: "Sistema", icon: Monitor },
                { id: "light", label: "Chiaro", icon: Sun },
                { id: "dark", label: "Scuro", icon: Moon },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon;
              const active = themeMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleThemeChange(opt.id, accent)}
                  className="tactile-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] font-medium cursor-pointer"
                  style={{
                    backgroundColor: active ? "var(--surface-card)" : "transparent",
                    color: active ? "var(--ink-1)" : "var(--ink-2)",
                    boxShadow: active ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
                  }}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <span style={{ color: "var(--ink-2)" }}>Colore accento</span>
          <div className="flex items-center gap-2">
            {ACCENT_OPTIONS.map((opt) => {
              const selected = accent === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleThemeChange(themeMode, opt.id)}
                  title={opt.label}
                  aria-label={opt.label}
                  className="tactile-btn w-6 h-6 rounded-full cursor-pointer flex items-center justify-center"
                  style={{
                    backgroundColor: opt.darkHex,
                    outline: selected ? "2px solid var(--ink-1)" : "none",
                    outlineOffset: "2px",
                  }}
                >
                  {selected && <Check className="w-3.5 h-3.5 text-white" />}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Gruppo e Account */}
      <section className="rounded-2xl apple-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold tracking-tight flex items-center gap-2">
              <Users className="w-4 h-4" style={{ color: "var(--accent)" }} />
              Gruppo e Account
            </h2>
            {snapshot.session_email && (
              <p className="text-[11px] mt-0.5 truncate" style={{ color: "var(--ink-2)" }}>
                {snapshot.session_email}
              </p>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={groupBusy}
              onClick={async () => {
                setGroupBusy(true);
                setGroupNotice(null);
                try {
                  onUpdated(await api.lockGroup());
                } catch (err) {
                  setGroupNotice(formatUserError(err));
                } finally {
                  setGroupBusy(false);
                }
              }}
              className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl apple-well font-medium cursor-pointer"
            >
              <Lock className="w-3.5 h-3.5" style={{ color: "var(--warn)" }} />
              Blocca chiave
            </button>
            <button
              type="button"
              disabled={groupBusy}
              onClick={async () => {
                setGroupBusy(true);
                setGroupNotice(null);
                try {
                  onUpdated(await api.authSignOut());
                } catch (err) {
                  setGroupNotice(formatUserError(err));
                } finally {
                  setGroupBusy(false);
                }
              }}
              className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl font-medium cursor-pointer"
              style={{ backgroundColor: "var(--danger-soft)", color: "var(--danger)" }}
            >
              <LogOut className="w-3.5 h-3.5" />
              Esci
            </button>
          </div>
        </div>

        {snapshot.active_group && (
          <div className="rounded-xl apple-well p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="text-[11px] block" style={{ color: "var(--ink-2)" }}>
                  Gruppo attivo
                </span>
                <span className="text-sm font-semibold">{snapshot.active_group.name}</span>
              </div>
              <button
                type="button"
                onClick={async () => {
                  if (!snapshot.active_group) return;
                  await navigator.clipboard.writeText(snapshot.active_group.invite_code);
                  setCopiedInvite(true);
                  setTimeout(() => setCopiedInvite(false), 1800);
                }}
                className="tactile-btn inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg apple-surface font-mono text-[11px] cursor-pointer"
              >
                {copiedInvite ? (
                  <Check className="w-3 h-3" style={{ color: "var(--ok)" }} />
                ) : (
                  <Copy className="w-3 h-3" style={{ color: "var(--accent)" }} />
                )}
                {copiedInvite ? "Copiato" : `Invito: ${snapshot.active_group.invite_code}`}
              </button>
            </div>

            {snapshot.groups.length > 1 && (
              <label className="block space-y-1">
                <span className="text-[11px]" style={{ color: "var(--ink-2)" }}>
                  Cambia gruppo attivo
                </span>
                <select
                  value={snapshot.active_group.id}
                  onChange={async (e) => {
                    setGroupBusy(true);
                    setGroupNotice(null);
                    try {
                      onUpdated(await api.switchGroup(e.target.value));
                    } catch (err) {
                      setGroupNotice(formatUserError(err));
                    } finally {
                      setGroupBusy(false);
                    }
                  }}
                  className="w-full rounded-lg apple-surface px-2.5 py-1.5"
                >
                  {snapshot.groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name} ({g.invite_code})
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div className="space-y-1">
              <span className="text-[11px] block" style={{ color: "var(--ink-2)" }}>
                Membri ({snapshot.group_members.length})
              </span>
              <div className="flex flex-wrap gap-1.5">
                {snapshot.group_members.map((m) => (
                  <span
                    key={m.user_id}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full apple-surface text-[11px]"
                  >
                    <span className="font-medium">{m.display_name}</span>
                    <span className="text-[10px] uppercase" style={{ color: "var(--ink-2)" }}>
                      {m.role === "owner" ? "Owner" : "Membro"}
                    </span>
                  </span>
                ))}
              </div>
            </div>
          </div>
        )}

        <div>
          <button
            type="button"
            onClick={() => setShowOtherGroupForm((v) => !v)}
            className="tactile-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl apple-well font-medium cursor-pointer"
          >
            <UserPlus className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
            Crea o Unisciti a un altro gruppo
          </button>

          {showOtherGroupForm && (
            <form onSubmit={handleOtherGroupSubmit} className="mt-2.5 rounded-xl apple-well p-3 space-y-2.5">
              <div className="grid grid-cols-2 rounded-lg apple-surface p-0.5">
                <button
                  type="button"
                  onClick={() => setOtherGroupMode("create")}
                  className="tactile-btn py-1 rounded-md font-medium cursor-pointer"
                  style={{
                    backgroundColor:
                      otherGroupMode === "create" ? "var(--accent)" : "transparent",
                    color: otherGroupMode === "create" ? "var(--accent-fg)" : "var(--ink-2)",
                  }}
                >
                  Crea gruppo
                </button>
                <button
                  type="button"
                  onClick={() => setOtherGroupMode("join")}
                  className="tactile-btn py-1 rounded-md font-medium cursor-pointer"
                  style={{
                    backgroundColor:
                      otherGroupMode === "join" ? "var(--accent)" : "transparent",
                    color: otherGroupMode === "join" ? "var(--accent-fg)" : "var(--ink-2)",
                  }}
                >
                  Unisciti
                </button>
              </div>

              {otherGroupMode === "create" ? (
                <input
                  type="text"
                  required
                  placeholder="Nome nuovo gruppo"
                  value={otherGroupName}
                  onChange={(e) => setOtherGroupName(e.target.value)}
                  className="w-full rounded-lg apple-surface px-2.5 py-1.5"
                />
              ) : (
                <input
                  type="text"
                  required
                  placeholder="Codice invito (es. A1B2C3D4)"
                  value={otherInviteCode}
                  onChange={(e) => setOtherInviteCode(e.target.value.toUpperCase())}
                  className="w-full rounded-lg apple-surface px-2.5 py-1.5 font-mono uppercase"
                />
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  required
                  aria-label="Il tuo nome visibile"
                  placeholder="Tuo nome"
                  value={otherDisplayName}
                  onChange={(e) => setOtherDisplayName(e.target.value)}
                  className="rounded-lg apple-surface px-2.5 py-1.5"
                />
                <div className="flex gap-1.5">
                  <input
                    type={showOtherPass ? "text" : "password"}
                    required
                    minLength={4}
                    aria-label="Passphrase E2E"
                    placeholder="Passphrase E2E"
                    value={otherPassphrase}
                    onChange={(e) => setOtherPassphrase(e.target.value)}
                    className="flex-1 rounded-lg apple-surface px-2.5 py-1.5"
                  />
                  <button
                    type="button"
                    onClick={() => setShowOtherPass((v) => !v)}
                    className="tactile-btn px-2 rounded-lg apple-surface cursor-pointer"
                    aria-label="Mostra o nascondi passphrase"
                  >
                    {showOtherPass ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              {otherGroupMode === "create" && (
                <input
                  type={showOtherPass ? "text" : "password"}
                  required
                  minLength={4}
                  aria-label="Conferma passphrase E2E"
                  placeholder="Conferma passphrase E2E"
                  value={otherConfirmPassphrase}
                  onChange={(e) => setOtherConfirmPassphrase(e.target.value)}
                  className="w-full rounded-lg apple-surface px-2.5 py-1.5"
                />
              )}

              <button
                type="submit"
                disabled={groupBusy}
                className="tactile-btn w-full py-2 rounded-lg font-semibold cursor-pointer disabled:opacity-50"
                style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
              >
                {groupBusy
                  ? "Attendere..."
                  : otherGroupMode === "create"
                    ? "Crea e passa al gruppo"
                    : "Unisciti e sblocca"}
              </button>
            </form>
          )}
        </div>

        {groupNotice && <p className="rounded-xl apple-well p-2.5">{groupNotice}</p>}
      </section>

      {/* Anycubic Cloud & Storico */}
      <form onSubmit={handleSaveCloud} className="rounded-2xl apple-surface p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[15px] font-semibold tracking-tight flex items-center gap-2">
            <Cloud className="w-4 h-4" style={{ color: "var(--accent)" }} />
            Anycubic Cloud e Storico (E2EE)
          </h2>
          {snapshot.anycubic_token_configured && (
            <span
              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium"
              style={{
                backgroundColor: snapshot.anycubic_token_updated_at
                  ? "var(--ok-soft)"
                  : "var(--warn-soft)",
                color: snapshot.anycubic_token_updated_at ? "var(--ok)" : "var(--warn)",
              }}
            >
              <ShieldCheck className="w-3 h-3" />
              {snapshot.anycubic_token_updated_at
                ? "Sincronizzato col gruppo"
                : "Solo locale — salva per condividere"}
            </span>
          )}
        </div>

        <p className="text-[11px]" style={{ color: "var(--ink-2)" }}>
          Basta inserirlo da un solo PC del gruppo: viene cifrato E2EE e condiviso in automatico con l&apos;altro membro.
          {snapshot.anycubic_token_updated_at && (
            <span>
              {" "}
              (Ultimo agg.:{" "}
              {new Date(snapshot.anycubic_token_updated_at).toLocaleString("it-IT")})
            </span>
          )}
        </p>

        <label className="block space-y-1">
          <span style={{ color: "var(--ink-2)" }}>
            XX-Token o mo_access_token{" "}
            {snapshot.anycubic_token_configured ? "(lascia vuoto per mantenere quello salvato)" : ""}
          </span>
          <div className="flex gap-2">
            <input
              type={showToken ? "text" : "password"}
              value={cloudTokenInput}
              onChange={(e) => setCloudTokenInput(e.target.value)}
              placeholder={
                snapshot.anycubic_token_configured
                  ? "•••••••••••••••••••••••• (già salvato nel gruppo)"
                  : "Incolla XX-Token oppure mo_access_token (eyJ...)"
              }
              className="flex-1 rounded-xl apple-well px-3 py-2 font-mono text-[11px]"
            />
            <button
              type="button"
              onClick={() => setShowToken((v) => !v)}
              className="tactile-btn px-2.5 py-2 rounded-xl apple-well cursor-pointer"
              aria-label="Mostra o nascondi token"
            >
              {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            </button>
          </div>
        </label>

        <div className="space-y-1">
          <span style={{ color: "var(--ink-2)" }}>Stampante Kobra 3 associata al gruppo</span>
          <div className="flex gap-2">
            <select
              value={selectedPrinterId}
              onChange={(e) => setSelectedPrinterId(e.target.value)}
              className="flex-1 rounded-xl apple-well px-3 py-2"
            >
              <option value="">Selezione automatica (prima Kobra 3)</option>
              {snapshot.cloud_printers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.model}) {p.online ? "· Online" : "· Offline"}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={cloudBusy}
              onClick={handleRefreshPrinters}
              className="tactile-btn px-3 py-2 rounded-xl apple-well disabled:opacity-50 cursor-pointer"
              title="Aggiorna elenco stampanti"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${cloudAction === "refresh" ? "animate-spin" : ""}`}
              />
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            disabled={cloudBusy}
            className="tactile-btn px-3.5 py-2 rounded-xl font-semibold disabled:opacity-50 cursor-pointer"
            style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
          >
            {cloudAction === "save" ? "Salvataggio..." : "Salva & Sincronizza"}
          </button>
          <button
            type="button"
            disabled={cloudBusy}
            onClick={handleTestCloud}
            className="tactile-btn px-3.5 py-2 rounded-xl apple-well font-medium disabled:opacity-50 cursor-pointer"
          >
            {cloudAction === "test" ? "Test in corso..." : "Test Connessione"}
          </button>
        </div>

        {/* Cutoff storico Cloud condiviso */}
        <div className="pt-2 border-t flex flex-wrap items-end justify-between gap-2" style={{ borderColor: "var(--hairline)" }}>
          <label className="space-y-1">
            <span className="block" style={{ color: "var(--ink-2)" }}>
              Importa storico Cloud a partire dal
            </span>
            <input
              type="date"
              value={cutoffDate}
              onChange={(e) => setCutoffDate(e.target.value)}
              className="rounded-xl apple-well px-3 py-1.5 font-mono text-xs"
            />
          </label>
          <button
            type="button"
            disabled={cloudBusy}
            onClick={handleApplyCutoffDate}
            className="tactile-btn px-3 py-1.5 rounded-xl apple-well font-medium disabled:opacity-50 cursor-pointer"
          >
            {cloudAction === "cutoff" ? "Applicazione..." : "Applica data al gruppo"}
          </button>
        </div>

        {!snapshot.telemetry.is_mock && snapshot.telemetry.last_error && (
          <p
            className="rounded-xl p-2.5 text-[11px]"
            style={{ backgroundColor: "var(--warn-soft)", color: "var(--warn)" }}
          >
            Ultimo controllo Cloud: {snapshot.telemetry.last_error}
          </p>
        )}

        {cloudNotice && <p className="rounded-xl apple-well p-2.5">{cloudNotice}</p>}

        {/* Token Guide */}
        <div className="rounded-xl apple-well">
          <button
            type="button"
            onClick={() => setShowTokenGuide((v) => !v)}
            className="w-full px-3 py-2 flex items-center justify-between text-left font-medium cursor-pointer"
          >
            <span>Come prendere il token in 20 secondi</span>
            {showTokenGuide ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
          {showTokenGuide && (
            <ol
              className="px-3 pb-3 space-y-1.5 text-[11px] list-decimal list-inside border-t pt-2"
              style={{ color: "var(--ink-2)", borderColor: "var(--hairline)" }}
            >
              <li>
                Apri <code>https://cloud-universe.anycubic.com/file</code> ed effettua il login.
              </li>
              <li>Premi F12 e apri la scheda Console.</li>
              <li>
                Esegui <code>window.localStorage[&quot;XX-Token&quot;]</code> (o{" "}
                <code>mo_access_token</code>) e incolla qui sopra.
              </li>
              <li>Il tuo amico lo riceverà già cifrato appena sblocca il gruppo.</li>
            </ol>
          )}
        </div>

        {diagReport && (
          <div className="space-y-1.5 pt-1">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium" style={{ color: "var(--ink-2)" }}>
                Diagnostica JSON Cloud (token ed email redatti)
              </span>
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(diagReport.redacted_dump_json);
                  setCopiedDump(true);
                  setTimeout(() => setCopiedDump(false), 1800);
                }}
                className="inline-flex items-center gap-1 text-[11px] cursor-pointer"
                style={{ color: "var(--accent)" }}
              >
                {copiedDump ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                {copiedDump ? "Copiato" : "Copia dump"}
              </button>
            </div>
            <pre
              className="max-h-40 overflow-auto rounded-xl apple-well p-2.5 text-[11px] font-mono"
              style={{ color: "var(--ink-2)" }}
            >
              {diagReport.redacted_dump_json}
            </pre>
          </div>
        )}
      </form>

      {/* Post-processing Hook */}
      <section className="rounded-2xl apple-surface p-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-[15px] tracking-tight flex items-center gap-2">
            <Terminal className="w-4 h-4" style={{ color: "var(--accent)" }} />
            Post-processing script Anycubic Slicer Next
          </span>
          {(() => {
            const st = snapshot.slicer_hook_status;
            const allDone =
              st.total_user_profiles > 0 && st.configured_profiles === st.total_user_profiles;
            return (
              <span
                className="px-2.5 py-0.5 rounded-full text-[11px] font-medium tabular-nums"
                style={{
                  backgroundColor: allDone ? "var(--ok-soft)" : "var(--warn-soft)",
                  color: allDone ? "var(--ok)" : "var(--warn)",
                }}
              >
                {st.total_user_profiles === 0
                  ? "Nessun profilo utente trovato"
                  : allDone
                    ? `Attivo su ${st.configured_profiles}/${st.total_user_profiles} profili`
                    : `${st.configured_profiles}/${st.total_user_profiles} profili configurati`}
              </span>
            );
          })()}
        </div>

        <p className="text-xs" style={{ color: "var(--ink-2)" }}>
          SpoolSplit inserisce automaticamente lo script nei tuoi profili personalizzati di{" "}
          <em>Anycubic Slicer Next</em> (salvati in AppData) così ogni stampa viene rilevata senza fare nulla a mano.
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={hookBusy}
            onClick={async () => {
              setHookBusy(true);
              setHookMsg(null);
              try {
                const updated = await api.installSlicerHook();
                onUpdated(updated);
                const st = updated.slicer_hook_status;
                setHookMsg(
                  st.total_user_profiles === 0
                    ? "Nessun profilo custom in AnycubicSlicerNext: salva almeno un profilo di processo nello slicer e riprova."
                    : `Script configurato su ${st.configured_profiles}/${st.total_user_profiles} profili (${st.profile_names.join(", ")}).`,
                );
              } catch (err) {
                setHookMsg(formatUserError(err));
              } finally {
                setHookBusy(false);
              }
            }}
            className="tactile-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-50"
            style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
          >
            <Check className="w-3.5 h-3.5" />
            {hookBusy ? "Configurazione..." : "Configura in automatico"}
          </button>

          {snapshot.slicer_hook_status.configured_profiles > 0 && (
            <button
              type="button"
              disabled={hookBusy}
              onClick={async () => {
                setHookBusy(true);
                setHookMsg(null);
                try {
                  const updated = await api.removeSlicerHook();
                  onUpdated(updated);
                  setHookMsg("Script post-processing rimosso dai profili slicer.");
                } catch (err) {
                  setHookMsg(formatUserError(err));
                } finally {
                  setHookBusy(false);
                }
              }}
              className="tactile-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl apple-well text-xs font-medium cursor-pointer disabled:opacity-50"
            >
              Rimuovi dai profili
            </button>
          )}

          <button
            type="button"
            onClick={async () => {
              await navigator.clipboard.writeText(snapshot.hook_command);
              setCopiedHook(true);
              setTimeout(() => setCopiedHook(false), 1800);
            }}
            className="tactile-btn ml-auto inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl apple-well text-xs font-medium cursor-pointer"
          >
            {copiedHook ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedHook ? "Copiato" : "Copia comando"}
          </button>
        </div>

        {hookMsg && (
          <p
            className="rounded-xl px-3 py-2 text-[11px]"
            style={{ backgroundColor: "var(--surface-well)", color: "var(--ink-1)" }}
          >
            {hookMsg}
          </p>
        )}

        <code className="block w-full rounded-xl apple-well px-3 py-2 font-mono text-[11px] break-all">
          {snapshot.hook_command}
        </code>
      </section>

      {/* Autostart */}
      <section className="rounded-2xl apple-surface p-4 space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="text-[15px] font-semibold tracking-tight">Sistema</h2>
          <span className="text-[11px] font-medium" style={{ color: "var(--ok)" }}>
            Salvataggio immediato
          </span>
        </div>
        <label className="flex items-center justify-between gap-2 py-1 cursor-pointer">
          <span>Avvia SpoolSplit in Tray all&apos;accesso di Windows</span>
          <input
            type="checkbox"
            disabled={autostartBusy}
            checked={snapshot.autostart_enabled}
            onChange={async (e) => {
              setAutostartBusy(true);
              setTestResult(null);
              try {
                onUpdated(await api.setAutostartEnabled(e.target.checked));
              } catch (err) {
                setTestResult(formatUserError(err));
              } finally {
                setAutostartBusy(false);
              }
            }}
            style={{ accentColor: "var(--accent)" }}
          />
        </label>
      </section>

      {/* Buffered Settings: Slicer, Telegram, Updates, Thresholds */}
      <form onSubmit={handleSave} className="rounded-2xl apple-surface p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[15px] font-semibold tracking-tight">
            Slicer, Telegram & Preferenze
          </h2>
          {dirtySettings && (
            <span
              className="px-2 py-0.5 rounded-full text-[11px] font-medium"
              style={{ backgroundColor: "var(--warn-soft)", color: "var(--warn)" }}
            >
              Modifiche non salvate
            </span>
          )}
        </div>

        <label className="flex items-center justify-between gap-2 py-1 cursor-pointer">
          <span>Modalità Demo / Simulatore Kobra 3 (Mock)</span>
          <input
            type="checkbox"
            checked={form.use_mock_printer}
            onChange={(e) => setForm({ ...form, use_mock_printer: e.target.checked })}
            style={{ accentColor: "var(--accent)" }}
          />
        </label>

        <div className="space-y-1">
          <span style={{ color: "var(--ink-2)" }}>Percorso AnycubicSlicerNext.exe</span>
          <div className="flex gap-2">
            <input
              type="text"
              value={form.slicer_path}
              onChange={(e) => setForm({ ...form, slicer_path: e.target.value })}
              className="flex-1 rounded-xl apple-well px-3 py-2 font-mono text-[11px]"
            />
            <button
              type="button"
              onClick={async () => {
                try {
                  const found = await api.detectSlicerPath();
                  if (found) setForm({ ...form, slicer_path: found });
                  else setTestResult("AnycubicSlicerNext.exe non trovato nei percorsi standard.");
                } catch (err) {
                  setTestResult(formatUserError(err));
                }
              }}
              className="tactile-btn px-3 py-2 rounded-xl apple-well cursor-pointer"
            >
              Rileva
            </button>
          </div>
        </div>

        <label className="flex items-center justify-between gap-2 py-1 cursor-pointer">
          <span>Configura automaticamente lo script post-processing di Anycubic Slicer all&apos;avvio</span>
          <input
            type="checkbox"
            checked={form.auto_configure_slicer_hook}
            onChange={(e) => setForm({ ...form, auto_configure_slicer_hook: e.target.checked })}
            style={{ accentColor: "var(--accent)" }}
          />
        </label>

        <label className="flex items-center justify-between gap-2 py-1 cursor-pointer">
          <span>Chiudi automaticamente con Anycubic Slicer (Tray se stampa attiva)</span>
          <input
            type="checkbox"
            checked={form.sync_lifecycle_with_slicer}
            onChange={(e) => setForm({ ...form, sync_lifecycle_with_slicer: e.target.checked })}
            style={{ accentColor: "var(--accent)" }}
          />
        </label>

        <label className="flex items-center justify-between gap-2 py-1 cursor-pointer">
          <span>Ricorda chiave E2EE su questo PC (sblocco automatico al riavvio)</span>
          <input
            type="checkbox"
            checked={form.remember_group_key}
            onChange={(e) => setForm({ ...form, remember_group_key: e.target.checked })}
            style={{ accentColor: "var(--accent)" }}
          />
        </label>

        <label className="flex items-center justify-between gap-2 py-1 cursor-pointer">
          <span>Controlla automaticamente nuovi aggiornamenti su GitHub</span>
          <input
            type="checkbox"
            checked={form.auto_check_updates}
            onChange={(e) => setForm({ ...form, auto_check_updates: e.target.checked })}
            style={{ accentColor: "var(--accent)" }}
          />
        </label>

        <label className="block space-y-1">
          <span style={{ color: "var(--ink-2)" }}>Soglia avviso bobina quasi finita (grammi)</span>
          <input
            type="number"
            min={0}
            step={5}
            value={form.default_low_threshold_grams}
            onChange={(e) => {
              const parsed = e.target.value === "" ? 0 : Number(e.target.value);
              setForm({
                ...form,
                default_low_threshold_grams: Number.isFinite(parsed) ? Math.max(0, parsed) : 0,
              });
            }}
            className="w-32 rounded-xl apple-well px-3 py-2 font-mono tabular-nums"
          />
        </label>

        <div className="pt-2 border-t space-y-2" style={{ borderColor: "var(--hairline)" }}>
          <div className="flex items-center justify-between">
            <span className="font-medium flex items-center gap-1.5">
              <MessageSquare className="w-3.5 h-3.5" style={{ color: "var(--partner)" }} />
              Bot Telegram (notifiche e assegnazione rapida)
            </span>
            {form.telegram_chat_id && (
              <span className="text-[11px] font-mono" style={{ color: "var(--ok)" }}>
                Chat ID: {form.telegram_chat_id}
              </span>
            )}
          </div>
          <input
            type="password"
            value={form.telegram_bot_token}
            onChange={(e) => setForm({ ...form, telegram_bot_token: e.target.value })}
            placeholder="Bot Token (@BotFather) — poi invia /start al bot"
            className="w-full rounded-xl apple-well px-3 py-2 font-mono text-[11px]"
          />
        </div>

        <div className="flex items-center gap-2 pt-1">
          <button
            type="submit"
            disabled={saving}
            className="tactile-btn px-4 py-2 rounded-xl font-semibold disabled:opacity-50 cursor-pointer"
            style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
          >
            {saving ? "Salvataggio..." : "Salva impostazioni"}
          </button>
          <button
            type="button"
            onClick={async () => {
              try {
                await api.launchSlicerNow();
              } catch (err) {
                setTestResult(formatUserError(err));
              }
            }}
            className="tactile-btn inline-flex items-center gap-1 px-3 py-2 rounded-xl apple-well cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" style={{ color: "var(--ok)" }} /> Avvia Slicer
          </button>
        </div>

        {testResult && (
          <p role="status" aria-live="polite" className="rounded-xl apple-well p-2.5">
            {testResult}
          </p>
        )}
      </form>

      {/* Aggiornamenti GitHub Releases */}
      <section className="rounded-2xl apple-surface p-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[15px] font-semibold tracking-tight">Aggiornamenti</h2>
            <p className="text-[11px]" style={{ color: "var(--ink-2)" }}>
              Versione corrente: v{updateInfo?.current_version ?? "0.1.4"}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={checkingUpdate}
              onClick={handleCheckUpdates}
              className="tactile-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl apple-well font-medium disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdate ? "animate-spin" : ""}`} />
              Controlla aggiornamenti
            </button>
            {updateInfo?.update_available && updateInfo.download_url && (
              <button
                type="button"
                disabled={installingUpdate}
                onClick={handleInstallUpdate}
                className="tactile-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-semibold disabled:opacity-50 cursor-pointer"
                style={{ backgroundColor: "var(--ok)", color: "#FFFFFF" }}
              >
                <Download className="w-3.5 h-3.5" />
                {installingUpdate ? "Download..." : `Installa v${updateInfo.latest_version}`}
              </button>
            )}
          </div>
        </div>
        {updateMsg && <p className="rounded-xl apple-well p-2.5">{updateMsg}</p>}
      </section>

      {/* Mock simulator controls */}
      {snapshot.settings.use_mock_printer && (
        <section className="rounded-2xl apple-surface p-4 space-y-2.5">
          <h3 className="text-[15px] font-semibold tracking-tight">
            Simulatore Kobra 3 (Demo & Test End-to-End)
          </h3>
          <p style={{ color: "var(--ink-2)" }}>
            Avvia una stampa bicolore simulata su ACE #1/#2, avanza i layer e prova l&apos;annullamento a metà stampa.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={async () => {
                try {
                  onUpdated(await api.mockStartSamplePrint(false));
                } catch (err) {
                  setTestResult(formatUserError(err));
                }
              }}
              className="tactile-btn px-3 py-1.5 rounded-xl font-semibold cursor-pointer"
              style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
            >
              Avvia stampa Demo (30g + 10g)
            </button>
            <button
              type="button"
              onClick={async () => {
                try {
                  onUpdated(await api.mockStartSamplePrint(true));
                } catch (err) {
                  setTestResult(formatUserError(err));
                }
              }}
              className="tactile-btn px-3 py-1.5 rounded-xl font-medium cursor-pointer"
              style={{ backgroundColor: "var(--danger-soft)", color: "var(--danger)" }}
            >
              Avvia stampa XL (65g + 15g)
            </button>
            <button
              type="button"
              onClick={async () => {
                try {
                  await api.mockResetIdle();
                } catch (err) {
                  setTestResult(formatUserError(err));
                }
              }}
              className="tactile-btn px-3 py-1.5 rounded-xl apple-well cursor-pointer"
            >
              Reset Idle
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
