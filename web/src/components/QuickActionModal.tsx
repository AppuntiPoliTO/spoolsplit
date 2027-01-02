import { useEffect, useRef, useState, type FormEvent } from "react";
import { Plus, Scale, SlidersHorizontal, Wrench, X } from "lucide-react";
import type {
  EncryptedPrintLogRow,
  GroupMember,
  GroupRecord,
  PrintLogPayload,
  SpoolRow,
} from "../types";
import { supabase } from "../lib/supabase";
import {
  createKeyCanary,
  decryptLogPayload,
  deriveGroupKey,
  encryptLogPayload,
  verifyKeyCanary,
} from "../lib/crypto";
import { animateSheetEnter } from "../lib/motion";
import {
  computeNetFilamentGrams,
  computeQuotaSplit,
  NOMINAL_PRESETS_G,
  round2,
  TARE_PRESETS,
  type InitialLevelMode,
  type QuotaSplitMode,
} from "../lib/spoolMath";
import { formatUserError } from "../lib/errors";
import type { WebSpoolActionTab } from "./SpoolCard";

interface QuickActionModalProps {
  open: boolean;
  initialTab: WebSpoolActionTab;
  initialSpool: SpoolRow | null;
  initialAceSlot?: number | null;
  group: GroupRecord;
  members: GroupMember[];
  spools: SpoolRow[];
  logs: EncryptedPrintLogRow[];
  myUserId: string;
  groupKey: CryptoKey | null;
  onUnlockKey: (
    key: CryptoKey,
    rememberMode: "none" | "session" | "device",
  ) => Promise<void> | void;
  onClose: () => void;
  onDone: () => Promise<void>;
}

export function QuickActionModal({
  open,
  initialTab,
  initialSpool,
  initialAceSlot,
  group,
  members,
  spools,
  logs,
  myUserId,
  groupKey,
  onUnlockKey,
  onClose,
  onDone,
}: QuickActionModalProps) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const [tab, setTab] = useState<WebSpoolActionTab>(initialTab);

  // Metadata
  const [name, setName] = useState("");
  const [material, setMaterial] = useState("PLA+");
  const [colorHex, setColorHex] = useState("#FF5C1B");
  const [aceSlot, setAceSlot] = useState("1");
  const [lowThreshold, setLowThreshold] = useState("50");
  const [costEur, setCostEur] = useState("");

  // Weight & Split
  const [nominalGrams, setNominalGrams] = useState("1000");
  const [levelMode, setLevelMode] = useState<InitialLevelMode>("new_100");
  const [partialPct, setPartialPct] = useState<number>(50);
  const [exactGrams, setExactGrams] = useState("500");
  const [grossGrams, setGrossGrams] = useState("700");
  const [tarePreset, setTarePreset] = useState("anycubic_plastic");
  const [tareGrams, setTareGrams] = useState("200");
  const [splitMode, setSplitMode] = useState<QuotaSplitMode>("split_50_50");
  const [customMyGrams, setCustomMyGrams] = useState("500");
  const [calibrateNotes, setCalibrateNotes] = useState("");

  // Quick +/- adjust
  const [adjustSpoolId, setAdjustSpoolId] = useState<string>("");
  const [adjustUserId, setAdjustUserId] = useState<string>(myUserId);
  const [adjustDir, setAdjustDir] = useState<"deduct" | "add">("deduct");
  const [adjustGrams, setAdjustGrams] = useState("");
  const [adjustNotes, setAdjustNotes] = useState("");
  const [inlinePassphrase, setInlinePassphrase] = useState("");
  const [rememberOnDevice, setRememberOnDevice] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    const focusTimer = setTimeout(() => {
      sheetRef.current?.focus();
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

  const partner = members.find((m) => m.user_id !== myUserId);
  const partnerName = partner?.display_name ?? "Amico";

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setError(null);
    setInlinePassphrase("");
    setRememberOnDevice(false);

    if (initialSpool) {
      setName(initialSpool.name);
      setMaterial(initialSpool.material);
      setColorHex(initialSpool.color_hex);
      setAceSlot(initialSpool.ace_slot !== null ? String(initialSpool.ace_slot) : "");
      setLowThreshold(String(initialSpool.low_threshold_grams ?? 50));
      setCostEur(
        initialSpool.cost_eur != null && Number(initialSpool.cost_eur) > 0
          ? String(initialSpool.cost_eur)
          : "",
      );
      const nom = Number(initialSpool.initial_total_grams || 1000);
      setNominalGrams(String(nom));
      const totalRem = initialSpool.spool_quotas.reduce(
        (acc, q) => acc + Number(q.remaining_grams),
        0,
      );
      const myRem = Number(
        initialSpool.spool_quotas.find((q) => q.user_id === myUserId)?.remaining_grams ??
          totalRem / 2,
      );
      setLevelMode(initialSpool.needs_setup ? "partial_pct" : "exact_grams");
      setPartialPct(Math.max(0, Math.min(100, Math.round((totalRem / nom) * 100))));
      setExactGrams(String(round2(Math.max(0, totalRem))));
      setGrossGrams(String(round2(Math.max(0, totalRem) + 200)));
      setSplitMode("split_50_50");
      setCustomMyGrams(String(round2(Math.max(0, myRem))));
      setCalibrateNotes("");
      setAdjustSpoolId(initialSpool.id);
    } else {
      setName("");
      setMaterial("PLA+");
      setColorHex("#FF5C1B");
      setAceSlot(initialAceSlot ? String(initialAceSlot) : "1");
      setLowThreshold("50");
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
      setAdjustSpoolId(spools.find((s) => !s.archived)?.id ?? "");
    }
    setAdjustUserId(myUserId);
    setAdjustDir("deduct");
    setAdjustGrams("");
    setAdjustNotes("");
    animateSheetEnter(sheetRef.current);
  }, [open, initialTab, initialSpool, initialAceSlot, spools, myUserId]);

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

  const parsedCustomMine =
    customMyGrams === "" ? 0 : Number.isFinite(Number(customMyGrams)) ? Number(customMyGrams) : 0;

  const splitResult = computeQuotaSplit({
    nominalGrams: nominalNum,
    actualRemainingGrams: netRemaining,
    splitMode,
    customMyGrams: parsedCustomMine,
    myUserId,
    partnerUserId: partner?.user_id ?? null,
  });

  const previewMine = splitResult.quotas.find((q) => q.user_id === myUserId)?.remaining_grams ?? 0;
  const previewPartner = round2(Math.max(0, netRemaining - previewMine));

  const ensureUnlockedKey = async (): Promise<CryptoKey> => {
    if (groupKey) return groupKey;
    if (!inlinePassphrase.trim()) {
      throw new Error("Inserisci la passphrase condivisa per cifrare il log.");
    }
    const derived = await deriveGroupKey(inlinePassphrase, group.kdf_salt);
    if (group.key_canary && group.key_canary_nonce) {
      await verifyKeyCanary(derived, group.id, group.key_canary, group.key_canary_nonce);
    } else {
      if (logs.length > 0) {
        const sample = logs[0];
        try {
          await decryptLogPayload(
            derived,
            sample.encrypted_payload,
            sample.nonce,
            sample.group_id,
            sample.spool_id,
          );
        } catch {
          throw new Error(
            "Passphrase errata: impossibile decifrare i log esistenti del gruppo.",
          );
        }
      }
      const canary = await createKeyCanary(derived, group.id);
      const { error: canaryErr } = await supabase.rpc("set_group_key_canary", {
        p_group_id: group.id,
        p_canary: canary.ciphertextB64,
        p_nonce: canary.nonceB64,
      });
      if (canaryErr) {
        console.warn("Impossibile salvare canary gruppo:", canaryErr.message);
      }
    }
    await onUnlockKey(derived, rememberOnDevice ? "device" : "session");
    setInlinePassphrase("");
    return derived;
  };

  const handleCreateSpool = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const parsedThr = lowThreshold === "" ? 0 : Number(lowThreshold);
      const parsedCost =
        costEur.trim() === ""
          ? null
          : Number.isFinite(Number(costEur)) && Number(costEur) >= 0
            ? round2(Number(costEur))
            : null;
      const { error: rpcErr } = await supabase.rpc("create_spool_with_quotas", {
        p_group_id: group.id,
        p_name: name.trim(),
        p_material: material.trim(),
        p_color_hex: colorHex,
        p_initial_total_grams: nominalNum,
        p_ace_slot: aceSlot ? Number(aceSlot) : null,
        p_low_threshold_grams: Number.isFinite(parsedThr) ? Math.max(0, parsedThr) : 50,
        p_quotas: splitResult.quotas,
        p_ace_sku: null,
        p_source: "manual",
        p_needs_setup: false,
        p_partner_reserved_remaining: splitResult.partnerReservedRemaining,
        p_cost_eur: parsedCost,
      });

      if (rpcErr) throw new Error(rpcErr.message);

      await onDone();
      onClose();
    } catch (err) {
      setError(formatUserError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCalibrate = async (e: FormEvent) => {
    e.preventDefault();
    if (!initialSpool) return;
    setError(null);
    setBusy(true);
    try {
      const key = await ensureUnlockedKey();
      if (Math.abs(nominalNum - Number(initialSpool.initial_total_grams)) > 0.01) {
        const { error: detErr } = await supabase.rpc("update_spool_details", {
          p_spool_id: initialSpool.id,
          p_name: initialSpool.name,
          p_material: initialSpool.material,
          p_color_hex: initialSpool.color_hex,
          p_initial_total_grams: nominalNum,
          p_low_threshold_grams: Number(initialSpool.low_threshold_grams ?? 50),
          p_needs_setup: false,
        });
        if (detErr) throw new Error(detErr.message);
      }

      const payload: PrintLogPayload = {
        filename: "Calibrazione bobina",
        total_layers: 0,
        stopped_at_layer: null,
        slot_breakdown_grams: {},
        expected_grams: netRemaining,
        actual_grams: netRemaining,
        saved_grams: 0,
        assignment:
          splitMode === "all_mine"
            ? "self_user"
            : splitMode === "all_partner"
              ? "partner_user"
              : "split5050",
        stop_reason: "Setup / Calibrazione iniziale",
        notes:
          calibrateNotes.trim() ||
          `Calibrata a ${netRemaining.toFixed(1)}g residui su ${nominalNum.toFixed(0)}g`,
      };

      const { ciphertextB64, nonceB64 } = await encryptLogPayload(
        key,
        payload,
        group.id,
        initialSpool.id,
      );

      const { error: calErr } = await supabase.rpc("calibrate_spool_quotas", {
        p_spool_id: initialSpool.id,
        p_new_quotas: splitResult.quotas,
        p_partner_reserved_remaining: splitResult.partnerReservedRemaining,
        p_needs_setup: false,
        p_log_id: crypto.randomUUID(),
        p_encrypted_payload: ciphertextB64,
        p_nonce: nonceB64,
        p_preserve_initial: !initialSpool.needs_setup,
      });

      if (calErr) throw new Error(calErr.message);

      await onDone();
      onClose();
    } catch (err) {
      setError(formatUserError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleEditDetails = async (e: FormEvent) => {
    e.preventDefault();
    if (!initialSpool) return;
    setError(null);
    setBusy(true);
    try {
      const nextSlot = aceSlot ? Number(aceSlot) : null;
      if (nextSlot !== initialSpool.ace_slot) {
        const { error: moveErr } = await supabase.rpc("move_spool_slot", {
          p_spool_id: initialSpool.id,
          p_new_ace_slot: nextSlot,
        });
        if (moveErr) throw new Error(moveErr.message);
      }

      const parsedThr = lowThreshold === "" ? 0 : Number(lowThreshold);
      const parsedCost =
        costEur.trim() === ""
          ? null
          : Number.isFinite(Number(costEur)) && Number(costEur) >= 0
            ? round2(Number(costEur))
            : null;
      const { error: detErr } = await supabase.rpc("update_spool_details", {
        p_spool_id: initialSpool.id,
        p_name: name.trim(),
        p_material: material.trim(),
        p_color_hex: colorHex,
        p_initial_total_grams: nominalNum,
        p_low_threshold_grams: Number.isFinite(parsedThr) ? Math.max(0, parsedThr) : 50,
        p_needs_setup: false,
        p_cost_eur: parsedCost,
      });
      if (detErr) throw new Error(detErr.message);

      await onDone();
      onClose();
    } catch (err) {
      setError(formatUserError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAdjust = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const rawNum = Math.abs(Number(adjustGrams));
    if (!Number.isFinite(rawNum) || rawNum <= 0) {
      setError("Inserisci una quantità positiva in grammi (es. 15).");
      return;
    }
    const grams = adjustDir === "add" ? -round2(rawNum) : round2(rawNum);
    if (!adjustSpoolId) {
      setError("Seleziona una bobina.");
      return;
    }

    setBusy(true);
    try {
      const key = await ensureUnlockedKey();

      const payload: PrintLogPayload = {
        filename: adjustDir === "add" ? "Aggiunta manuale filamento" : "Rettifica manuale",
        total_layers: 0,
        stopped_at_layer: null,
        slot_breakdown_grams: {},
        expected_grams: grams,
        actual_grams: grams,
        saved_grams: 0,
        assignment: adjustUserId === myUserId ? "self_user" : "partner_user",
        stop_reason: "Rettifica rapida da web",
        notes: adjustNotes.trim(),
        undo_deductions: [{ user_id: adjustUserId, grams }],
      };

      const { ciphertextB64, nonceB64 } = await encryptLogPayload(
        key,
        payload,
        group.id,
        adjustSpoolId,
      );

      const { error: rpcErr } = await supabase.rpc("record_print_usage", {
        p_log_id: crypto.randomUUID(),
        p_group_id: group.id,
        p_spool_id: adjustSpoolId,
        p_status: "manual_adjustment",
        p_grams_deducted: grams,
        p_encrypted_payload: ciphertextB64,
        p_nonce: nonceB64,
        p_deductions: [{ user_id: adjustUserId, grams }],
        p_cloud_project_id: null,
      });

      if (rpcErr) throw new Error(rpcErr.message);

      await onDone();
      onClose();
    } catch (err) {
      setError(formatUserError(err));
    } finally {
      setBusy(false);
    }
  };

  const grossNum = grossGrams === "" ? 0 : Number(grossGrams);
  const tareNum = tareGrams === "" ? 0 : Number(tareGrams);
  const grossBelowTare = levelMode === "scale_tare" && grossNum > 0 && grossNum < tareNum;

  const adjustSpool = spools.find((s) => s.id === adjustSpoolId);
  const adjustCurrentQuota = Number(
    adjustSpool?.spool_quotas.find((q) => q.user_id === adjustUserId)?.remaining_grams ?? 0,
  );
  const adjustMagnitude = Number.isFinite(Number(adjustGrams))
    ? Math.max(0, Math.abs(Number(adjustGrams)))
    : 0;
  const adjustAfterQuota =
    adjustDir === "add"
      ? round2(adjustCurrentQuota + adjustMagnitude)
      : round2(adjustCurrentQuota - adjustMagnitude);

  const renderWeightCalculator = () => (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <span className="text-[var(--ink-2)] block">Formato nominale bobina (g)</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {NOMINAL_PRESETS_G.map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => setNominalGrams(String(preset))}
              className={`tactile-btn px-2.5 py-1 rounded-lg text-xs border cursor-pointer tabular-nums ${
                Number(nominalGrams) === preset
                  ? "bg-[var(--accent)] border-transparent text-[var(--accent-fg)] font-semibold"
                  : "bg-[var(--surface-well)] border-[var(--hairline)] text-[var(--ink-1)]"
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
            className="w-24 rounded-lg bg-[var(--surface-well)] border border-[var(--hairline)] px-2.5 py-1 text-xs text-[var(--ink-1)] tabular-nums"
            aria-label="Formato nominale personalizzato"
          />
        </div>
      </div>

      <div className="apple-well space-y-2 rounded-xl p-3">
        <span className="text-[var(--ink-2)] block">Livello iniziale reale</span>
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
                  ? "bg-[var(--surface-card)] border-[var(--accent)] text-[var(--ink-1)] font-semibold"
                  : "bg-[var(--surface-card)]/60 border-[var(--hairline)] text-[var(--ink-2)]"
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
                    className={`tactile-btn px-2.5 py-1 rounded-md text-[11px] border cursor-pointer tabular-nums ${
                      partialPct === p
                        ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)] font-semibold"
                        : "bg-[var(--surface-card)] border-[var(--hairline)] text-[var(--ink-2)]"
                    }`}
                  >
                    {p}%
                  </button>
                ))}
              </div>
              <span className="text-xs text-[var(--ink-1)] font-medium tabular-nums">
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
              className="w-full accent-[var(--accent)] cursor-pointer"
            />
          </div>
        )}

        {levelMode === "exact_grams" && (
          <label className="block space-y-1 pt-1">
            <span className="text-[11px] text-[var(--ink-2)]">
              Grammi netti residui (su {nominalNum.toFixed(0)}g nominali)
            </span>
            <input
              type="number"
              min={0}
              step={1}
              value={exactGrams}
              onChange={(e) => setExactGrams(e.target.value)}
              className="w-full rounded-lg bg-[var(--surface-card)] border border-[var(--hairline)] px-2.5 py-1.5 text-xs text-[var(--ink-1)] tabular-nums"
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
                      ? "bg-[var(--partner-soft)] border-[var(--partner)] text-[var(--partner)] font-semibold"
                      : "bg-[var(--surface-card)] border-[var(--hairline)] text-[var(--ink-2)]"
                  }`}
                >
                  {tp.label}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--ink-2)]">Lordo bilancia (g)</span>
                <input
                  type="number"
                  min={0}
                  step={1}
                  value={grossGrams}
                  onChange={(e) => setGrossGrams(e.target.value)}
                  className="w-full rounded-lg bg-[var(--surface-card)] border border-[var(--hairline)] px-2.5 py-1.5 text-xs text-[var(--ink-1)] tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--ink-2)]">Tara rocchetto (g)</span>
                <input
                  type="number"
                  min={0}
                  step={1}
                  value={tareGrams}
                  onChange={(e) => {
                    setTarePreset("custom");
                    setTareGrams(e.target.value);
                  }}
                  className="w-full rounded-lg bg-[var(--surface-card)] border border-[var(--hairline)] px-2.5 py-1.5 text-xs text-[var(--ink-1)] tabular-nums"
                />
              </label>
            </div>
            {grossBelowTare && (
              <p className="text-[11px] text-[var(--warn)]">
                Il peso lordo è inferiore alla tara impostata ({tareNum}g): verifica il peso.
              </p>
            )}
          </div>
        )}

        <div className="flex items-center justify-between pt-1 border-t border-[var(--hairline)] text-[11px]">
          <span className="text-[var(--ink-2)]">Filamento netto calcolato</span>
          <span className="font-semibold text-[var(--ok)] tabular-nums">
            {netRemaining.toFixed(1)}g
          </span>
        </div>
      </div>

      <div className="apple-well space-y-2 rounded-xl p-3">
        <span className="text-[var(--ink-2)] block">Divisione quote sul residuo</span>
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
                  ? "bg-[var(--accent)] border-transparent text-[var(--accent-fg)] font-semibold"
                  : "bg-[var(--surface-card)] border-[var(--hairline)] text-[var(--ink-2)]"
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>

        {splitMode === "custom" && (
          <div className="grid grid-cols-2 gap-2 pt-1">
            <label className="space-y-1">
              <span className="text-[11px] text-[var(--ink-2)]">Tua quota (g)</span>
              <input
                type="number"
                min={0}
                max={netRemaining}
                step={0.5}
                value={customMyGrams}
                onChange={(e) => setCustomMyGrams(e.target.value)}
                className="w-full rounded-lg bg-[var(--surface-card)] border border-[var(--hairline)] px-2.5 py-1.5 text-xs text-[var(--ink-1)] tabular-nums"
              />
            </label>
            <div className="space-y-1">
              <span className="text-[11px] text-[var(--ink-2)] block">Quota {partnerName} (g)</span>
              <div className="rounded-lg bg-[var(--surface-card)] border border-[var(--hairline)] px-2.5 py-1.5 text-xs text-[var(--partner)] tabular-nums font-medium">
                {previewPartner.toFixed(1)}g
              </div>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between text-[11px] tabular-nums pt-1 border-t border-[var(--hairline)] font-medium">
          <span className="text-[var(--accent)]">Tu: {previewMine.toFixed(1)}g</span>
          <span className="text-[var(--partner)]">
            {partnerName}: {previewPartner.toFixed(1)}g
          </span>
        </div>
      </div>
    </div>
  );

  const renderInlineUnlock = () =>
    !groupKey && (
      <div className="apple-well space-y-2 rounded-xl p-3">
        <label className="block space-y-1">
          <span className="text-[var(--ink-2)]">
            Passphrase condivisa (per cifrare il log E2EE)
          </span>
          <input
            type="password"
            required
            value={inlinePassphrase}
            onChange={(e) => setInlinePassphrase(e.target.value)}
            placeholder="Passphrase del gruppo"
            className="w-full rounded-xl bg-[var(--surface-card)] border border-[var(--hairline)] px-2.5 py-2 text-[var(--ink-1)]"
          />
        </label>
        <label className="flex items-center gap-2 text-[11px] text-[var(--ink-2)] cursor-pointer">
          <input
            type="checkbox"
            checked={rememberOnDevice}
            onChange={(e) => setRememberOnDevice(e.target.checked)}
            className="accent-[var(--accent)]"
          />
          Ricorda chiave sblocco su questo dispositivo
        </label>
      </div>
    );

  const isEditingExisting = initialSpool !== null && tab !== "new_spool";

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-label={isEditingExisting ? "Gestione bobina" : "Nuova bobina o rettifica"}
        tabIndex={-1}
        className="apple-sheet w-full sm:max-w-lg max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl p-4 space-y-3.5 pb-safe focus:outline-none"
      >
        <div className="flex items-center justify-between gap-2">
          <div
            role="tablist"
            aria-label="Azioni bobina"
            className="inline-flex flex-wrap rounded-xl bg-[var(--surface-well)] p-0.5 border border-[var(--hairline)]"
          >
            {isEditingExisting ? (
              <>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "calibrate"}
                  onClick={() => setTab("calibrate")}
                  className={`tactile-btn inline-flex items-center gap-1 px-2.5 min-h-[44px] sm:min-h-0 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                    tab === "calibrate"
                      ? "bg-[var(--surface-card)] text-[var(--ink-1)] shadow-xs border border-[var(--hairline)] font-semibold"
                      : "text-[var(--ink-2)] border border-transparent"
                  }`}
                >
                  <Scale className="w-3.5 h-3.5" /> Calibra
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "edit"}
                  onClick={() => setTab("edit")}
                  className={`tactile-btn inline-flex items-center gap-1 px-2.5 min-h-[44px] sm:min-h-0 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                    tab === "edit"
                      ? "bg-[var(--surface-card)] text-[var(--ink-1)] shadow-xs border border-[var(--hairline)] font-semibold"
                      : "text-[var(--ink-2)] border border-transparent"
                  }`}
                >
                  <Wrench className="w-3.5 h-3.5" /> Modifica
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "adjust"}
                  onClick={() => setTab("adjust")}
                  className={`tactile-btn inline-flex items-center gap-1 px-2.5 min-h-[44px] sm:min-h-0 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                    tab === "adjust"
                      ? "bg-[var(--surface-card)] text-[var(--ink-1)] shadow-xs border border-[var(--hairline)] font-semibold"
                      : "text-[var(--ink-2)] border border-transparent"
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" /> Rettifica
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "new_spool"}
                  onClick={() => setTab("new_spool")}
                  className={`tactile-btn inline-flex items-center gap-1.5 px-3 min-h-[44px] sm:min-h-0 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                    tab === "new_spool"
                      ? "bg-[var(--surface-card)] text-[var(--ink-1)] shadow-xs border border-[var(--hairline)] font-semibold"
                      : "text-[var(--ink-2)] border border-transparent"
                  }`}
                >
                  <Plus className="w-3.5 h-3.5" /> Nuova bobina
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "adjust"}
                  onClick={() => setTab("adjust")}
                  className={`tactile-btn inline-flex items-center gap-1.5 px-3 min-h-[44px] sm:min-h-0 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                    tab === "adjust"
                      ? "bg-[var(--surface-card)] text-[var(--ink-1)] shadow-xs border border-[var(--hairline)] font-semibold"
                      : "text-[var(--ink-2)] border border-transparent"
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" /> Rettifica grammi
                </button>
              </>
            )}
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="tactile-btn min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center p-1.5 rounded-lg text-[var(--ink-2)] hover:text-[var(--ink-1)] disabled:opacity-50 cursor-pointer"
            aria-label="Chiudi"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {tab === "new_spool" && (
          <form onSubmit={handleCreateSpool} className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2.5">
              <label className="space-y-1">
                <span className="text-[var(--ink-2)]">Nome bobina</span>
                <input
                  type="text"
                  required
                  placeholder="es. PLA+ Verde"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] px-2.5 py-2 text-[var(--ink-1)]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--ink-2)]">Materiale</span>
                <input
                  type="text"
                  required
                  value={material}
                  onChange={(e) => setMaterial(e.target.value)}
                  className="w-full rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] px-2.5 py-2 text-[var(--ink-1)]"
                />
              </label>
            </div>

            <div className="grid grid-cols-4 gap-2">
              <label className="space-y-1">
                <span className="text-[var(--ink-2)]">Colore</span>
                <input
                  type="color"
                  value={colorHex}
                  onChange={(e) => setColorHex(e.target.value)}
                  className="w-full h-9 rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] p-0.5 cursor-pointer"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--ink-2)]">ACE Pro</span>
                <select
                  value={aceSlot}
                  onChange={(e) => setAceSlot(e.target.value)}
                  className="w-full rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] px-2 py-2 text-[var(--ink-1)]"
                >
                  <option value="">Scaffale</option>
                  <option value="1">ACE #1</option>
                  <option value="2">ACE #2</option>
                  <option value="3">ACE #3</option>
                  <option value="4">ACE #4</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[var(--ink-2)]">Avviso (g)</span>
                <input
                  type="number"
                  min={0}
                  value={lowThreshold}
                  onChange={(e) => setLowThreshold(e.target.value)}
                  className="w-full rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] px-2.5 py-2 text-[var(--ink-1)] tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--ink-2)]">Costo (€)</span>
                <input
                  type="number"
                  min={0}
                  step={0.01}
                  placeholder="es. 19.99"
                  value={costEur}
                  onChange={(e) => setCostEur(e.target.value)}
                  className="w-full rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] px-2.5 py-2 text-[var(--ink-1)] tabular-nums"
                />
              </label>
            </div>

            {renderWeightCalculator()}

            <button
              type="submit"
              disabled={busy}
              className="tactile-btn w-full py-2.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-sm font-semibold text-[var(--accent-fg)] cursor-pointer"
            >
              {busy ? "Creazione..." : "Crea bobina condivisa"}
            </button>
          </form>
        )}

        {tab === "calibrate" && initialSpool && (
          <form onSubmit={handleCalibrate} className="space-y-3 text-xs">
            <div className="apple-well rounded-xl px-3 py-2 flex items-center justify-between">
              <span className="font-semibold text-[var(--ink-1)]">{initialSpool.name}</span>
              <span className="text-[var(--ink-2)]">{initialSpool.material}</span>
            </div>

            {renderWeightCalculator()}

            <label className="block space-y-1">
              <span className="text-[var(--ink-2)]">Nota calibrazione (cifrata E2EE)</span>
              <input
                type="text"
                placeholder="es. Pesata bilancia iniziale"
                value={calibrateNotes}
                onChange={(e) => setCalibrateNotes(e.target.value)}
                className="w-full rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] px-2.5 py-2 text-[var(--ink-1)]"
              />
            </label>

            {renderInlineUnlock()}

            <button
              type="submit"
              disabled={busy}
              className="tactile-btn w-full py-2.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-sm font-semibold text-[var(--accent-fg)] cursor-pointer"
            >
              {busy ? "Calibrazione..." : "Salva calibrazione e quote"}
            </button>
          </form>
        )}

        {tab === "edit" && initialSpool && (
          <form onSubmit={handleEditDetails} className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2.5">
              <label className="space-y-1">
                <span className="text-[var(--ink-2)]">Nome bobina</span>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] px-2.5 py-2 text-[var(--ink-1)]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--ink-2)]">Materiale</span>
                <input
                  type="text"
                  required
                  value={material}
                  onChange={(e) => setMaterial(e.target.value)}
                  className="w-full rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] px-2.5 py-2 text-[var(--ink-1)]"
                />
              </label>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <label className="space-y-1">
                <span className="text-[var(--ink-2)]">Colore</span>
                <input
                  type="color"
                  value={colorHex}
                  onChange={(e) => setColorHex(e.target.value)}
                  className="w-full h-9 rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] p-0.5 cursor-pointer"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--ink-2)]">Nominale (g)</span>
                <input
                  type="number"
                  min={10}
                  step={10}
                  value={nominalGrams}
                  onChange={(e) => setNominalGrams(e.target.value)}
                  className="w-full rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] px-2.5 py-2 text-[var(--ink-1)] tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--ink-2)]">Costo (€)</span>
                <input
                  type="number"
                  min={0}
                  step={0.01}
                  placeholder="opz."
                  value={costEur}
                  onChange={(e) => setCostEur(e.target.value)}
                  className="w-full rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] px-2.5 py-2 text-[var(--ink-1)] tabular-nums"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="space-y-1">
                <span className="text-[var(--ink-2)]">Posizione ACE Pro</span>
                <select
                  value={aceSlot}
                  onChange={(e) => setAceSlot(e.target.value)}
                  className="w-full rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] px-2.5 py-2 text-[var(--ink-1)]"
                >
                  <option value="">In Scaffale</option>
                  <option value="1">ACE #1</option>
                  <option value="2">ACE #2</option>
                  <option value="3">ACE #3</option>
                  <option value="4">ACE #4</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[var(--ink-2)]">Soglia avviso (g)</span>
                <input
                  type="number"
                  min={0}
                  step={5}
                  value={lowThreshold}
                  onChange={(e) => setLowThreshold(e.target.value)}
                  className="w-full rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] px-2.5 py-2 text-[var(--ink-1)] tabular-nums"
                />
              </label>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="tactile-btn w-full py-2.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-sm font-semibold text-[var(--accent-fg)] cursor-pointer"
            >
              {busy ? "Salvataggio..." : "Salva dettagli bobina"}
            </button>
          </form>
        )}

        {tab === "adjust" && (
          <form onSubmit={handleAdjust} className="space-y-3 text-xs">
            <label className="block space-y-1">
              <span className="text-[var(--ink-2)]">Bobina</span>
              <select
                value={adjustSpoolId}
                onChange={(e) => setAdjustSpoolId(e.target.value)}
                className="w-full rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] px-2.5 py-2 text-[var(--ink-1)]"
              >
                {spools
                  .filter((s) => !s.archived)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.material})
                    </option>
                  ))}
              </select>
            </label>

            <div className="grid grid-cols-2 rounded-xl bg-[var(--surface-well)] p-0.5 border border-[var(--hairline)]">
              <button
                type="button"
                onClick={() => setAdjustDir("deduct")}
                className={`tactile-btn py-1.5 rounded-lg font-medium cursor-pointer ${
                  adjustDir === "deduct"
                    ? "bg-[var(--surface-card)] text-[var(--danger)] shadow-xs border border-[var(--hairline)] font-semibold"
                    : "text-[var(--ink-2)] border border-transparent"
                }`}
              >
                − Scala (consumo)
              </button>
              <button
                type="button"
                onClick={() => setAdjustDir("add")}
                className={`tactile-btn py-1.5 rounded-lg font-medium cursor-pointer ${
                  adjustDir === "add"
                    ? "bg-[var(--surface-card)] text-[var(--ok)] shadow-xs border border-[var(--hairline)] font-semibold"
                    : "text-[var(--ink-2)] border border-transparent"
                }`}
              >
                + Aggiungi (credito)
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="space-y-1">
                <span className="text-[var(--ink-2)]">Quota di</span>
                <select
                  value={adjustUserId}
                  onChange={(e) => setAdjustUserId(e.target.value)}
                  className="w-full rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] px-2.5 py-2 text-[var(--ink-1)]"
                >
                  {members.map((m) => (
                    <option key={m.user_id} value={m.user_id}>
                      {m.display_name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-[var(--ink-2)]">
                  {adjustDir === "add" ? "Grammi da aggiungere" : "Grammi da scalare"}
                </span>
                <input
                  type="number"
                  min={0.1}
                  step="0.5"
                  required
                  placeholder="es. 15"
                  value={adjustGrams}
                  onChange={(e) => setAdjustGrams(e.target.value)}
                  className="w-full rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] px-2.5 py-2 text-[var(--ink-1)] tabular-nums"
                />
              </label>
            </div>

            <div className="apple-well rounded-xl px-3 py-2 flex items-center justify-between text-[11px] tabular-nums">
              <span className="text-[var(--ink-2)]">Anteprima quota</span>
              <span className="font-semibold text-[var(--ink-1)]">
                {adjustCurrentQuota.toFixed(1)}g →{" "}
                <span
                  className={
                    adjustAfterQuota < 0 ? "text-[var(--danger)]" : "text-[var(--ok)]"
                  }
                >
                  {adjustAfterQuota.toFixed(1)}g
                </span>
              </span>
            </div>

            <label className="block space-y-1">
              <span className="text-[var(--ink-2)]">Nota (cifrata E2EE)</span>
              <input
                type="text"
                placeholder="es. Pesata bilancia / scarto spurgo"
                value={adjustNotes}
                onChange={(e) => setAdjustNotes(e.target.value)}
                className="w-full rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] px-2.5 py-2 text-[var(--ink-1)]"
              />
            </label>

            {renderInlineUnlock()}

            <button
              type="submit"
              disabled={busy}
              className="tactile-btn w-full py-2.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-sm font-semibold text-[var(--accent-fg)] cursor-pointer"
            >
              {busy ? "Salvataggio..." : "Registra rettifica cifrata"}
            </button>
          </form>
        )}

        {error && (
          <p
            role="alert"
            className="rounded-xl bg-[var(--danger-soft)] p-2.5 text-xs text-[var(--danger)]"
          >
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
