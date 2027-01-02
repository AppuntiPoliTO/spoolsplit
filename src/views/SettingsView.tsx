import { useEffect, useState, type FormEvent } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Cloud,
  Copy,
  Eye,
  EyeOff,
  Lock,
  LogOut,
  Play,
  RefreshCw,
  ShieldCheck,
  Terminal,
  UserPlus,
  Users,
} from "lucide-react";
import type { AppSettings, BootstrapSnapshot, CloudDiagnosticReport } from "../types";
import { api } from "../lib/tauri";

interface SettingsViewProps {
  snapshot: BootstrapSnapshot;
  onUpdated: (snap: BootstrapSnapshot) => void;
}

export function SettingsView({ snapshot, onUpdated }: SettingsViewProps) {
  const [form, setForm] = useState<AppSettings>(snapshot.settings);
  const [cloudTokenInput, setCloudTokenInput] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [selectedPrinterId, setSelectedPrinterId] = useState<string>(
    snapshot.selected_printer_id ?? "",
  );
  const [showTokenGuide, setShowTokenGuide] = useState(false);
  const [cloudAction, setCloudAction] = useState<null | "save" | "test" | "refresh">(null);
  const cloudBusy = cloudAction !== null;
  const [cloudNotice, setCloudNotice] = useState<string | null>(null);
  const [diagReport, setDiagReport] = useState<CloudDiagnosticReport | null>(null);
  const [copiedDump, setCopiedDump] = useState(false);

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

  useEffect(() => {
    setForm(snapshot.settings);
  }, [snapshot.settings]);

  useEffect(() => {
    setSelectedPrinterId(snapshot.selected_printer_id ?? "");
  }, [snapshot.selected_printer_id]);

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
      setCloudNotice(`Errore: ${err instanceof Error ? err.message : String(err)}`);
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
        20000,
        "Timeout connessione Anycubic Cloud (20s).",
      );
      setDiagReport(report);
      setCloudNotice(report.summary);
      if (!selectedPrinterId && report.printers.length > 0) {
        setSelectedPrinterId(report.printers[0].id);
      }
    } catch (err) {
      setCloudNotice(`Errore test Cloud: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setCloudAction(null);
    }
  };

  const handleRefreshPrinters = async () => {
    setCloudAction("refresh");
    try {
      const list = await withTimeout(
        api.fetchCloudPrinters(),
        20000,
        "Timeout aggiornamento elenco stampanti.",
      );
      onUpdated({ ...snapshot, cloud_printers: list });
      setCloudNotice(`Trovate ${list.length} stampante/i su Anycubic Cloud.`);
    } catch (err) {
      setCloudNotice(`Errore elenco stampanti: ${err instanceof Error ? err.message : String(err)}`);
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
      setTestResult(`Errore: ${String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleCopyHook = async () => {
    await navigator.clipboard.writeText(snapshot.hook_command);
    setCopiedHook(true);
    setTimeout(() => setCopiedHook(false), 1800);
  };

  const handleCopyDump = async () => {
    if (!diagReport) return;
    await navigator.clipboard.writeText(diagReport.redacted_dump_json);
    setCopiedDump(true);
    setTimeout(() => setCopiedDump(false), 1800);
  };

  const handleCopyInvite = async () => {
    if (!snapshot.active_group) return;
    await navigator.clipboard.writeText(snapshot.active_group.invite_code);
    setCopiedInvite(true);
    setTimeout(() => setCopiedInvite(false), 1800);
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
      setGroupNotice(`Errore: ${String(err)}`);
    } finally {
      setGroupBusy(false);
    }
  };

  return (
    <div className="space-y-4 text-xs">
      {/* Group & Account Management */}
      <section className="rounded-2xl border border-[#2E2A26] bg-[#181614] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-[#F3EFEA] flex items-center gap-2">
              <Users className="w-4 h-4 text-[#FF5C1B]" />
              Gruppo e Account
            </h2>
            {snapshot.session_email && (
              <p className="text-[11px] text-[#A8A095] mt-0.5 truncate">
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
                  setGroupNotice(`Errore blocco chiave: ${String(err)}`);
                } finally {
                  setGroupBusy(false);
                }
              }}
              className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#0C0B0A] hover:bg-[#1E1B18] border border-[#2E2A26] text-[#E6DFD6] cursor-pointer"
              title="Blocca la chiave E2EE su questo PC"
            >
              <Lock className="w-3.5 h-3.5 text-[#E0A44B]" />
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
                  setGroupNotice(`Errore disconnessione: ${String(err)}`);
                } finally {
                  setGroupBusy(false);
                }
              }}
              className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#F04438]/12 hover:bg-[#F04438]/22 border border-[#F04438]/40 text-[#FCA5A5] cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Esci
            </button>
          </div>
        </div>

        {snapshot.active_group && (
          <div className="rounded-xl border border-[#2E2A26] bg-[#0C0B0A] p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="text-[11px] text-[#A8A095] block">Gruppo attivo</span>
                <span className="text-sm font-semibold text-[#F3EFEA]">
                  {snapshot.active_group.name}
                </span>
              </div>
              <button
                type="button"
                onClick={handleCopyInvite}
                className="tactile-btn inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#181614] hover:bg-[#1E1B18] border border-[#2E2A26] font-mono text-[11px] text-[#E6DFD6] cursor-pointer"
              >
                {copiedInvite ? (
                  <Check className="w-3 h-3 text-[#34D399]" />
                ) : (
                  <Copy className="w-3 h-3 text-[#5BC0EB]" />
                )}
                {copiedInvite ? "Copiato" : `Invito: ${snapshot.active_group.invite_code}`}
              </button>
            </div>

            {snapshot.groups.length > 1 && (
              <label className="block space-y-1">
                <span className="text-[11px] text-[#A8A095]">Cambia gruppo attivo</span>
                <select
                  value={snapshot.active_group.id}
                  onChange={async (e) => {
                    setGroupBusy(true);
                    setGroupNotice(null);
                    try {
                      onUpdated(await api.switchGroup(e.target.value));
                    } catch (err) {
                      setGroupNotice(`Errore cambio gruppo: ${String(err)}`);
                    } finally {
                      setGroupBusy(false);
                    }
                  }}
                  className="w-full rounded-lg bg-[#181614] border border-[#2E2A26] px-2.5 py-1.5 text-[#F3EFEA]"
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
              <span className="text-[11px] text-[#A8A095] block">
                Membri ({snapshot.group_members.length})
              </span>
              <div className="flex flex-wrap gap-1.5">
                {snapshot.group_members.map((m) => (
                  <span
                    key={m.user_id}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#181614] border border-[#2E2A26] text-[11px] text-[#E6DFD6]"
                  >
                    <span>{m.display_name}</span>
                    <span className="text-[10px] font-mono uppercase text-[#A8A095]">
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
            className="tactile-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#1E1B18] hover:bg-[#26221E] border border-[#2E2A26] text-[#E6DFD6] cursor-pointer"
          >
            <UserPlus className="w-3.5 h-3.5 text-[#FF5C1B]" />
            Crea o Unisciti a un altro gruppo
          </button>

          {showOtherGroupForm && (
            <form
              onSubmit={handleOtherGroupSubmit}
              className="mt-2.5 rounded-xl border border-[#2E2A26] bg-[#0C0B0A] p-3 space-y-2.5"
            >
              <div className="grid grid-cols-2 rounded-lg bg-[#181614] p-0.5 border border-[#2E2A26]">
                <button
                  type="button"
                  onClick={() => setOtherGroupMode("create")}
                  className={`tactile-btn py-1 rounded-md font-medium cursor-pointer ${
                    otherGroupMode === "create"
                      ? "bg-[#FF5C1B] text-[#11100F] font-semibold"
                      : "text-[#A8A095]"
                  }`}
                >
                  Crea gruppo
                </button>
                <button
                  type="button"
                  onClick={() => setOtherGroupMode("join")}
                  className={`tactile-btn py-1 rounded-md font-medium cursor-pointer ${
                    otherGroupMode === "join"
                      ? "bg-[#FF5C1B] text-[#11100F] font-semibold"
                      : "text-[#A8A095]"
                  }`}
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
                  className="w-full rounded-lg bg-[#181614] border border-[#2E2A26] px-2.5 py-1.5 text-[#F3EFEA]"
                />
              ) : (
                <input
                  type="text"
                  required
                  placeholder="Codice invito (es. A1B2C3D4)"
                  value={otherInviteCode}
                  onChange={(e) => setOtherInviteCode(e.target.value.toUpperCase())}
                  className="w-full rounded-lg bg-[#181614] border border-[#2E2A26] px-2.5 py-1.5 font-mono uppercase text-[#F3EFEA]"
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
                  className="rounded-lg bg-[#181614] border border-[#2E2A26] px-2.5 py-1.5 text-[#F3EFEA]"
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
                    className="flex-1 rounded-lg bg-[#181614] border border-[#2E2A26] px-2.5 py-1.5 text-[#F3EFEA]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowOtherPass((v) => !v)}
                    className="tactile-btn px-2 rounded-lg bg-[#181614] border border-[#2E2A26] text-[#E6DFD6] cursor-pointer"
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
                  className="w-full rounded-lg bg-[#181614] border border-[#2E2A26] px-2.5 py-1.5 text-[#F3EFEA]"
                />
              )}

              <button
                type="submit"
                disabled={groupBusy}
                className="tactile-btn w-full py-2 rounded-lg bg-[#FF5C1B] hover:bg-[#E54D10] disabled:opacity-50 text-[#11100F] font-semibold cursor-pointer"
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

        {groupNotice && (
          <p className="text-xs text-[#E6DFD6] bg-[#0C0B0A] border border-[#2E2A26] rounded-xl p-2.5">
            {groupNotice}
          </p>
        )}
      </section>

      {/* Anycubic Cloud Token Section */}
      <form
        onSubmit={handleSaveCloud}
        className="rounded-2xl border border-[#2E2A26] bg-[#181614] p-4 space-y-3"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-[#F3EFEA] flex items-center gap-2">
            <Cloud className="w-4 h-4 text-[#FF5C1B]" />
            Anycubic Cloud Token (condiviso E2EE)
          </h2>
          {snapshot.anycubic_token_configured && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-[#34D399]/15 border border-[#34D399]/40 text-[#6EE7B7]">
              <ShieldCheck className="w-3 h-3" />
              Sincronizzato
            </span>
          )}
        </div>

        {snapshot.anycubic_token_updated_at && (
          <p className="text-[11px] text-[#A8A095]">
            Token sincronizzato con il gruppo — aggiornato il{" "}
            {new Date(snapshot.anycubic_token_updated_at).toLocaleString("it-IT")}
          </p>
        )}

        <label className="block space-y-1">
          <span className="text-[#A8A095]">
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
              className="flex-1 rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 font-mono text-[11px] text-[#F3EFEA]"
            />
            <button
              type="button"
              onClick={() => setShowToken((v) => !v)}
              className="tactile-btn px-2.5 py-2 rounded-xl bg-[#1E1B18] hover:bg-[#26221E] border border-[#2E2A26] text-[#E6DFD6] cursor-pointer"
              aria-label="Mostra o nascondi token"
            >
              {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            </button>
          </div>
        </label>

        <div className="space-y-1">
          <span className="text-[#A8A095]">Stampante Kobra 3 associata al gruppo</span>
          <div className="flex gap-2">
            <select
              value={selectedPrinterId}
              onChange={(e) => setSelectedPrinterId(e.target.value)}
              className="flex-1 rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 text-[#F3EFEA]"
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
              className="tactile-btn px-3 py-2 rounded-xl bg-[#1E1B18] hover:bg-[#26221E] border border-[#2E2A26] text-[#E6DFD6] disabled:opacity-50 cursor-pointer"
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
            className="tactile-btn px-3.5 py-2 rounded-xl bg-[#FF5C1B] hover:bg-[#E54D10] disabled:opacity-50 text-[#11100F] font-semibold cursor-pointer"
          >
            {cloudAction === "save" ? "Salvataggio..." : "Salva & Sincronizza col gruppo"}
          </button>
          <button
            type="button"
            disabled={cloudBusy}
            onClick={handleTestCloud}
            className="tactile-btn px-3.5 py-2 rounded-xl bg-[#1E1B18] hover:bg-[#26221E] border border-[#2E2A26] disabled:opacity-50 text-[#F3EFEA] font-medium cursor-pointer"
          >
            {cloudAction === "test" ? "Test in corso..." : "Test Connessione"}
          </button>
        </div>

        {cloudNotice && (
          <p className="text-xs text-[#E6DFD6] bg-[#0C0B0A] border border-[#2E2A26] rounded-xl p-2.5">
            {cloudNotice}
          </p>
        )}

        {snapshot.cloud_printers.length > 0 && (
          <div className="rounded-xl border border-[#2E2A26] bg-[#0C0B0A] p-3 space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-medium text-[#F3EFEA]">
                Stampante rilevata: {snapshot.cloud_printers[0].name}
              </span>
              <span
                className={
                  snapshot.cloud_printers[0].online ? "text-[#6EE7B7]" : "text-[#A8A095]"
                }
              >
                {snapshot.cloud_printers[0].online ? "Online" : "Offline"}
              </span>
            </div>
            {snapshot.cloud_printers[0].ace_slots.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {snapshot.cloud_printers[0].ace_slots.map((sl) => (
                  <span
                    key={sl.slot_index}
                    className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[#1E1B18] border border-[#2E2A26] font-mono text-[11px] text-[#E6DFD6]"
                  >
                    <span
                      className="w-2.5 h-2.5 rounded-full border border-white/20"
                      style={{ backgroundColor: sl.loaded ? sl.color_hex : "#433D37" }}
                    />
                    ACE #{sl.slot_index}: {sl.loaded ? sl.material : "Vuoto"}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Collapsible 20-second token guide */}
        <div className="rounded-xl border border-[#2E2A26] bg-[#0C0B0A]">
          <button
            type="button"
            onClick={() => setShowTokenGuide((v) => !v)}
            className="w-full px-3 py-2 flex items-center justify-between text-left font-medium text-[#E6DFD6] hover:text-white cursor-pointer"
          >
            <span>Come prendere il token in 20 secondi</span>
            {showTokenGuide ? (
              <ChevronUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </button>
          {showTokenGuide && (
            <ol className="px-3 pb-3 space-y-1.5 text-[11px] text-[#A8A095] list-decimal list-inside border-t border-[#2E2A26] pt-2">
              <li>
                Apri <code className="text-[#E6DFD6]">https://cloud-universe.anycubic.com/file</code>{" "}
                e fai login con l&apos;account condiviso.
              </li>
              <li>
                Premi <kbd className="px-1 py-0.5 rounded bg-[#1E1B18] text-[#F3EFEA]">F12</kbd>{" "}
                e apri la scheda <strong>Console</strong>.
              </li>
              <li>
                Incolla ed esegui:{" "}
                <code className="text-[#FF5C1B]">window.localStorage[&quot;XX-Token&quot;]</code>{" "}
                (oppure <code className="text-[#E6DFD6]">mo_access_token</code>) e copia il risultato
                nel campo qui sopra.
              </li>
              <li>
                Il tuo amico non dovrà inserire nulla: lo riceverà già cifrato appena sblocca il
                gruppo.
              </li>
            </ol>
          )}
        </div>

        {/* Redacted Cloud Diagnostic JSON */}
        {diagReport && (
          <div className="space-y-1.5 pt-1">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[#A8A095]">
                Diagnostica JSON Cloud (token ed email sempre redatti)
              </span>
              <button
                type="button"
                onClick={handleCopyDump}
                className="inline-flex items-center gap-1 text-[11px] text-[#5BC0EB] hover:underline cursor-pointer"
              >
                {copiedDump ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                {copiedDump ? "Copiato" : "Copia dump"}
              </button>
            </div>
            <pre className="max-h-44 overflow-auto rounded-xl bg-[#0C0B0A] border border-[#2E2A26] p-2.5 text-[11px] font-mono text-[#A8A095]">
              {diagReport.redacted_dump_json}
            </pre>
          </div>
        )}
      </form>

      {/* Hook command box */}
      <section className="rounded-2xl border border-[#2E2A26] bg-[#181614] p-4 space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-sm text-[#F3EFEA] flex items-center gap-2">
            <Terminal className="w-4 h-4 text-[#FF5C1B]" />
            Post-processing script Anycubic Slicer Next
          </span>
          <button
            type="button"
            onClick={handleCopyHook}
            className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#FF5C1B] hover:bg-[#E54D10] text-[#11100F] font-semibold cursor-pointer"
          >
            {copiedHook ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedHook ? "Copiato" : "Copia comando"}
          </button>
        </div>
        <p className="text-[#A8A095]">
          Incolla questo comando in Anycubic Slicer Next →{" "}
          <em>Process → Others → Post-processing Scripts</em>.
        </p>
        <code className="block w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 font-mono text-[11px] text-[#E6DFD6] break-all">
          {snapshot.hook_command}
        </code>
      </section>

      {/* System (Instant Save) */}
      <section className="rounded-2xl border border-[#2E2A26] bg-[#181614] p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#F3EFEA]">
            Sistema (salvataggio immediato)
          </h2>
          <span className="text-[11px] font-mono text-[#34D399]">Attivo subito</span>
        </div>
        <label className="flex items-center justify-between gap-2 py-1 cursor-pointer">
          <span className="text-[#E6DFD6]">
            Avvia SpoolSplit in Tray all&apos;accesso di Windows (Autostart)
          </span>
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
                setTestResult(`Errore avvio automatico: ${String(err)}`);
              } finally {
                setAutostartBusy(false);
              }
            }}
            className="accent-[#FF5C1B]"
          />
        </label>
      </section>

      {/* Slicer, Demo & Threshold Settings (Buffered form) */}
      <form
        onSubmit={handleSave}
        className="rounded-2xl border border-[#2E2A26] bg-[#181614] p-4 space-y-3"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-[#F3EFEA]">
            Slicer, Soglie & Modalità Demo
          </h2>
          {JSON.stringify(form) !== JSON.stringify(snapshot.settings) && (
            <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#E0A44B]/15 border border-[#E0A44B]/40 text-[#F2C374]">
              Modifiche non salvate
            </span>
          )}
        </div>

        <label className="flex items-center justify-between gap-2 py-1 cursor-pointer">
          <span className="text-[#E6DFD6]">Modalità Demo / Simulatore Kobra 3 (Mock)</span>
          <input
            type="checkbox"
            checked={form.use_mock_printer}
            onChange={(e) => setForm({ ...form, use_mock_printer: e.target.checked })}
            className="accent-[#FF5C1B]"
          />
        </label>

        <div className="space-y-1">
          <span className="text-[#A8A095]">Percorso AnycubicSlicerNext.exe</span>
          <div className="flex gap-2">
            <input
              type="text"
              value={form.slicer_path}
              onChange={(e) => setForm({ ...form, slicer_path: e.target.value })}
              className="flex-1 rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 font-mono text-[11px] text-[#F3EFEA]"
            />
            <button
              type="button"
              onClick={async () => {
                try {
                  const found = await api.detectSlicerPath();
                  if (found) setForm({ ...form, slicer_path: found });
                  else setTestResult("AnycubicSlicerNext.exe non trovato nei percorsi standard.");
                } catch (err) {
                  setTestResult(`Errore rilevamento Slicer: ${String(err)}`);
                }
              }}
              className="tactile-btn px-3 py-2 rounded-xl bg-[#1E1B18] hover:bg-[#26221E] border border-[#2E2A26] text-[#E6DFD6] cursor-pointer"
            >
              Rileva
            </button>
          </div>
        </div>

        <label className="flex items-center justify-between gap-2 py-1 cursor-pointer">
          <span className="text-[#E6DFD6]">
            Chiudi automaticamente con Anycubic Slicer (Tray se stampa attiva)
          </span>
          <input
            type="checkbox"
            checked={form.sync_lifecycle_with_slicer}
            onChange={(e) => setForm({ ...form, sync_lifecycle_with_slicer: e.target.checked })}
            className="accent-[#FF5C1B]"
          />
        </label>

        <label className="flex items-center justify-between gap-2 py-1 cursor-pointer">
          <span className="text-[#E6DFD6]">
            Ricorda chiave E2EE su questo PC (sblocco automatico al riavvio)
          </span>
          <input
            type="checkbox"
            checked={form.remember_group_key}
            onChange={(e) => setForm({ ...form, remember_group_key: e.target.checked })}
            className="accent-[#FF5C1B]"
          />
        </label>

        <label className="block space-y-1">
          <span className="text-[#A8A095]">Soglia avviso bobina quasi finita (grammi)</span>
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
            className="w-32 rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 font-mono text-[#F3EFEA] tabular-nums"
          />
        </label>

        <div className="flex items-center gap-2 pt-1">
          <button
            type="submit"
            disabled={saving}
            className="tactile-btn px-4 py-2 rounded-xl bg-[#FF5C1B] hover:bg-[#E54D10] disabled:opacity-50 text-[#11100F] font-semibold cursor-pointer"
          >
            {saving ? "Salvataggio..." : "Salva impostazioni"}
          </button>
          <button
            type="button"
            onClick={async () => {
              try {
                await api.launchSlicerNow();
              } catch (err) {
                setTestResult(`Errore avvio Slicer: ${String(err)}`);
              }
            }}
            className="tactile-btn inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-[#1E1B18] hover:bg-[#26221E] border border-[#2E2A26] text-[#F3EFEA] cursor-pointer"
          >
            <Play className="w-3.5 h-3.5 text-[#34D399]" /> Avvia Slicer
          </button>
        </div>

        {testResult && (
          <p
            role="status"
            aria-live="polite"
            className="text-xs text-[#E6DFD6] bg-[#0C0B0A] border border-[#2E2A26] rounded-xl p-2.5"
          >
            {testResult}
          </p>
        )}
      </form>

      {/* Mock simulator controls */}
      {snapshot.settings.use_mock_printer && (
        <section className="rounded-2xl border border-[#2E2A26] bg-[#181614] p-4 space-y-2.5">
          <h3 className="text-sm font-semibold text-[#F3EFEA]">
            Simulatore Kobra 3 (Demo & Test End-to-End)
          </h3>
          <p className="text-[#A8A095]">
            Avvia una stampa bicolore simulata su ACE #1/#2, avanza i layer e prova l&apos;annullamento a metà stampa.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={async () => {
                try {
                  onUpdated(await api.mockStartSamplePrint(false));
                } catch (err) {
                  setTestResult(`Errore simulazione: ${String(err)}`);
                }
              }}
              className="tactile-btn px-3 py-1.5 rounded-xl bg-[#FF5C1B] hover:bg-[#E54D10] text-[#11100F] font-semibold cursor-pointer"
            >
              Avvia stampa Demo (30g + 10g)
            </button>
            <button
              type="button"
              onClick={async () => {
                try {
                  onUpdated(await api.mockStartSamplePrint(true));
                } catch (err) {
                  setTestResult(`Errore simulazione: ${String(err)}`);
                }
              }}
              className="tactile-btn px-3 py-1.5 rounded-xl bg-[#F04438]/20 hover:bg-[#F04438]/30 border border-[#F04438]/40 text-[#FCA5A5] font-medium cursor-pointer"
            >
              Avvia stampa XL (65g + 15g)
            </button>
            <button
              type="button"
              onClick={async () => {
                try {
                  await api.mockResetIdle();
                } catch (err) {
                  setTestResult(`Errore reset: ${String(err)}`);
                }
              }}
              className="tactile-btn px-3 py-1.5 rounded-xl bg-[#1E1B18] hover:bg-[#26221E] border border-[#2E2A26] text-[#E6DFD6] cursor-pointer"
            >
              Reset Idle
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
