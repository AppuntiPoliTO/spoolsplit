import { useEffect, useState, type FormEvent } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Cloud,
  Copy,
  Eye,
  EyeOff,
  Play,
  RefreshCw,
  ShieldCheck,
  Terminal,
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
  const [cloudBusy, setCloudBusy] = useState(false);
  const [cloudNotice, setCloudNotice] = useState<string | null>(null);
  const [diagReport, setDiagReport] = useState<CloudDiagnosticReport | null>(null);
  const [copiedDump, setCopiedDump] = useState(false);

  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [copiedHook, setCopiedHook] = useState(false);

  useEffect(() => {
    setForm(snapshot.settings);
  }, [snapshot.settings]);

  useEffect(() => {
    setSelectedPrinterId(snapshot.selected_printer_id ?? "");
  }, [snapshot.selected_printer_id]);

  const handleSaveCloud = async (e: FormEvent) => {
    e.preventDefault();
    setCloudBusy(true);
    setCloudNotice(null);
    try {
      const snap = await api.saveAnycubicCloudConfig({
        rawToken: cloudTokenInput.trim() ? cloudTokenInput.trim() : null,
        selectedPrinterId: selectedPrinterId || null,
      });
      onUpdated(snap);
      setCloudTokenInput("");
      setCloudNotice("Token Anycubic cifrato e sincronizzato con il gruppo.");
    } catch (err) {
      setCloudNotice(`Errore: ${String(err)}`);
    } finally {
      setCloudBusy(false);
    }
  };

  const handleTestCloud = async () => {
    setCloudBusy(true);
    setCloudNotice(null);
    try {
      // Save pending token input first if user typed one before clicking Test
      if (cloudTokenInput.trim()) {
        const snap = await api.saveAnycubicCloudConfig({
          rawToken: cloudTokenInput.trim(),
          selectedPrinterId: selectedPrinterId || null,
        });
        onUpdated(snap);
        setCloudTokenInput("");
      }
      const report = await api.testAnycubicCloudConnection();
      setDiagReport(report);
      setCloudNotice(report.summary);
      if (!selectedPrinterId && report.printers.length > 0) {
        setSelectedPrinterId(report.printers[0].id);
      }
    } catch (err) {
      setCloudNotice(`Errore test Cloud: ${String(err)}`);
    } finally {
      setCloudBusy(false);
    }
  };

  const handleRefreshPrinters = async () => {
    setCloudBusy(true);
    try {
      const list = await api.fetchCloudPrinters();
      onUpdated({ ...snapshot, cloud_printers: list });
      setCloudNotice(`Trovate ${list.length} stampante/i su Anycubic Cloud.`);
    } catch (err) {
      setCloudNotice(`Errore elenco stampanti: ${String(err)}`);
    } finally {
      setCloudBusy(false);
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

  return (
    <div className="space-y-4 text-xs">
      {/* Anycubic Cloud Token Section */}
      <form
        onSubmit={handleSaveCloud}
        className="rounded-xl border border-[#262E3A] bg-[#14181E] p-3.5 space-y-3"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-[#E6E9EF] flex items-center gap-1.5">
            <Cloud className="w-4 h-4 text-[#F97316]" />
            Anycubic Cloud Token (condiviso E2EE)
          </h2>
          {snapshot.anycubic_token_configured && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-[#22C55E]/15 border border-[#22C55E]/40 text-[#86EFAC]">
              <ShieldCheck className="w-3 h-3" />
              Sincronizzato
            </span>
          )}
        </div>

        {snapshot.anycubic_token_updated_at && (
          <p className="text-[11px] text-[#94A3B8]">
            Token sincronizzato con il gruppo — aggiornato il{" "}
            {new Date(snapshot.anycubic_token_updated_at).toLocaleString("it-IT")}
          </p>
        )}

        <label className="block space-y-1">
          <span className="text-[#94A3B8]">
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
              className="flex-1 rounded-lg bg-[#0D0F12] border border-[#262E3A] px-2.5 py-1.5 font-mono text-[11px] text-[#E6E9EF] focus:outline-none focus:border-[#F97316]"
            />
            <button
              type="button"
              onClick={() => setShowToken((v) => !v)}
              className="px-2.5 py-1.5 rounded-lg bg-[#1B2129] hover:bg-[#242C37] border border-[#262E3A] text-[#CBD5E1] cursor-pointer"
              aria-label="Mostra o nascondi token"
            >
              {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            </button>
          </div>
        </label>

        <div className="space-y-1">
          <span className="text-[#94A3B8]">Stampante Kobra 3 associata al gruppo</span>
          <div className="flex gap-2">
            <select
              value={selectedPrinterId}
              onChange={(e) => setSelectedPrinterId(e.target.value)}
              className="flex-1 rounded-lg bg-[#0D0F12] border border-[#262E3A] px-2.5 py-1.5 text-[#E6E9EF]"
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
              className="px-2.5 py-1.5 rounded-lg bg-[#1B2129] hover:bg-[#242C37] border border-[#262E3A] text-[#CBD5E1] disabled:opacity-50 cursor-pointer"
              title="Aggiorna elenco stampanti da getPrinters"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            disabled={cloudBusy}
            className="px-3.5 py-2 rounded-lg bg-[#F97316] hover:bg-[#EA580C] disabled:opacity-50 text-[#0D0F12] font-semibold cursor-pointer"
          >
            {cloudBusy ? "Sincronizzazione..." : "Salva & Sincronizza col gruppo"}
          </button>
          <button
            type="button"
            disabled={cloudBusy}
            onClick={handleTestCloud}
            className="px-3.5 py-2 rounded-lg bg-[#1B2129] hover:bg-[#242C37] border border-[#262E3A] disabled:opacity-50 text-[#E6E9EF] font-medium cursor-pointer"
          >
            Test Connessione
          </button>
        </div>

        {cloudNotice && (
          <p className="text-xs text-[#CBD5E1] bg-[#0D0F12] border border-[#262E3A] rounded-lg p-2">
            {cloudNotice}
          </p>
        )}

        {snapshot.cloud_printers.length > 0 && (
          <div className="rounded-lg border border-[#262E3A] bg-[#0D0F12] p-2.5 space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-medium text-[#E6E9EF]">
                Stampante rilevata: {snapshot.cloud_printers[0].name}
              </span>
              <span
                className={
                  snapshot.cloud_printers[0].online ? "text-[#86EFAC]" : "text-[#94A3B8]"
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
                    className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[#1B2129] border border-[#262E3A] text-[11px] text-[#CBD5E1]"
                  >
                    <span
                      className="w-2.5 h-2.5 rounded-full border border-white/20"
                      style={{ backgroundColor: sl.loaded ? sl.color_hex : "#334155" }}
                    />
                    ACE #{sl.slot_index}: {sl.loaded ? sl.material : "Vuoto"}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Collapsible 20-second token guide */}
        <div className="rounded-lg border border-[#262E3A] bg-[#0D0F12]">
          <button
            type="button"
            onClick={() => setShowTokenGuide((v) => !v)}
            className="w-full px-3 py-2 flex items-center justify-between text-left font-medium text-[#CBD5E1] hover:text-white cursor-pointer"
          >
            <span>Come prendere il token in 20 secondi</span>
            {showTokenGuide ? (
              <ChevronUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </button>
          {showTokenGuide && (
            <ol className="px-3 pb-3 space-y-1.5 text-[11px] text-[#94A3B8] list-decimal list-inside border-t border-[#262E3A]/60 pt-2">
              <li>
                Apri <code className="text-[#CBD5E1]">https://cloud-universe.anycubic.com/file</code>{" "}
                e fai login con l&apos;account condiviso.
              </li>
              <li>
                Premi <kbd className="px-1 py-0.5 rounded bg-[#1B2129] text-[#E6E9EF]">F12</kbd>{" "}
                e apri la scheda <strong>Console</strong>.
              </li>
              <li>
                Incolla ed esegui:{" "}
                <code className="text-[#F97316]">window.localStorage[&quot;XX-Token&quot;]</code>{" "}
                (oppure <code className="text-[#CBD5E1]">mo_access_token</code>) e copia il risultato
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
              <span className="text-[11px] font-medium text-[#94A3B8]">
                Diagnostica JSON Cloud (token ed email sempre redatti)
              </span>
              <button
                type="button"
                onClick={handleCopyDump}
                className="inline-flex items-center gap-1 text-[11px] text-[#38BDF8] hover:underline cursor-pointer"
              >
                {copiedDump ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                {copiedDump ? "Copiato" : "Copia dump"}
              </button>
            </div>
            <pre className="max-h-44 overflow-auto rounded-lg bg-[#0D0F12] border border-[#262E3A] p-2 text-[11px] font-mono text-[#94A3B8]">
              {diagReport.redacted_dump_json}
            </pre>
          </div>
        )}
      </form>

      {/* Hook command box */}
      <section className="rounded-xl border border-[#262E3A] bg-[#14181E] p-3.5 space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-sm text-[#E6E9EF] flex items-center gap-1.5">
            <Terminal className="w-4 h-4 text-[#F97316]" />
            Post-processing script Anycubic Slicer Next
          </span>
          <button
            type="button"
            onClick={handleCopyHook}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#F97316] hover:bg-[#EA580C] text-[#0D0F12] font-semibold cursor-pointer"
          >
            {copiedHook ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedHook ? "Copiato" : "Copia comando"}
          </button>
        </div>
        <p className="text-[#94A3B8]">
          Incolla questo comando in Anycubic Slicer Next →{" "}
          <em>Process → Others → Post-processing Scripts</em>.
        </p>
        <code className="block w-full rounded-lg bg-[#0D0F12] border border-[#262E3A] px-2.5 py-2 font-mono text-[11px] text-[#CBD5E1] break-all">
          {snapshot.hook_command}
        </code>
      </section>

      {/* Slicer, Demo & Threshold Settings */}
      <form
        onSubmit={handleSave}
        className="rounded-xl border border-[#262E3A] bg-[#14181E] p-3.5 space-y-3"
      >
        <h2 className="text-sm font-semibold text-[#E6E9EF]">
          Slicer, Soglie & Modalità Demo
        </h2>

        <label className="flex items-center justify-between gap-2 py-1 cursor-pointer">
          <span className="text-[#CBD5E1]">Modalità Demo / Simulatore Kobra 3 (Mock)</span>
          <input
            type="checkbox"
            checked={form.use_mock_printer}
            onChange={(e) => setForm({ ...form, use_mock_printer: e.target.checked })}
            className="accent-[#F97316]"
          />
        </label>

        <div className="space-y-1">
          <span className="text-[#94A3B8]">Percorso AnycubicSlicerNext.exe</span>
          <div className="flex gap-2">
            <input
              type="text"
              value={form.slicer_path}
              onChange={(e) => setForm({ ...form, slicer_path: e.target.value })}
              className="flex-1 rounded-lg bg-[#0D0F12] border border-[#262E3A] px-2.5 py-1.5 font-mono text-[11px] text-[#E6E9EF]"
            />
            <button
              type="button"
              onClick={async () => {
                const found = await api.detectSlicerPath();
                if (found) setForm({ ...form, slicer_path: found });
              }}
              className="px-2.5 py-1.5 rounded-lg bg-[#1B2129] hover:bg-[#242C37] border border-[#262E3A] text-[#CBD5E1] cursor-pointer"
            >
              Rileva
            </button>
          </div>
        </div>

        <label className="flex items-center justify-between gap-2 py-1 cursor-pointer">
          <span className="text-[#CBD5E1]">
            Chiudi automaticamente con Anycubic Slicer (Tray se stampa attiva)
          </span>
          <input
            type="checkbox"
            checked={form.sync_lifecycle_with_slicer}
            onChange={(e) => setForm({ ...form, sync_lifecycle_with_slicer: e.target.checked })}
            className="accent-[#F97316]"
          />
        </label>

        <label className="block space-y-1">
          <span className="text-[#94A3B8]">Soglia avviso bobina quasi finita (grammi)</span>
          <input
            type="number"
            min={0}
            step={5}
            value={form.default_low_threshold_grams}
            onChange={(e) =>
              setForm({
                ...form,
                default_low_threshold_grams: Math.max(0, Number(e.target.value) || 50),
              })
            }
            className="w-32 rounded-lg bg-[#0D0F12] border border-[#262E3A] px-2.5 py-1.5 text-[#E6E9EF] tabular-nums"
          />
        </label>

        <div className="flex items-center gap-2 pt-1">
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 rounded-lg bg-[#F97316] hover:bg-[#EA580C] disabled:opacity-50 text-[#0D0F12] font-semibold cursor-pointer"
          >
            {saving ? "Salvataggio..." : "Salva impostazioni"}
          </button>
          <button
            type="button"
            onClick={() => api.launchSlicerNow()}
            className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-[#1B2129] hover:bg-[#242C37] border border-[#262E3A] text-[#E6E9EF] cursor-pointer"
          >
            <Play className="w-3.5 h-3.5 text-[#22C55E]" /> Avvia Slicer
          </button>
        </div>

        {testResult && (
          <p className="text-xs text-[#CBD5E1] bg-[#0D0F12] border border-[#262E3A] rounded-lg p-2">
            {testResult}
          </p>
        )}
      </form>

      {/* Mock simulator controls */}
      {snapshot.settings.use_mock_printer && (
        <section className="rounded-xl border border-[#262E3A] bg-[#14181E] p-3.5 space-y-2.5">
          <h3 className="text-sm font-semibold text-[#E6E9EF]">
            Simulatore Kobra 3 (Demo & Test End-to-End)
          </h3>
          <p className="text-[#94A3B8]">
            Avvia una stampa bicolore simulata su ACE #1/#2, avanza i layer e prova l&apos;annullamento a metà stampa.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={async () => onUpdated(await api.mockStartSamplePrint(false))}
              className="px-3 py-1.5 rounded-lg bg-[#F97316] hover:bg-[#EA580C] text-[#0D0F12] font-semibold cursor-pointer"
            >
              Avvia stampa Demo (30g + 10g)
            </button>
            <button
              type="button"
              onClick={async () => onUpdated(await api.mockStartSamplePrint(true))}
              className="px-3 py-1.5 rounded-lg bg-[#EF4444]/20 hover:bg-[#EF4444]/30 border border-[#EF4444]/40 text-[#FCA5A5] font-medium cursor-pointer"
            >
              Avvia stampa XL (65g + 15g)
            </button>
            <button
              type="button"
              onClick={() => api.mockResetIdle()}
              className="px-3 py-1.5 rounded-lg bg-[#1B2129] hover:bg-[#242C37] border border-[#262E3A] text-[#CBD5E1] cursor-pointer"
            >
              Reset Idle
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
