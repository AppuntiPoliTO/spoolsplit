import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { AlertTriangle, Plus, Repeat, Scale, SlidersHorizontal, Wrench, X } from "lucide-react";
import type { BootstrapSnapshot, DecryptedLogEntry, GroupMemberRecord, Spool } from "../types";
import { api } from "../lib/tauri";
import { formatUserError } from "../lib/errors";
import {
  computeNetFilamentGrams,
  mapSplitModeToBackend,
  NOMINAL_PRESETS_G,
  round2,
  TARE_PRESETS,
  type InitialLevelMode,
  type QuotaSplitMode,
} from "../lib/spoolMath";

export type SpoolModalTab = "new" | "calibrate" | "edit" | "adjust" | "replace";

interface SpoolSetupModalProps {
  open: boolean;
  initialTab: SpoolModalTab;
  spool: Spool | null;
  initialAceSlot: number | null;
  members: GroupMemberRecord[];
  myUserId: string;
  defaultLowThreshold: number;
  logs?: DecryptedLogEntry[];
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
  logs = [],
  onUpdated,
  onClose,
}: SpoolSetupModalProps) {
  const isNew = spool === null;
  const [tab, setTab] = useState<SpoolModalTab>(isNew ? "new" : initialTab);

  // Metadata fields
  const [name, setName] = useState("");
  const [material, setMaterial] = useState("PLA+");
  const [colorHex, setColorHex] = useState("#0A84FF");
  const [aceSlot, setAceSlot] = useState<string>("1");
  const [lowThreshold, setLowThreshold] = useState<string>(String(defaultLowThreshold));
  const [costEur, setCostEur] = useState<string>("");

  // Weight & Split fields
  const [nominalGrams, setNominalGrams] = useState<string>("1000");
  const [levelMode, setLevelMode] = useState<InitialLevelMode>("new_100");
  const [partialPct, setPartialPct] = useState<number>(50);
  const [exactGrams, setExactGrams] = useState<string>("500");
  const [grossGrams, setGrossGrams] = useState<string>("700");
  const [tarePreset, setTarePreset] = useState<string>("anycubic_plastic");
  const [tareGrams, setTareGrams] = useState<string>("200");
  const [splitMode, setSplitMode] = useState<QuotaSplitMode>("split_50_50");
  const [customMyGrams, setCustomMyGrams] = useState<string>("500");
  const [replayLoggedPrints, setReplayLoggedPrints] = useState<boolean>(false);
  const [calibrateNotes, setCalibrateNotes] = useState<string>("");

  // Intuitive Manual Adjust fields (Scala vs Aggiungi)
  const [adjustDirection, setAdjustDirection] = useState<"deduct" | "add">("deduct");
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
    const focusTimer = setTimeout(() => dialogRef.current?.focus(), 0);
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      clearTimeout(focusTimer);
      window.removeEventListener("keydown", onKeyDown);
      previousFocusRef.current?.focus();
    };
  }, [open, busy, onClose]);

  const spoolId = spool?.id ?? null;

  const { loggedByUser, loggedTotal } = useMemo(() => {
    if (!spoolId || logs.length === 0) {
      return { loggedByUser: {} as Record<string, number>, loggedTotal: 0 };
    }
    const revertedIds = new Set<string>();
    for (const l of logs) {
      if (l.reverted_log_id) revertedIds.add(l.reverted_log_id);
    }
    const sums: Record<string, number> = {};
    let total = 0;
    for (const l of logs) {
      if (l.spool_id !== spoolId) continue;
      if (l.reverted_log_id || revertedIds.has(l.id)) continue;
      if (l.status !== "completed" && l.status !== "cancelled") continue;
      const deds = l.payload?.undo_deductions;
      if (deds && deds.length > 0) {
        for (const d of deds) {
          sums[d.user_id] = round2((sums[d.user_id] ?? 0) + d.grams);
          total = round2(total + d.grams);
        }
      } else if (Math.abs(l.grams_deducted) > 0.001 && l.payload) {
        const g = l.grams_deducted;
        const pid = members.find((m) => m.user_id !== l.user_id)?.user_id;
        if (l.payload.assignment === "split5050" && pid) {
          const half = round2(g / 2);
          const rest = round2(g - half);
          sums[l.user_id] = round2((sums[l.user_id] ?? 0) + half);
          sums[pid] = round2((sums[pid] ?? 0) + rest);
        } else if (l.payload.assignment === "partner_user" && pid) {
          sums[pid] = round2((sums[pid] ?? 0) + g);
        } else {
          sums[l.user_id] = round2((sums[l.user_id] ?? 0) + g);
        }
        total = round2(total + g);
      }
    }
    return { loggedByUser: sums, loggedTotal: total };
  }, [spoolId, logs, members]);

  useEffect(() => {
    if (!open) {
      setBusy(false);
      return;
    }
    setError(null);
    setBusy(false);
    if (spool && initialTab === "replace") {
      setTab("replace");
      setName("");
      setMaterial(spool.material);
      setColorHex(spool.color_hex);
      setAceSlot(spool.ace_slot !== null ? String(spool.ace_slot) : "");
      setLowThreshold(String(defaultLowThreshold));
      setCostEur(spool.cost_eur != null ? String(spool.cost_eur) : "");
      setNominalGrams("1000");
      setLevelMode("new_100");
      setPartialPct(100);
      setExactGrams("1000");
      setGrossGrams("1200");
      setTarePreset("anycubic_plastic");
      setTareGrams("200");
      setSplitMode("split_50_50");
      setCustomMyGrams("500");
    } else if (spool) {
      setTab(initialTab === "new" ? "calibrate" : initialTab);
      setName(spool.name);
      setMaterial(spool.material);
      setColorHex(spool.color_hex);
      setAceSlot(spool.ace_slot !== null ? String(spool.ace_slot) : "");
      setLowThreshold(String(spool.low_threshold_grams));
      setCostEur(spool.cost_eur != null ? String(spool.cost_eur) : "");
      const nom = spool.initial_total_grams || 1000;
      setNominalGrams(String(nom));
      const totalRem = spool.quotas.reduce((acc, q) => acc + q.remaining_grams, 0);
      const myRem = spool.quotas.find((q) => q.user_id === myUserId)?.remaining_grams ?? totalRem / 2;
      const partnerRem = partner
        ? spool.quotas.find((q) => q.user_id === partner.user_id)?.remaining_grams ?? 0
        : 0;
      const hasLogged = loggedTotal > 0.01;
      setReplayLoggedPrints(hasLogged);
      setLevelMode(hasLogged ? "new_100" : spool.needs_setup ? "partial_pct" : "exact_grams");
      setPartialPct(Math.max(0, Math.min(100, Math.round((totalRem / nom) * 100))));
      setExactGrams(String(round2(Math.max(0, hasLogged ? nom : totalRem))));
      setGrossGrams(String(round2(Math.max(0, totalRem) + 200)));
      if (partner && partnerRem <= 0.05 && myRem > 0.05) {
        setSplitMode("all_mine");
      } else if (partner && myRem <= 0.05 && partnerRem > 0.05) {
        setSplitMode("all_partner");
      } else if (!partner || Math.abs(myRem - partnerRem) <= 1.0) {
        setSplitMode("split_50_50");
      } else {
        setSplitMode("custom");
      }
      setCustomMyGrams(String(round2(Math.max(0, myRem))));
      setCalibrateNotes("");
      setAdjustDirection("deduct");
      setAdjustTarget(myUserId);
      setAdjustGrams("");
      setAdjustNotes("");
    } else {
      setTab("new");
      setName("");
      setMaterial("PLA+");
      setColorHex("#0A84FF");
      setAceSlot(initialAceSlot !== null ? String(initialAceSlot) : "1");
      setLowThreshold(String(defaultLowThreshold));
      setCostEur("");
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
  }, [open, spoolId, initialTab, initialAceSlot, defaultLowThreshold, myUserId]);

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

  if (!open) return null;

  const parsedCost = (() => {
    const t = costEur.trim().replace(",", ".");
    if (!t) return null;
    const n = Number(t);
    return Number.isFinite(n) && n >= 0 ? round2(n) : null;
  })();

  const nominalNum = Math.max(10, Number(nominalGrams) || 1000);
  const netRemaining = computeNetFilamentGrams({
    mode: levelMode,
    nominalGrams: nominalNum,
    percent: partialPct,
    exactGrams: exactGrams === "" ? 0 : Number(exactGrams),
    grossGrams: grossGrams === "" ? 0 : Number(grossGrams),
    tareGrams: tareGrams === "" ? 0 : Number(tareGrams),
  });
  const scaleUnderTare =
    levelMode === "scale_tare" &&
    grossGrams !== "" &&
    Number(grossGrams) > 0 &&
    Number(grossGrams) < Number(tareGrams || 0);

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
      const snap = await withTimeout(
        api.createSpool({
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
          costEur: parsedCost,
        }),
        20000,
        "Timeout salvataggio bobina (20s): controlla la connessione e riprova.",
      );
      onUpdated(snap);
      onClose();
    } catch (err) {
      setError(formatUserError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitReplace = async (e: FormEvent) => {
    e.preventDefault();
    if (!spool) return;
    setError(null);
    setBusy(true);
    try {
      const parsedThreshold = lowThreshold === "" ? 0 : Number(lowThreshold);
      const snap = await withTimeout(
        api.replaceAceSpool({
          oldSpoolId: spool.id,
          name: name.trim(),
          material: material.trim(),
          colorHex,
          initialTotalGrams: nominalNum,
          lowThresholdGrams: Number.isFinite(parsedThreshold) ? Math.max(0, parsedThreshold) : 50,
          myInitialGrams: splitMode === "custom" ? previewMine : null,
          actualRemainingGrams: netRemaining,
          splitMode: mapSplitModeToBackend(splitMode),
          costEur: parsedCost,
        }),
        20000,
        "Timeout sostituzione bobina (20s): controlla la connessione e riprova.",
      );
      onUpdated(snap);
      onClose();
    } catch (err) {
      setError(formatUserError(err));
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
      const snap = await withTimeout(
        api.calibrateSpool({
          spoolId: spool.id,
          nominalTotalGrams: nominalNum,
          actualRemainingGrams: netRemaining,
          splitMode: mapSplitModeToBackend(splitMode),
          customMyRemaining: splitMode === "custom" ? previewMine : null,
          notes: calibrateNotes.trim() || null,
          replayLoggedPrints,
        }),
        20000,
        "Timeout salvataggio calibrazione (20s): controlla la connessione e riprova.",
      );
      onUpdated(snap);
      onClose();
    } catch (err) {
      setError(formatUserError(err));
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
      const snap = await withTimeout(
        api.updateSpoolDetails({
          spoolId: spool.id,
          name: name.trim(),
          material: material.trim(),
          colorHex,
          initialTotalGrams: nominalNum,
          aceSlot: aceSlot === "" ? null : Number(aceSlot),
          lowThresholdGrams: Number.isFinite(parsedThreshold) ? Math.max(0, parsedThreshold) : 50,
          needsSetup: false,
          costEur: parsedCost,
        }),
        20000,
        "Timeout modifica bobina (20s): controlla la connessione e riprova.",
      );
      onUpdated(snap);
      onClose();
    } catch (err) {
      setError(formatUserError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitAdjust = async (e: FormEvent) => {
    e.preventDefault();
    if (!spool) return;
    const rawVal = Number(adjustGrams);
    if (!Number.isFinite(rawVal) || rawVal <= 0) {
      setError("Inserisci una quantità positiva in grammi (es. 15).");
      return;
    }
    const deltaDeduct = adjustDirection === "deduct" ? rawVal : -rawVal;
    setError(null);
    setBusy(true);
    try {
      const snap = await withTimeout(
        api.adjustSpoolManual({
          spoolId: spool.id,
          targetUserId: adjustTarget,
          gramsDeltaDeduct: deltaDeduct,
          notes:
            adjustNotes.trim() ||
            (adjustDirection === "deduct" ? "Rettifica: scarico manuale" : "Rettifica: aggiunta manuale"),
        }),
        20000,
        "Timeout rettifica bobina (20s): controlla la connessione e riprova.",
      );
      onUpdated(snap);
      onClose();
    } catch (err) {
      setError(formatUserError(err));
    } finally {
      setBusy(false);
    }
  };

  const targetQuotaBefore =
    spool?.quotas.find((q) => q.user_id === adjustTarget)?.remaining_grams ?? 0;
  const parsedAdjustAbs = Number(adjustGrams);
  const targetQuotaAfter =
    Number.isFinite(parsedAdjustAbs) && parsedAdjustAbs > 0
      ? round2(
          targetQuotaBefore +
            (adjustDirection === "deduct" ? -parsedAdjustAbs : parsedAdjustAbs),
        )
      : targetQuotaBefore;

  const renderWeightCalculator = () => (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <span className="text-xs font-medium" style={{ color: "var(--ink-2)" }}>
          Formato nominale bobina (g)
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {NOMINAL_PRESETS_G.map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => setNominalGrams(String(preset))}
              className="tactile-btn px-2.5 py-1 rounded-lg font-mono text-xs cursor-pointer"
              style={{
                backgroundColor:
                  Number(nominalGrams) === preset ? "var(--accent)" : "var(--surface-well)",
                color: Number(nominalGrams) === preset ? "var(--accent-fg)" : "var(--ink-1)",
              }}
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
            className="w-24 rounded-lg apple-well px-2.5 py-1 font-mono text-xs tabular-nums"
            aria-label="Formato nominale personalizzato"
          />
        </div>
      </div>

      <div className="space-y-2.5 rounded-xl apple-well p-3">
        <span className="text-xs font-medium block" style={{ color: "var(--ink-2)" }}>
          Livello iniziale reale
        </span>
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
              className="tactile-btn py-1.5 px-2 rounded-lg text-[11px] font-medium cursor-pointer"
              style={{
                backgroundColor: levelMode === m.id ? "var(--surface-card)" : "transparent",
                color: levelMode === m.id ? "var(--ink-1)" : "var(--ink-2)",
                boxShadow: levelMode === m.id ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
              }}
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
                    className="tactile-btn px-2.5 py-1 rounded-md font-mono text-[11px] cursor-pointer"
                    style={{
                      backgroundColor:
                        partialPct === p ? "var(--accent-soft)" : "var(--surface-card)",
                      color: partialPct === p ? "var(--accent)" : "var(--ink-2)",
                    }}
                  >
                    {p}%
                  </button>
                ))}
              </div>
              <span className="font-mono text-xs tabular-nums font-semibold">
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
              className="w-full cursor-pointer"
              style={{ accentColor: "var(--accent)" }}
            />
          </div>
        )}

        {levelMode === "exact_grams" && (
          <label className="block space-y-1 pt-1">
            <span className="text-[11px]" style={{ color: "var(--ink-2)" }}>
              Grammi netti residui (su {nominalNum.toFixed(0)}g nominali)
            </span>
            <input
              type="number"
              min={0}
              step={1}
              value={exactGrams}
              onChange={(e) => setExactGrams(e.target.value)}
              className="w-full rounded-lg apple-surface px-2.5 py-1.5 font-mono text-xs tabular-nums"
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
                  className="tactile-btn px-2 py-1 rounded-md text-[11px] cursor-pointer"
                  style={{
                    backgroundColor:
                      tarePreset === tp.id ? "var(--partner-soft)" : "var(--surface-card)",
                    color: tarePreset === tp.id ? "var(--partner)" : "var(--ink-2)",
                  }}
                >
                  {tp.label}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-[11px]" style={{ color: "var(--ink-2)" }}>
                  Lordo bilancia (g)
                </span>
                <input
                  type="number"
                  min={0}
                  step={1}
                  value={grossGrams}
                  onChange={(e) => setGrossGrams(e.target.value)}
                  className="w-full rounded-lg apple-surface px-2.5 py-1.5 font-mono text-xs tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px]" style={{ color: "var(--ink-2)" }}>
                  Tara rocchetto (g)
                </span>
                <input
                  type="number"
                  min={0}
                  step={1}
                  value={tareGrams}
                  onChange={(e) => {
                    setTarePreset("custom");
                    setTareGrams(e.target.value);
                  }}
                  className="w-full rounded-lg apple-surface px-2.5 py-1.5 font-mono text-xs tabular-nums"
                />
              </label>
            </div>
            {scaleUnderTare && (
              <p className="flex items-center gap-1.5 text-[11px]" style={{ color: "var(--warn)" }}>
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                Il peso lordo è inferiore alla tara: il filamento netto viene impostato a 0g.
              </p>
            )}
          </div>
        )}

        <div
          className="flex items-center justify-between pt-1.5 border-t text-[11px]"
          style={{ borderColor: "var(--hairline)" }}
        >
          <span style={{ color: "var(--ink-2)" }}>Filamento netto calcolato</span>
          <span className="font-mono font-semibold tabular-nums" style={{ color: "var(--ok)" }}>
            {netRemaining.toFixed(1)}g
          </span>
        </div>
      </div>

      {/* Quota Split Mode */}
      <div className="space-y-2 rounded-xl apple-well p-3">
        <span className="text-xs font-medium block" style={{ color: "var(--ink-2)" }}>
          Divisione quote sul residuo
        </span>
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
              className="tactile-btn py-1.5 px-2 rounded-lg text-[11px] font-medium cursor-pointer truncate"
              style={{
                backgroundColor: splitMode === s.id ? "var(--accent)" : "var(--surface-card)",
                color: splitMode === s.id ? "var(--accent-fg)" : "var(--ink-2)",
              }}
            >
              {s.label}
            </button>
          ))}
        </div>

        {splitMode === "custom" && (
          <div className="grid grid-cols-2 gap-2 pt-1">
            <label className="space-y-1">
              <span className="text-[11px]" style={{ color: "var(--ink-2)" }}>
                Tua quota (g)
              </span>
              <input
                type="number"
                min={0}
                max={netRemaining}
                step={0.5}
                value={customMyGrams}
                onChange={(e) => setCustomMyGrams(e.target.value)}
                className="w-full rounded-lg apple-surface px-2.5 py-1.5 font-mono text-xs tabular-nums"
              />
            </label>
            <div className="space-y-1">
              <span className="text-[11px] block" style={{ color: "var(--ink-2)" }}>
                Quota {partnerName} (g)
              </span>
              <div
                className="rounded-lg apple-surface px-2.5 py-1.5 font-mono text-xs tabular-nums font-medium"
                style={{ color: "var(--partner)" }}
              >
                {previewPartner.toFixed(1)}g
              </div>
            </div>
          </div>
        )}

        <div
          className="flex items-center justify-between text-[11px] font-mono tabular-nums pt-1.5 border-t"
          style={{ borderColor: "var(--hairline)" }}
        >
          <span style={{ color: "var(--accent)" }}>Tu: {previewMine.toFixed(1)}g</span>
          <span style={{ color: "var(--partner)" }}>
            {partnerName}: {previewPartner.toFixed(1)}g
          </span>
        </div>
      </div>
    </div>
  );

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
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
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl apple-sheet p-5 space-y-4 text-xs focus:outline-none"
      >
        <div className="flex items-center justify-between gap-2">
          {isNew ? (
            <span className="inline-flex items-center gap-2 text-[15px] font-semibold">
              <Plus className="w-4 h-4" style={{ color: "var(--accent)" }} />
              Nuova bobina condivisa
            </span>
          ) : tab === "replace" ? (
            <span className="inline-flex items-center gap-2 text-[15px] font-semibold">
              <Repeat className="w-4 h-4" style={{ color: "var(--accent)" }} />
              Sostituisci bobina in {spool?.ace_slot ? `ACE #${spool.ace_slot}` : "slot"}
            </span>
          ) : (
            <div
              role="tablist"
              aria-label="Azioni bobina"
              className="inline-flex rounded-xl apple-well p-0.5"
            >
              {(
                [
                  { id: "calibrate", label: "Calibra", icon: Scale },
                  { id: "edit", label: "Modifica", icon: Wrench },
                  { id: "adjust", label: "Rettifica", icon: SlidersHorizontal },
                ] as const
              ).map((t) => {
                const Icon = t.icon;
                const active = tab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setTab(t.id)}
                    className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[10px] font-medium cursor-pointer"
                    style={{
                      backgroundColor: active ? "var(--surface-card)" : "transparent",
                      color: active ? "var(--ink-1)" : "var(--ink-2)",
                      boxShadow: active ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
                    }}
                  >
                    <Icon className="w-3.5 h-3.5" /> {t.label}
                  </button>
                );
              })}
            </div>
          )}

          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="tactile-btn p-1.5 rounded-lg disabled:opacity-50 cursor-pointer"
            style={{ color: "var(--ink-2)" }}
            aria-label="Chiudi"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {(tab === "new" || tab === "replace") && (
          <form
            onSubmit={tab === "new" ? handleSubmitNew : handleSubmitReplace}
            className="space-y-3"
          >
            {tab === "replace" && spool && (
              <p className="rounded-xl apple-well px-3 py-2 text-[11px]" style={{ color: "var(--ink-2)" }}>
                <strong>{spool.name}</strong> verrà archiviata automaticamente e la nuova bobina verrà montata nello stesso slot.
              </p>
            )}

            <div className="grid grid-cols-2 gap-2.5">
              <label className="space-y-1">
                <span style={{ color: "var(--ink-2)" }}>Nome bobina</span>
                <input
                  type="text"
                  required
                  placeholder="es. Anycubic PLA+ Nero"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full rounded-xl apple-well px-3 py-2"
                />
              </label>
              <label className="space-y-1">
                <span style={{ color: "var(--ink-2)" }}>Materiale</span>
                <input
                  type="text"
                  required
                  value={material}
                  onChange={(e) => setMaterial(e.target.value)}
                  className="w-full rounded-xl apple-well px-3 py-2"
                />
              </label>
            </div>

            <div className={`grid ${tab === "new" ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3"} gap-2.5`}>
              <label className="space-y-1">
                <span style={{ color: "var(--ink-2)" }}>Colore</span>
                <input
                  type="color"
                  value={colorHex}
                  onChange={(e) => setColorHex(e.target.value)}
                  className="w-full h-9 rounded-xl apple-well p-0.5 cursor-pointer"
                />
              </label>
              {tab === "new" && (
                <label className="space-y-1">
                  <span style={{ color: "var(--ink-2)" }}>Posizione</span>
                  <select
                    value={aceSlot}
                    onChange={(e) => setAceSlot(e.target.value)}
                    className="w-full rounded-xl apple-well px-2.5 py-2"
                  >
                    <option value="">In Scaffale</option>
                    <option value="1">ACE #1</option>
                    <option value="2">ACE #2</option>
                    <option value="3">ACE #3</option>
                    <option value="4">ACE #4</option>
                  </select>
                </label>
              )}
              <label className="space-y-1">
                <span style={{ color: "var(--ink-2)" }}>Soglia (g)</span>
                <input
                  type="number"
                  min={0}
                  value={lowThreshold}
                  onChange={(e) => setLowThreshold(e.target.value)}
                  className="w-full rounded-xl apple-well px-2.5 py-2 font-mono tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span style={{ color: "var(--ink-2)" }}>Costo (€ opz.)</span>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  placeholder="es. 19.99"
                  value={costEur}
                  onChange={(e) => setCostEur(e.target.value)}
                  className="w-full rounded-xl apple-well px-2.5 py-2 font-mono tabular-nums"
                />
              </label>
            </div>

            {renderWeightCalculator()}

            <button
              type="submit"
              disabled={busy}
              className="tactile-btn w-full py-2.5 rounded-xl disabled:opacity-50 text-sm font-semibold cursor-pointer"
              style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
            >
              {busy
                ? "Salvataggio..."
                : tab === "replace"
                  ? "Archivia vecchia e monta nuova"
                  : "Aggiungi bobina condivisa"}
            </button>
          </form>
        )}

        {tab === "calibrate" && spool && (
          <form onSubmit={handleSubmitCalibrate} className="space-y-3">
            <div className="rounded-xl apple-well px-3 py-2 flex items-center justify-between">
              <span className="font-semibold">{spool.name}</span>
              <span className="font-mono" style={{ color: "var(--ink-2)" }}>
                {spool.material}
              </span>
            </div>

            {loggedTotal > 0.01 && (
              <div className="rounded-xl apple-well p-2.5 space-y-2">
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setReplayLoggedPrints(true)}
                    className="tactile-btn py-1.5 px-2 rounded-lg text-[11px] font-medium cursor-pointer"
                    style={{
                      backgroundColor: replayLoggedPrints ? "var(--accent)" : "var(--surface-card)",
                      color: replayLoggedPrints ? "var(--accent-fg)" : "var(--ink-2)",
                    }}
                  >
                    Peso iniziale (mantieni stampe)
                  </button>
                  <button
                    type="button"
                    onClick={() => setReplayLoggedPrints(false)}
                    className="tactile-btn py-1.5 px-2 rounded-lg text-[11px] font-medium cursor-pointer"
                    style={{
                      backgroundColor: !replayLoggedPrints ? "var(--accent)" : "var(--surface-card)",
                      color: !replayLoggedPrints ? "var(--accent-fg)" : "var(--ink-2)",
                    }}
                  >
                    Pesata attuale (bilancia ora)
                  </button>
                </div>

                {replayLoggedPrints && (
                  <div
                    className="rounded-lg px-2.5 py-2 space-y-1 text-[11px] tabular-nums"
                    style={{ backgroundColor: "var(--ok-soft)", color: "var(--ink-1)" }}
                  >
                    <div className="flex items-center justify-between">
                      <span style={{ color: "var(--ink-2)" }}>Stampe già loggate in Cronologia</span>
                      <span className="font-mono font-semibold" style={{ color: "var(--warn)" }}>
                        −{loggedTotal.toFixed(1)}g
                      </span>
                    </div>
                    <div className="flex items-center justify-between font-mono">
                      <span>
                        Tu: {round2(previewMine - (loggedByUser[myUserId] ?? 0)).toFixed(1)}g
                      </span>
                      {partner && (
                        <span>
                          {partnerName}:{" "}
                          {round2(previewPartner - (loggedByUser[partner.user_id] ?? 0)).toFixed(1)}g
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {renderWeightCalculator()}

            <label className="block space-y-1">
              <span style={{ color: "var(--ink-2)" }}>Nota calibrazione (cifrata E2EE)</span>
              <input
                type="text"
                placeholder="es. Pesata su bilancia prima di partire"
                value={calibrateNotes}
                onChange={(e) => setCalibrateNotes(e.target.value)}
                className="w-full rounded-xl apple-well px-3 py-2"
              />
            </label>

            <button
              type="submit"
              disabled={busy}
              className="tactile-btn w-full py-2.5 rounded-xl disabled:opacity-50 text-sm font-semibold cursor-pointer"
              style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
            >
              {busy ? "Calibrazione..." : "Salva calibrazione e quote"}
            </button>
          </form>
        )}

        {tab === "edit" && spool && (
          <form onSubmit={handleSubmitEdit} className="space-y-3">
            <div className="grid grid-cols-2 gap-2.5">
              <label className="space-y-1">
                <span style={{ color: "var(--ink-2)" }}>Nome bobina</span>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full rounded-xl apple-well px-3 py-2"
                />
              </label>
              <label className="space-y-1">
                <span style={{ color: "var(--ink-2)" }}>Materiale</span>
                <input
                  type="text"
                  required
                  value={material}
                  onChange={(e) => setMaterial(e.target.value)}
                  className="w-full rounded-xl apple-well px-3 py-2"
                />
              </label>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <label className="space-y-1">
                <span style={{ color: "var(--ink-2)" }}>Colore</span>
                <input
                  type="color"
                  value={colorHex}
                  onChange={(e) => setColorHex(e.target.value)}
                  className="w-full h-9 rounded-xl apple-well p-0.5 cursor-pointer"
                />
              </label>
              <label className="space-y-1">
                <span style={{ color: "var(--ink-2)" }}>Nominale (g)</span>
                <input
                  type="number"
                  min={10}
                  step={10}
                  value={nominalGrams}
                  onChange={(e) => setNominalGrams(e.target.value)}
                  className="w-full rounded-xl apple-well px-2.5 py-2 font-mono tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span style={{ color: "var(--ink-2)" }}>Costo (€ opz.)</span>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  placeholder="es. 19.99"
                  value={costEur}
                  onChange={(e) => setCostEur(e.target.value)}
                  className="w-full rounded-xl apple-well px-2.5 py-2 font-mono tabular-nums"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="space-y-1">
                <span style={{ color: "var(--ink-2)" }}>Slot ACE Pro</span>
                <select
                  value={aceSlot}
                  onChange={(e) => setAceSlot(e.target.value)}
                  className="w-full rounded-xl apple-well px-2.5 py-2"
                >
                  <option value="">In Scaffale</option>
                  <option value="1">Slot 1 (T0)</option>
                  <option value="2">Slot 2 (T1)</option>
                  <option value="3">Slot 3 (T2)</option>
                  <option value="4">Slot 4 (T3)</option>
                </select>
              </label>
              <label className="space-y-1">
                <span style={{ color: "var(--ink-2)" }}>Soglia avviso (g)</span>
                <input
                  type="number"
                  min={0}
                  step={5}
                  value={lowThreshold}
                  onChange={(e) => setLowThreshold(e.target.value)}
                  className="w-full rounded-xl apple-well px-2.5 py-2 font-mono tabular-nums"
                />
              </label>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="tactile-btn w-full py-2.5 rounded-xl disabled:opacity-50 text-sm font-semibold cursor-pointer"
              style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
            >
              {busy ? "Salvataggio..." : "Salva dettagli bobina"}
            </button>
          </form>
        )}

        {tab === "adjust" && spool && (
          <form onSubmit={handleSubmitAdjust} className="space-y-3">
            <div className="grid grid-cols-2 rounded-xl apple-well p-0.5">
              <button
                type="button"
                onClick={() => setAdjustDirection("deduct")}
                className="tactile-btn py-1.5 rounded-[10px] font-medium cursor-pointer"
                style={{
                  backgroundColor:
                    adjustDirection === "deduct" ? "var(--surface-card)" : "transparent",
                  color: adjustDirection === "deduct" ? "var(--danger)" : "var(--ink-2)",
                  boxShadow: adjustDirection === "deduct" ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
                }}
              >
                − Scala filamento usato
              </button>
              <button
                type="button"
                onClick={() => setAdjustDirection("add")}
                className="tactile-btn py-1.5 rounded-[10px] font-medium cursor-pointer"
                style={{
                  backgroundColor:
                    adjustDirection === "add" ? "var(--surface-card)" : "transparent",
                  color: adjustDirection === "add" ? "var(--ok)" : "var(--ink-2)",
                  boxShadow: adjustDirection === "add" ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
                }}
              >
                + Aggiungi / Ripristina
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="space-y-1">
                <span style={{ color: "var(--ink-2)" }}>Quota di</span>
                <select
                  value={adjustTarget}
                  onChange={(e) => setAdjustTarget(e.target.value)}
                  className="w-full rounded-xl apple-well px-2.5 py-2"
                >
                  {spool.quotas.map((q) => (
                    <option key={q.user_id} value={q.user_id}>
                      {q.display_name} ({q.remaining_grams.toFixed(1)}g)
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span style={{ color: "var(--ink-2)" }}>Quantità (g)</span>
                <input
                  type="number"
                  min={0.1}
                  step="0.5"
                  required
                  placeholder="es. 15"
                  value={adjustGrams}
                  onChange={(e) => setAdjustGrams(e.target.value)}
                  className="w-full rounded-xl apple-well px-2.5 py-2 font-mono tabular-nums"
                />
              </label>
            </div>

            <div className="rounded-xl apple-well px-3 py-2 flex items-center justify-between text-[11px] tabular-nums">
              <span style={{ color: "var(--ink-2)" }}>Anteprima quota</span>
              <span className="font-mono font-semibold">
                {targetQuotaBefore.toFixed(1)}g →{" "}
                <span
                  style={{
                    color: adjustDirection === "deduct" ? "var(--warn)" : "var(--ok)",
                  }}
                >
                  {targetQuotaAfter.toFixed(1)}g
                </span>
              </span>
            </div>

            <label className="block space-y-1">
              <span style={{ color: "var(--ink-2)" }}>Nota (cifrata E2EE)</span>
              <input
                type="text"
                placeholder="es. Spurgo o correzione manuale"
                value={adjustNotes}
                onChange={(e) => setAdjustNotes(e.target.value)}
                className="w-full rounded-xl apple-well px-3 py-2"
              />
            </label>

            <button
              type="submit"
              disabled={busy}
              className="tactile-btn w-full py-2.5 rounded-xl disabled:opacity-50 text-sm font-semibold cursor-pointer"
              style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
            >
              {busy ? "Salvataggio..." : "Registra rettifica cifrata"}
            </button>
          </form>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-xl border p-2.5 text-xs"
            style={{
              backgroundColor: "var(--danger-soft)",
              borderColor: "var(--danger)",
              color: "var(--danger)",
            }}
          >
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
