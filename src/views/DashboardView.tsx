import { useState, type FormEvent } from "react";
import {
  Copy,
  Disc,
  FileCode2,
  Layers,
  PackageOpen,
  Plus,
  Printer,
  RefreshCw,
  X,
} from "lucide-react";
import type { BootstrapSnapshot } from "../types";
import { api } from "../lib/tauri";
import { SpoolCard } from "../components/SpoolCard";

interface DashboardViewProps {
  snapshot: BootstrapSnapshot;
  onUpdated: (snap: BootstrapSnapshot) => void;
}

export function DashboardView({ snapshot, onUpdated }: DashboardViewProps) {
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState("");
  const [material, setMaterial] = useState("PLA+");
  const [colorHex, setColorHex] = useState("#F97316");
  const [totalGrams, setTotalGrams] = useState("1000");
  const [aceSlot, setAceSlot] = useState("1");
  const [myHalf, setMyHalf] = useState("500");
  const [gcodePath, setGcodePath] = useState("");
  const [showGcodeInput, setShowGcodeInput] = useState(false);
  const [busy, setBusy] = useState(false);
  const [syncingAce, setSyncingAce] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  const myUserId = snapshot.session_user_id ?? "";
  const activeSpools = snapshot.spools.filter((s) => !s.archived);
  const mountedSpools = activeSpools.filter((s) => s.ace_slot !== null);
  const shelfSpools = activeSpools.filter((s) => s.ace_slot === null);

  const printerName =
    snapshot.active_group?.connected_printer_name ||
    snapshot.telemetry.printer_name ||
    "Anycubic Kobra 3";
  const printerOnline =
    snapshot.telemetry.printer_online ||
    Boolean(snapshot.active_group?.connected_printer_online);

  const handleAddSpool = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const total = Number(totalGrams) || 1000;
      const customMine = Number(myHalf);
      const snap = await api.createSpool({
        name,
        material,
        colorHex,
        initialTotalGrams: total,
        aceSlot: aceSlot === "" ? null : Number(aceSlot),
        lowThresholdGrams: snapshot.settings.default_low_threshold_grams,
        myInitialGrams: Number.isFinite(customMine) ? customMine : null,
      });
      onUpdated(snap);
      setName("");
      setShowAdd(false);
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleSyncAce = async () => {
    setErr(null);
    setSyncingAce(true);
    try {
      onUpdated(await api.syncAceProNow());
    } catch (e) {
      setErr(String(e));
    } finally {
      setSyncingAce(false);
    }
  };

  const handleLoadGcode = async (e: FormEvent) => {
    e.preventDefault();
    if (!gcodePath.trim()) return;
    setErr(null);
    try {
      const snap = await api.loadGcodeFile(gcodePath.trim().replace(/^"|"$/g, ""));
      onUpdated(snap);
      setGcodePath("");
      setShowGcodeInput(false);
    } catch (e) {
      setErr(String(e));
    }
  };

  const copyInvite = async () => {
    if (!snapshot.active_group) return;
    await navigator.clipboard.writeText(snapshot.active_group.invite_code);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 1800);
  };

  return (
    <div className="space-y-3.5">
      {/* Connected Printer + ACE Pro + Invite Header */}
      {snapshot.active_group && (
        <div className="rounded-xl border border-[#262E3A] bg-[#14181E] p-3 space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Printer className="w-4 h-4 text-[#F97316] shrink-0" />
              <span className="font-semibold text-[#E6E9EF] truncate">{printerName}</span>
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border ${
                  printerOnline
                    ? "bg-[#22C55E]/15 border-[#22C55E]/40 text-[#86EFAC]"
                    : "bg-[#1B2129] border-[#262E3A] text-[#94A3B8]"
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    printerOnline ? "bg-[#22C55E]" : "bg-[#64748B]"
                  }`}
                />
                {printerOnline ? "Collegata" : "Offline"}
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={syncingAce}
                onClick={handleSyncAce}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#1B2129] hover:bg-[#242C37] border border-[#262E3A] text-[#E6E9EF] font-medium disabled:opacity-50 cursor-pointer"
                title="Rileva filamenti montati nell'ACE Pro"
              >
                <RefreshCw className={`w-3 h-3 text-[#F97316] ${syncingAce ? "animate-spin" : ""}`} />
                Sincronizza ACE
              </button>
              <button
                type="button"
                onClick={copyInvite}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#1B2129] hover:bg-[#242C37] border border-[#262E3A] font-mono text-[11px] text-[#CBD5E1] cursor-pointer"
                title="Copia codice invito per il tuo amico"
              >
                <Copy className="w-3 h-3 text-[#38BDF8]" />
                {copiedCode ? "Copiato!" : snapshot.active_group.invite_code}
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
            <span>
              Gruppo: <strong className="text-[#CBD5E1]">{snapshot.active_group.name}</strong> (
              {snapshot.group_members.map((m) => m.display_name).join(" & ")})
            </span>
            <span className="tabular-nums">
              ACE Pro: {mountedSpools.length}/4 caricati · Scaffale: {shelfSpools.length}
            </span>
          </div>
        </div>
      )}

      {/* Action toolbar */}
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-[#E6E9EF] flex items-center gap-1.5">
          <Layers className="w-4 h-4 text-[#F97316]" />
          Unità ACE Pro (Slot 1–4)
        </h2>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowGcodeInput((v) => !v)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#14181E] hover:bg-[#1B2129] border border-[#262E3A] text-xs font-medium text-[#CBD5E1] cursor-pointer"
          >
            <FileCode2 className="w-3.5 h-3.5 text-[#38BDF8]" />
            G-code
          </button>
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#F97316] hover:bg-[#EA580C] text-xs font-semibold text-[#0D0F12] cursor-pointer"
          >
            {showAdd ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
            Nuova bobina
          </button>
        </div>
      </div>

      {showGcodeInput && (
        <form
          onSubmit={handleLoadGcode}
          className="rounded-xl border border-[#262E3A] bg-[#14181E] p-3 flex items-center gap-2"
        >
          <input
            type="text"
            value={gcodePath}
            onChange={(e) => setGcodePath(e.target.value)}
            placeholder="Incolla percorso file .gcode da controllare pre-stampa..."
            className="flex-1 rounded-lg bg-[#0D0F12] border border-[#262E3A] px-2.5 py-1.5 text-xs font-mono text-[#E6E9EF] focus:outline-none focus:border-[#F97316]"
          />
          <button
            type="submit"
            className="px-3 py-1.5 rounded-lg bg-[#38BDF8] text-[#0D0F12] text-xs font-semibold cursor-pointer"
          >
            Verifica
          </button>
        </form>
      )}

      {showAdd && (
        <form
          onSubmit={handleAddSpool}
          className="rounded-xl border border-[#262E3A] bg-[#14181E] p-3.5 space-y-3 text-xs"
        >
          <div className="grid grid-cols-2 gap-2.5">
            <label className="space-y-1">
              <span className="text-[#94A3B8]">Nome bobina</span>
              <input
                type="text"
                required
                placeholder="es. Anycubic PLA+ Nero"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-lg bg-[#0D0F12] border border-[#262E3A] px-2.5 py-1.5 text-[#E6E9EF]"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#94A3B8]">Materiale</span>
              <input
                type="text"
                required
                value={material}
                onChange={(e) => setMaterial(e.target.value)}
                className="w-full rounded-lg bg-[#0D0F12] border border-[#262E3A] px-2.5 py-1.5 text-[#E6E9EF]"
              />
            </label>
          </div>

          <div className="grid grid-cols-4 gap-2">
            <label className="space-y-1">
              <span className="text-[#94A3B8]">Colore</span>
              <input
                type="color"
                value={colorHex}
                onChange={(e) => setColorHex(e.target.value)}
                className="w-full h-8 rounded-lg bg-[#0D0F12] border border-[#262E3A] p-0.5 cursor-pointer"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#94A3B8]">Totale (g)</span>
              <input
                type="number"
                min={50}
                value={totalGrams}
                onChange={(e) => {
                  setTotalGrams(e.target.value);
                  const n = Number(e.target.value);
                  if (Number.isFinite(n)) setMyHalf(String(Math.round(n / 2)));
                }}
                className="w-full rounded-lg bg-[#0D0F12] border border-[#262E3A] px-2.5 py-1.5 text-[#E6E9EF] tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#94A3B8]">Tua quota (g)</span>
              <input
                type="number"
                min={0}
                value={myHalf}
                onChange={(e) => setMyHalf(e.target.value)}
                className="w-full rounded-lg bg-[#0D0F12] border border-[#262E3A] px-2.5 py-1.5 text-[#E6E9EF] tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#94A3B8]">Posizione</span>
              <select
                value={aceSlot}
                onChange={(e) => setAceSlot(e.target.value)}
                className="w-full rounded-lg bg-[#0D0F12] border border-[#262E3A] px-2 py-1.5 text-[#E6E9EF]"
              >
                <option value="">In Scaffale</option>
                <option value="1">ACE #1</option>
                <option value="2">ACE #2</option>
                <option value="3">ACE #3</option>
                <option value="4">ACE #4</option>
              </select>
            </label>
          </div>

          <button
            type="submit"
            disabled={busy}
            className="w-full py-2 rounded-lg bg-[#F97316] hover:bg-[#EA580C] disabled:opacity-50 text-[#0D0F12] font-semibold cursor-pointer"
          >
            {busy ? "Salvataggio..." : "Aggiungi bobina divisa"}
          </button>
        </form>
      )}

      {err && (
        <div className="rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 p-2.5 text-xs text-[#FCA5A5]">
          {err}
        </div>
      )}

      {/* 4 ACE Pro physical slots */}
      <div className="space-y-2.5">
        {[1, 2, 3, 4].map((slotNum) => {
          const spool = mountedSpools.find((s) => s.ace_slot === slotNum);
          if (spool) {
            return (
              <SpoolCard
                key={spool.id}
                spool={spool}
                myUserId={myUserId}
                onUpdateSlot={async (spoolId, slot, thr) => {
                  onUpdated(
                    await api.updateSpool({
                      spoolId,
                      aceSlot: slot,
                      lowThresholdGrams: thr,
                      archived: false,
                    }),
                  );
                }}
                onMountSlot={async (spoolId, slot) => {
                  onUpdated(await api.mountSpoolToAce(spoolId, slot));
                }}
                onArchive={async (spoolId, archived) => {
                  onUpdated(await api.archiveSpool(spoolId, archived));
                }}
                onManualAdjust={async (spoolId, targetUserId, gramsDeltaDeduct, notes) => {
                  onUpdated(
                    await api.adjustSpoolManual({
                      spoolId,
                      targetUserId,
                      gramsDeltaDeduct,
                      notes,
                    }),
                  );
                }}
              />
            );
          }

          return (
            <div
              key={`empty-slot-${slotNum}`}
              className="rounded-xl border border-dashed border-[#262E3A] bg-[#14181E] px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs"
            >
              <div className="flex items-center gap-2 text-[#94A3B8]">
                <Disc className="w-4 h-4 text-[#64748B]" />
                <span>
                  <strong className="text-[#CBD5E1]">ACE #{slotNum}</strong> · Slot vuoto
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setAceSlot(String(slotNum));
                  setShowAdd(true);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#1B2129] hover:bg-[#242C37] border border-[#262E3A] text-[#CBD5E1] cursor-pointer"
              >
                <Plus className="w-3 h-3 text-[#F97316]" /> Aggiungi qui
              </button>
            </div>
          );
        })}
      </div>

      {/* Shelf / Memory section for removed spools with remaining filament */}
      <section className="space-y-2.5 pt-2 border-t border-[#262E3A]/80">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#E6E9EF] flex items-center gap-1.5">
            <PackageOpen className="w-4 h-4 text-[#38BDF8]" />
            In Scaffale · Memoria ({shelfSpools.length})
          </h2>
          <span className="text-[11px] text-[#94A3B8]">
            Bobine tolte con filamento residuo
          </span>
        </div>

        {shelfSpools.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#262E3A] bg-[#14181E] p-4 text-center text-xs text-[#94A3B8]">
            Quando togli una bobina dall&apos;ACE Pro con filamento rimasto, comparirà qui con le sue quote intatte.
          </div>
        ) : (
          <div className="space-y-2.5">
            {shelfSpools.map((spool) => (
              <SpoolCard
                key={spool.id}
                spool={spool}
                myUserId={myUserId}
                onUpdateSlot={async (spoolId, slot, thr) => {
                  onUpdated(
                    await api.updateSpool({
                      spoolId,
                      aceSlot: slot,
                      lowThresholdGrams: thr,
                      archived: false,
                    }),
                  );
                }}
                onMountSlot={async (spoolId, slot) => {
                  onUpdated(await api.mountSpoolToAce(spoolId, slot));
                }}
                onArchive={async (spoolId, archived) => {
                  onUpdated(await api.archiveSpool(spoolId, archived));
                }}
                onManualAdjust={async (spoolId, targetUserId, gramsDeltaDeduct, notes) => {
                  onUpdated(
                    await api.adjustSpoolManual({
                      spoolId,
                      targetUserId,
                      gramsDeltaDeduct,
                      notes,
                    }),
                  );
                }}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
