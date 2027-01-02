import { useEffect, useRef, useState, type FormEvent } from "react";
import { Plus, Scale, SlidersHorizontal, Wrench, X } from "lucide-react";
import type { BootstrapSnapshot, GroupMemberRecord, Spool } from "../types";
import { api } from "../lib/tauri";
import {
  computeNetFilamentGrams,
  mapSplitModeToBackend,
  NOMINAL_PRESETS_G,
  round2,
  TARE_PRESETS,
  type InitialLevelMode,
  type QuotaSplitMode,
} from "../lib/spoolMath";

export type SpoolModalTab = "new" | "calibrate" | "edit" | "adjust";

interface SpoolSetupModalProps {
  open: boolean;
  initialTab: SpoolModalTab;
  spool: Spool | null;
  initialAceSlot: number | null;
  members: GroupMemberRecord[];
  myUserId: string;
  defaultLowThreshold: number;
  onUpdated: (snap: BootstrapSnapshot) => void;
  onClose: () => void;
}

export function SpoolSetupModal({
  open,
  initialTab,
  spool,
  initialAceSlot,
  members,
  myUserId,
  defaultLowThreshold,
  onUpdated,
  onClose,
}: SpoolSetupModalProps) {
  const isNew = spool === null;
  const [tab, setTab] = useState<SpoolModalTab>(isNew ? "new" : initialTab);

  // Shared metadata fields
  const [name, setName] = useState("");
  const [material, setMaterial] = useState("PLA+");
  const [colorHex, setColorHex] = useState("#FF5C1B");
  const [aceSlot, setAceSlot] = useState<string>("1");
  const [lowThreshold, setLowThreshold] = useState<string>(String(defaultLowThreshold));

  // Nominal & initial remaining level fields
  const [nominalGrams, setNominalGrams] = useState<string>("1000");
  const [levelMode, setLevelMode] = useState<InitialLevelMode>("new_100");
  const [partialPct, setPartialPct] = useState<number>(50);
  const [exactGrams, setExactGrams] = useState<string>("500");
  const [grossGrams, setGrossGrams] = useState<string>("700");
  const [tarePreset, setTarePreset] = useState<string>("anycubic_plastic");
  const [tareGrams, setTareGrams] = useState<string>("200");

  // Split allocation fields
  const [splitMode, setSplitMode] = useState<QuotaSplitMode>("split_50_50");
  const [customMyGrams, setCustomMyGrams] = useState<string>("500");
  const [calibrateNotes, setCalibrateNotes] = useState<string>("");

  // Quick +/- manual adjustment fields
  const [adjustTarget, setAdjustTarget] = useState<string>(myUserId);
  const [adjustGrams, setAdjustGrams] = useState<string>("");
  const [adjustNotes, setAdjustNotes] = useState<string>("");

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const partner = members.find((m) => m.user_id !== myUserId);
  const partnerName = partner?.display_name ?? "Amico";

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    const focusTimer = setTimeout(() => {
      dialogRef.current?.focus();
    }, 0);
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && !busy) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      clearTimeout(focusTimer);
      window.removeEventListener("keydown", onKeyDown);
      previousFocusRef.current?.focus();
    };
  }, [open, busy, onClose]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (spool) {
      setTab(initialTab === "new" ? "calibrate" : initialTab);
      setName(spool.name);
      setMaterial(spool.material);
      setColorHex(spool.color_hex);
      setAceSlot(spool.ace_slot !== null ? String(spool.ace_slot) : "");
      setLowThreshold(String(spool.low_threshold_grams));
      const nom = spool.initial_total_grams || 1000;
      setNominalGrams(String(nom));
      const totalRem = spool.quotas.reduce((acc, q) => acc + q.remaining_grams, 0);
      const myRem = spool.quotas.find((q) => q.user_id === myUserId)?.remaining_grams ?? totalRem / 2;
      setLevelMode(spool.needs_setup ? "partial_pct" : "exact_grams");
      setPartialPct(Math.max(0, Math.min(100, Math.round((totalRem / nom) * 100))));
      setExactGrams(String(round2(Math.max(0, totalRem))));
      setGrossGrams(String(round2(Math.max(0, totalRem) + 200)));
      setSplitMode("split_50_50");
      setCustomMyGrams(String(round2(Math.max(0, myRem))));
      setCalibrateNotes("");
      setAdjustTarget(myUserId);
      setAdjustGrams("");
      setAdjustNotes("");
    } else {
      setTab("new");
      setName("");
      setMaterial("PLA+");
      setColorHex("#FF5C1B");
      setAceSlot(initialAceSlot !== null ? String(initialAceSlot) : "1");
      setLowThreshold(String(defaultLowThreshold));
      setNominalGrams("1000");
      setLevelMode("new_100");
      setPartialPct(50);
      setExactGrams("500");
      setGrossGrams("700");
      setTarePreset("anycubic_plastic");
      setTareGrams("200");
      setSplitMode("split_50_50");
      setCustomMyGrams("500");
      setCalibrateNotes("");
    }
  }, [open, spool, initialTab, initialAceSlot, defaultLowThreshold, myUserId]);

  if (!open) return null;

  const nominalNum = Math.max(10, Number(nominalGrams) || 1000);
  const netRemaining = computeNetFilamentGrams({
    mode: levelMode,
    nominalGrams: nominalNum,
    percent: partialPct,
    exactGrams: exactGrams === "" ? 0 : Number(exactGrams),
    grossGrams: grossGrams === "" ? 0 : Number(grossGrams),
    tareGrams: tareGrams === "" ? 0 : Number(tareGrams),
  });

  const previewMine = (() => {
    switch (splitMode) {
      case "split_50_50":
        return round2(netRemaining / 2);
      case "all_mine":
        return netRemaining;
      case "all_partner":
        return 0;
      case "custom": {
        const parsed = customMyGrams === "" ? 0 : Number(customMyGrams);
        return round2(Math.max(0, Math.min(netRemaining, Number.isFinite(parsed) ? parsed : 0)));
      }
    }
  })();
  const previewPartner = round2(Math.max(0, netRemaining - previewMine));

  const handleSubmitNew = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const parsedThreshold = lowThreshold === "" ? 0 : Number(lowThreshold);
      const snap = await api.createSpool({
        name: name.trim(),
        material: material.trim(),
        colorHex,
        initialTotalGrams: nominalNum,
        aceSlot: aceSlot === "" ? null : Number(aceSlot),
        lowThresholdGrams: Number.isFinite(parsedThreshold) ? Math.max(0, parsedThreshold) : 50,
        myInitialGrams: splitMode === "custom" ? previewMine : null,
        actualRemainingGrams: netRemaining,
        splitMode: mapSplitModeToBackend(splitMode),
        needsSetup: false,
      });
      onUpdated(snap);
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitCalibrate = async (e: FormEvent) => {
    e.preventDefault();
    if (!spool) return;
    setError(null);
    setBusy(true);
    try {
      if (Math.abs(nominalNum - spool.initial_total_grams) > 0.01) {
        await api.updateSpoolDetails({
          spoolId: spool.id,
          name: spool.name,
          material: spool.material,
          colorHex: spool.color_hex,
          initialTotalGrams: nominalNum,
          aceSlot: spool.ace_slot,
          lowThresholdGrams: spool.low_threshold_grams,
          needsSetup: false,
        });
      }
      const snap = await api.calibrateSpool({
        spoolId: spool.id,
        nominalTotalGrams: nominalNum,
        actualRemainingGrams: netRemaining,
        splitMode: mapSplitModeToBackend(splitMode),
        customMyRemaining: splitMode === "custom" ? previewMine : null,
        notes: calibrateNotes.trim() || null,
      });
      onUpdated(snap);
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!spool) return;
    setError(null);
    setBusy(true);
    try {
      const parsedThreshold = lowThreshold === "" ? 0 : Number(lowThreshold);
      const snap = await api.updateSpoolDetails({
        spoolId: spool.id,
        name: name.trim(),
        material: material.trim(),
        colorHex,
        initialTotalGrams: nominalNum,
        aceSlot: aceSlot === "" ? null : Number(aceSlot),
        lowThresholdGrams: Number.isFinite(parsedThreshold) ? Math.max(0, parsedThreshold) : 50,
        needsSetup: false,
      });
      onUpdated(snap);
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitAdjust = async (e: FormEvent) => {
    e.preventDefault();
    if (!spool) return;
    const val = Number(adjustGrams);
    if (!Number.isFinite(val) || val === 0) {
      setError("Inserisci un valore in grammi valido (es. 15 oppure -10).");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const snap = await api.adjustSpoolManual({
        spoolId: spool.id,
        targetUserId: adjustTarget,
        gramsDeltaDeduct: val,
        notes: adjustNotes.trim() || "Rettifica manuale",
      });
      onUpdated(snap);
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const renderWeightCalculator = () => (
    <div className="space-y-3">
      {/* Nominal format */}
      <div className="space-y-1.5">
        <span className="text-[#A8A095] block">Formato nominale bobina (g)</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {NOMINAL_PRESETS_G.map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => setNominalGrams(String(preset))}
              className={`tactile-btn px-2.5 py-1 rounded-lg font-mono text-xs border cursor-pointer ${
                Number(nominalGrams) === preset
                  ? "bg-[#FF5C1B] border-[#FF5C1B] text-[#11100F] font-semibold"
                  : "bg-[#0C0B0A] border-[#2E2A26] text-[#E6DFD6] hover:border-[#433D37]"
              }`}
            >
              {preset}g
            </button>
          ))}
          <input
            type="number"
            min={10}
            step={10}
            value={nominalGrams}
            onChange={(e) => setNominalGrams(e.target.value)}
            className="w-24 rounded-lg bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-1 font-mono text-xs text-[#F3EFEA] tabular-nums"
            aria-label="Formato nominale personalizzato"
          />
        </div>
      </div>

      {/* 4 initial remaining level modes */}
      <div className="space-y-2 rounded-xl border border-[#2E2A26] bg-[#0C0B0A] p-3">
        <span className="text-[#A8A095] block">Livello iniziale reale</span>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
          {(
            [
              { id: "new_100", label: "Nuova 100%" },
              { id: "partial_pct", label: "Parziale %" },
              { id: "exact_grams", label: "Grammi esatti" },
              { id: "scale_tare", label: "Bilancia − Tara" },
            ] as const
          ).map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setLevelMode(m.id)}
              className={`tactile-btn py-1.5 px-2 rounded-lg text-[11px] font-medium border cursor-pointer ${
                levelMode === m.id
                  ? "bg-[#1E1B18] border-[#FF5C1B] text-[#F3EFEA]"
                  : "bg-[#11100F] border-[#2E2A26] text-[#A8A095] hover:text-[#F3EFEA]"
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        {levelMode === "partial_pct" && (
          <div className="space-y-2 pt-1">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                {[75, 50, 25].map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setPartialPct(p)}
                    className={`tactile-btn px-2.5 py-1 rounded-md font-mono text-[11px] border cursor-pointer ${
                      partialPct === p
                        ? "bg-[#FF5C1B]/20 border-[#FF5C1B] text-[#FF8A5C]"
                        : "bg-[#181614] border-[#2E2A26] text-[#A8A095]"
                    }`}
                  >
                    {p}%
                  </button>
                ))}
              </div>
              <span className="font-mono text-xs text-[#F3EFEA] tabular-nums">
                {partialPct}% ({netRemaining.toFixed(0)}g)
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={partialPct}
              onChange={(e) => setPartialPct(Number(e.target.value))}
              className="w-full accent-[#FF5C1B] cursor-pointer"
            />
          </div>
        )}

        {levelMode === "exact_grams" && (
          <label className="block space-y-1 pt-1">
            <span className="text-[11px] text-[#A8A095]">
              Grammi netti residui (su {nominalNum.toFixed(0)}g nominali)
            </span>
            <input
              type="number"
              min={0}
              step={1}
              value={exactGrams}
              onChange={(e) => setExactGrams(e.target.value)}
              className="w-full rounded-lg bg-[#181614] border border-[#2E2A26] px-2.5 py-1.5 font-mono text-xs text-[#F3EFEA] tabular-nums"
            />
          </label>
        )}

        {levelMode === "scale_tare" && (
          <div className="space-y-2 pt-1">
            <div className="flex flex-wrap gap-1.5">
              {TARE_PRESETS.map((tp) => (
                <button
                  key={tp.id}
                  type="button"
                  onClick={() => {
                    setTarePreset(tp.id);
                    if (tp.id !== "custom") setTareGrams(String(tp.grams));
                  }}
                  className={`tactile-btn px-2 py-1 rounded-md text-[11px] border cursor-pointer ${
                    tarePreset === tp.id
                      ? "bg-[#5BC0EB]/15 border-[#5BC0EB] text-[#7AD0F2]"
                      : "bg-[#181614] border-[#2E2A26] text-[#A8A095]"
                  }`}
                >
                  {tp.label}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-[11px] text-[#A8A095]">Lordo bilancia (g)</span>
                <input
                  type="number"
                  min={0}
                  step={1}
                  value={grossGrams}
                  onChange={(e) => setGrossGrams(e.target.value)}
                  className="w-full rounded-lg bg-[#181614] border border-[#2E2A26] px-2.5 py-1.5 font-mono text-xs text-[#F3EFEA] tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-[#A8A095]">Tara rocchetto (g)</span>
                <input
                  type="number"
                  min={0}
                  step={1}
                  value={tareGrams}
                  onChange={(e) => {
                    setTarePreset("custom");
                    setTareGrams(e.target.value);
                  }}
                  className="w-full rounded-lg bg-[#181614] border border-[#2E2A26] px-2.5 py-1.5 font-mono text-xs text-[#F3EFEA] tabular-nums"
                />
              </label>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between pt-1 border-t border-[#2E2A26] text-[11px]">
          <span className="text-[#A8A095]">Filamento netto calcolato</span>
          <span className="font-mono font-semibold text-[#34D399] tabular-nums">
            {netRemaining.toFixed(1)}g
          </span>
        </div>
      </div>

      {/* Quota Split Mode */}
      <div className="space-y-2 rounded-xl border border-[#2E2A26] bg-[#0C0B0A] p-3">
        <span className="text-[#A8A095] block">Divisione quote sul residuo</span>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
          {(
            [
              { id: "split_50_50", label: "50 / 50" },
              { id: "all_mine", label: "100% Mia" },
              { id: "all_partner", label: `100% ${partnerName}` },
              { id: "custom", label: "Personalizzata" },
            ] as const
          ).map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setSplitMode(s.id)}
              className={`tactile-btn py-1.5 px-2 rounded-lg text-[11px] font-medium border cursor-pointer truncate ${
                splitMode === s.id
                  ? "bg-[#FF5C1B] border-[#FF5C1B] text-[#11100F] font-semibold"
                  : "bg-[#11100F] border-[#2E2A26] text-[#A8A095] hover:text-[#F3EFEA]"
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>

        {splitMode === "custom" && (
          <div className="grid grid-cols-2 gap-2 pt-1">
            <label className="space-y-1">
              <span className="text-[11px] text-[#A8A095]">Tua quota (g)</span>
              <input
                type="number"
                min={0}
                max={netRemaining}
                step={0.5}
                value={customMyGrams}
                onChange={(e) => setCustomMyGrams(e.target.value)}
                className="w-full rounded-lg bg-[#181614] border border-[#2E2A26] px-2.5 py-1.5 font-mono text-xs text-[#F3EFEA] tabular-nums"
              />
            </label>
            <div className="space-y-1">
              <span className="text-[11px] text-[#A8A095] block">Quota {partnerName} (g)</span>
              <div className="rounded-lg bg-[#181614] border border-[#2E2A26] px-2.5 py-1.5 font-mono text-xs text-[#5BC0EB] tabular-nums">
                {previewPartner.toFixed(1)}g
              </div>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between text-[11px] font-mono tabular-nums pt-1 border-t border-[#2E2A26]">
          <span className="text-[#FF8A5C]">Tu: {previewMine.toFixed(1)}g</span>
          <span className="text-[#5BC0EB]">
            {partnerName}: {previewPartner.toFixed(1)}g
          </span>
        </div>
      </div>
    </div>
  );

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={isNew ? "Nuova bobina condivisa" : "Gestione bobina"}
        tabIndex={-1}
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-[#2E2A26] bg-[#181614] p-4 space-y-3.5 text-xs focus:outline-none"
      >
        <div className="flex items-center justify-between gap-2">
          {isNew ? (
            <span className="inline-flex items-center gap-2 text-sm font-semibold text-[#F3EFEA]">
              <Plus className="w-4 h-4 text-[#FF5C1B]" />
              Nuova bobina condivisa
            </span>
          ) : (
            <div
              role="tablist"
              aria-label="Azioni bobina"
              className="inline-flex rounded-xl bg-[#0C0B0A] p-0.5 border border-[#2E2A26]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={tab === "calibrate"}
                onClick={() => setTab("calibrate")}
                className={`tactile-btn inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg font-medium cursor-pointer ${
                  tab === "calibrate"
                    ? "bg-[#FF5C1B] text-[#11100F] font-semibold"
                    : "text-[#A8A095] hover:text-[#F3EFEA]"
                }`}
              >
                <Scale className="w-3.5 h-3.5" /> Calibra peso
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "edit"}
                onClick={() => setTab("edit")}
                className={`tactile-btn inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg font-medium cursor-pointer ${
                  tab === "edit"
                    ? "bg-[#FF5C1B] text-[#11100F] font-semibold"
                    : "text-[#A8A095] hover:text-[#F3EFEA]"
                }`}
              >
                <Wrench className="w-3.5 h-3.5" /> Modifica
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "adjust"}
                onClick={() => setTab("adjust")}
                className={`tactile-btn inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg font-medium cursor-pointer ${
                  tab === "adjust"
                    ? "bg-[#FF5C1B] text-[#11100F] font-semibold"
                    : "text-[#A8A095] hover:text-[#F3EFEA]"
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" /> Rettifica +/-
              </button>
            </div>
          )}

          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="tactile-btn p-1.5 rounded-lg text-[#A8A095] hover:text-[#F3EFEA] disabled:opacity-50 cursor-pointer"
            aria-label="Chiudi"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {tab === "new" && (
          <form onSubmit={handleSubmitNew} className="space-y-3">
            <div className="grid grid-cols-2 gap-2.5">
              <label className="space-y-1">
                <span className="text-[#A8A095]">Nome bobina</span>
                <input
                  type="text"
                  required
                  placeholder="es. Anycubic PLA+ Nero"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-2 text-[#F3EFEA]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[#A8A095]">Materiale</span>
                <input
                  type="text"
                  required
                  value={material}
                  onChange={(e) => setMaterial(e.target.value)}
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-2 text-[#F3EFEA]"
                />
              </label>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <label className="space-y-1">
                <span className="text-[#A8A095]">Colore</span>
                <input
                  type="color"
                  value={colorHex}
                  onChange={(e) => setColorHex(e.target.value)}
                  className="w-full h-9 rounded-xl bg-[#0C0B0A] border border-[#2E2A26] p-0.5 cursor-pointer"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[#A8A095]">Posizione</span>
                <select
                  value={aceSlot}
                  onChange={(e) => setAceSlot(e.target.value)}
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-2 py-2 text-[#F3EFEA]"
                >
                  <option value="">In Scaffale</option>
                  <option value="1">ACE #1</option>
                  <option value="2">ACE #2</option>
                  <option value="3">ACE #3</option>
                  <option value="4">ACE #4</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[#A8A095]">Soglia avviso (g)</span>
                <input
                  type="number"
                  min={0}
                  value={lowThreshold}
                  onChange={(e) => setLowThreshold(e.target.value)}
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-2 font-mono text-[#F3EFEA] tabular-nums"
                />
              </label>
            </div>

            {renderWeightCalculator()}

            <button
              type="submit"
              disabled={busy}
              className="tactile-btn w-full py-2.5 rounded-xl bg-[#FF5C1B] hover:bg-[#E54D10] disabled:opacity-50 text-sm font-semibold text-[#11100F] cursor-pointer"
            >
              {busy ? "Salvataggio..." : "Aggiungi bobina condivisa"}
            </button>
          </form>
        )}

        {tab === "calibrate" && spool && (
          <form onSubmit={handleSubmitCalibrate} className="space-y-3">
            <div className="rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 flex items-center justify-between">
              <span className="font-semibold text-[#F3EFEA]">{spool.name}</span>
              <span className="font-mono text-[#A8A095]">{spool.material}</span>
            </div>

            {renderWeightCalculator()}

            <label className="block space-y-1">
              <span className="text-[#A8A095]">Nota calibrazione (cifrata E2EE)</span>
              <input
                type="text"
                placeholder="es. Pesata su bilancia prima di partire"
                value={calibrateNotes}
                onChange={(e) => setCalibrateNotes(e.target.value)}
                className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-2 text-[#F3EFEA]"
              />
            </label>

            <button
              type="submit"
              disabled={busy}
              className="tactile-btn w-full py-2.5 rounded-xl bg-[#FF5C1B] hover:bg-[#E54D10] disabled:opacity-50 text-sm font-semibold text-[#11100F] cursor-pointer"
            >
              {busy ? "Calibrazione..." : "Salva calibrazione e quote"}
            </button>
          </form>
        )}

        {tab === "edit" && spool && (
          <form onSubmit={handleSubmitEdit} className="space-y-3">
            <div className="grid grid-cols-2 gap-2.5">
              <label className="space-y-1">
                <span className="text-[#A8A095]">Nome bobina</span>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-2 text-[#F3EFEA]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[#A8A095]">Materiale</span>
                <input
                  type="text"
                  required
                  value={material}
                  onChange={(e) => setMaterial(e.target.value)}
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-2 text-[#F3EFEA]"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="space-y-1">
                <span className="text-[#A8A095]">Colore</span>
                <input
                  type="color"
                  value={colorHex}
                  onChange={(e) => setColorHex(e.target.value)}
                  className="w-full h-9 rounded-xl bg-[#0C0B0A] border border-[#2E2A26] p-0.5 cursor-pointer"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[#A8A095]">Formato nominale (g)</span>
                <input
                  type="number"
                  min={10}
                  step={10}
                  value={nominalGrams}
                  onChange={(e) => setNominalGrams(e.target.value)}
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-2 font-mono text-[#F3EFEA] tabular-nums"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="space-y-1">
                <span className="text-[#A8A095]">Slot ACE Pro</span>
                <select
                  value={aceSlot}
                  onChange={(e) => setAceSlot(e.target.value)}
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-2 text-[#F3EFEA]"
                >
                  <option value="">In Scaffale</option>
                  <option value="1">Slot 1 (T0)</option>
                  <option value="2">Slot 2 (T1)</option>
                  <option value="3">Slot 3 (T2)</option>
                  <option value="4">Slot 4 (T3)</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[#A8A095]">Soglia avviso (g)</span>
                <input
                  type="number"
                  min={0}
                  step={5}
                  value={lowThreshold}
                  onChange={(e) => setLowThreshold(e.target.value)}
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-2 font-mono text-[#F3EFEA] tabular-nums"
                />
              </label>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="tactile-btn w-full py-2.5 rounded-xl bg-[#FF5C1B] hover:bg-[#E54D10] disabled:opacity-50 text-sm font-semibold text-[#11100F] cursor-pointer"
            >
              {busy ? "Salvataggio..." : "Salva dettagli bobina"}
            </button>
          </form>
        )}

        {tab === "adjust" && spool && (
          <form onSubmit={handleSubmitAdjust} className="space-y-3">
            <div className="grid grid-cols-2 gap-2.5">
              <label className="space-y-1">
                <span className="text-[#A8A095]">Quota di</span>
                <select
                  value={adjustTarget}
                  onChange={(e) => setAdjustTarget(e.target.value)}
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-2 text-[#F3EFEA]"
                >
                  {spool.quotas.map((q) => (
                    <option key={q.user_id} value={q.user_id}>
                      {q.display_name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[#A8A095]">Grammi da scalare (+ o -)</span>
                <input
                  type="number"
                  step="0.5"
                  required
                  placeholder="es. 15 o -10"
                  value={adjustGrams}
                  onChange={(e) => setAdjustGrams(e.target.value)}
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-2 font-mono text-[#F3EFEA] tabular-nums"
                />
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-[#A8A095]">Nota (cifrata E2EE)</span>
              <input
                type="text"
                placeholder="es. Spurgo o correzione manuale"
                value={adjustNotes}
                onChange={(e) => setAdjustNotes(e.target.value)}
                className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-2 text-[#F3EFEA]"
              />
            </label>

            <button
              type="submit"
              disabled={busy}
              className="tactile-btn w-full py-2.5 rounded-xl bg-[#FF5C1B] hover:bg-[#E54D10] disabled:opacity-50 text-sm font-semibold text-[#11100F] cursor-pointer"
            >
              {busy ? "Salvataggio..." : "Registra rettifica cifrata"}
            </button>
          </form>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-[#F04438]/40 bg-[#F04438]/10 p-2.5 text-xs text-[#FCA5A5]"
          >
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
