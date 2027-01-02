import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Archive,
  ArrowUpFromLine,
  CheckCircle2,
  PackageOpen,
  Repeat,
  Scale,
  SlidersHorizontal,
} from "lucide-react";
import type { Spool } from "../types";
import { animateScaleX } from "../lib/motion";
import { AnimatedGrams } from "./AnimatedGrams";
import { SpoolDial } from "./SpoolDial";
import type { SpoolModalTab } from "./SpoolSetupModal";

interface SpoolCardProps {
  spool: Spool;
  myUserId: string;
  isPrintingSlot?: boolean;
  onOpenModal: (spool: Spool, tab: SpoolModalTab) => void;
  onQuickConfirmNew: (spool: Spool) => Promise<void>;
  onMountSlot: (spoolId: string, aceSlot: number | null) => Promise<void>;
  onArchive: (spoolId: string, archived: boolean) => Promise<void>;
}

export function SpoolCard({
  spool,
  myUserId,
  isPrintingSlot = false,
  onOpenModal,
  onQuickConfirmNew,
  onMountSlot,
  onArchive,
}: SpoolCardProps) {
  const myBarRef = useRef<HTMLDivElement>(null);
  const partnerBarRef = useRef<HTMLDivElement>(null);

  const [confirmArchive, setConfirmArchive] = useState(false);
  const [mountTarget, setMountTarget] = useState<string>(String(spool.last_ace_slot ?? 1));
  const [busy, setBusy] = useState(false);

  const myQuota = spool.quotas.find((q) => q.user_id === myUserId);
  const partnerQuota = spool.quotas.find((q) => q.user_id !== myUserId);
  const totalRemaining = spool.quotas.reduce((acc, q) => acc + q.remaining_grams, 0);

  const myPct =
    myQuota && myQuota.initial_grams > 0
      ? Math.max(0, Math.min(100, (myQuota.remaining_grams / myQuota.initial_grams) * 100))
      : 0;
  const partnerPct =
    partnerQuota && partnerQuota.initial_grams > 0
      ? Math.max(0, Math.min(100, (partnerQuota.remaining_grams / partnerQuota.initial_grams) * 100))
      : 0;
  const totalPct =
    spool.initial_total_grams > 0
      ? Math.max(0, Math.min(100, (totalRemaining / spool.initial_total_grams) * 100))
      : 0;

  const isLow = myQuota ? myQuota.remaining_grams <= spool.low_threshold_grams : false;
  const isNearLow =
    !isLow && myQuota ? myQuota.remaining_grams <= spool.low_threshold_grams * 1.6 : false;
  const myHasDebt = myQuota ? myQuota.remaining_grams < -0.01 : false;
  const partnerHasDebt = partnerQuota ? partnerQuota.remaining_grams < -0.01 : false;

  useEffect(() => {
    animateScaleX(myBarRef.current, myPct);
    animateScaleX(partnerBarRef.current, partnerPct);
  }, [myPct, partnerPct]);

  useEffect(() => {
    if (!confirmArchive) return;
    const t = setTimeout(() => setConfirmArchive(false), 3000);
    return () => clearTimeout(t);
  }, [confirmArchive]);

  const cardBorderColor =
    isLow || myHasDebt || partnerHasDebt
      ? "var(--danger)"
      : spool.needs_setup || isNearLow
        ? "var(--warn)"
        : "var(--hairline)";

  const handleArchiveClick = async () => {
    if (!confirmArchive) {
      setConfirmArchive(true);
      return;
    }
    setBusy(true);
    try {
      await onArchive(spool.id, true);
    } finally {
      setBusy(false);
      setConfirmArchive(false);
    }
  };

  return (
    <article
      className="tactile-card rounded-2xl p-4 space-y-3.5"
      style={{
        backgroundColor: "var(--surface-card)",
        border: `1px solid ${cardBorderColor}`,
        boxShadow: "var(--shadow-card)",
      }}
    >
      {/* Top Row: Name + Slot Pill + Quick Edit */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            {spool.ace_slot !== null ? (
              <span
                className="px-2 py-0.5 rounded-md font-mono text-[11px] font-semibold tabular-nums shrink-0"
                style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent)" }}
              >
                ACE 0{spool.ace_slot}
              </span>
            ) : spool.last_ace_slot !== null ? (
              <span
                className="px-2 py-0.5 rounded-md font-mono text-[11px] apple-well tabular-nums shrink-0"
                style={{ color: "var(--ink-2)" }}
              >
                Ex ACE 0{spool.last_ace_slot}
              </span>
            ) : null}
            <h3 className="text-[14px] font-semibold tracking-tight truncate">
              {spool.name}
            </h3>
          </div>
          <p className="text-xs mt-1 tabular-nums flex flex-wrap items-center gap-1.5" style={{ color: "var(--ink-2)" }}>
            <span className="font-medium" style={{ color: "var(--ink-1)" }}>
              {spool.material}
            </span>
            <span>·</span>
            <span>
              Fisica{" "}
              <strong style={{ color: "var(--ink-1)" }}>
                {totalRemaining.toFixed(1)}g
              </strong>
              /{spool.initial_total_grams.toFixed(0)}g
            </span>
            {spool.cost_eur !== null && spool.cost_eur > 0 && (
              <>
                <span>·</span>
                <span>€{spool.cost_eur.toFixed(2)}</span>
              </>
            )}
          </p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isLow && (
            <span
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium"
              style={{ backgroundColor: "var(--danger-soft)", color: "var(--danger)" }}
              title="Quota sotto soglia"
            >
              <AlertCircle className="w-3 h-3" />
              Sotto {spool.low_threshold_grams.toFixed(0)}g
            </span>
          )}
          {isNearLow && (
            <span
              className="px-2 py-0.5 rounded-full text-[11px] font-medium"
              style={{ backgroundColor: "var(--warn-soft)", color: "var(--warn)" }}
            >
              In esaurimento
            </span>
          )}
          <button
            type="button"
            onClick={() => onOpenModal(spool, spool.needs_setup ? "calibrate" : "edit")}
            className="tactile-btn p-1.5 rounded-lg apple-well cursor-pointer"
            style={{ color: "var(--ink-2)" }}
            title="Calibra, modifica o rettifica grammi"
            aria-label={`Modifica ${spool.name}`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {spool.needs_setup && (
        <div
          className="rounded-xl p-2.5 space-y-2 text-xs border"
          style={{
            backgroundColor: "var(--warn-soft)",
            borderColor: "var(--warn)",
          }}
        >
          <div className="flex items-center gap-1.5 font-medium" style={{ color: "var(--warn)" }}>
            <Scale className="w-3.5 h-3.5 shrink-0" />
            <span>Da calibrare — Setup iniziale</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onQuickConfirmNew(spool);
                } finally {
                  setBusy(false);
                }
              }}
              className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-medium disabled:opacity-50 cursor-pointer"
              style={{ backgroundColor: "var(--ok-soft)", color: "var(--ok)" }}
            >
              <CheckCircle2 className="w-3 h-3" />
              È nuova ({spool.initial_total_grams.toFixed(0)}g ·{" "}
              {(spool.initial_total_grams / 2).toFixed(0)}/{(spool.initial_total_grams / 2).toFixed(0)})
            </button>
            <button
              type="button"
              onClick={() => onOpenModal(spool, "calibrate")}
              className="tactile-btn px-2.5 py-1 rounded-lg font-semibold cursor-pointer"
              style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
            >
              Imposta peso reale / Parziale
            </button>
          </div>
        </div>
      )}

      {/* Center: SpoolDial + Split 50/50 Quota Meters */}
      <div className="flex items-center gap-4">
        <SpoolDial
          colorHex={spool.color_hex}
          myPct={myPct}
          partnerPct={partnerPct}
          totalPct={totalPct}
          isCritical={isLow}
          isWarning={isNearLow}
          isPrintingSlot={isPrintingSlot}
          size={86}
        />

        <div className="flex-1 min-w-0 space-y-2.5">
          {myQuota && (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-1 text-xs">
                <span className="font-medium truncate">{myQuota.display_name} (Tu)</span>
                <span
                  className="tabular-nums font-semibold shrink-0"
                  style={{
                    color:
                      myHasDebt || isLow
                        ? "var(--danger)"
                        : isNearLow
                          ? "var(--warn)"
                          : "var(--ink-1)",
                  }}
                >
                  <AnimatedGrams value={myQuota.remaining_grams} decimals={1} />{" "}
                  <span className="font-normal" style={{ color: "var(--ink-2)" }}>
                    /{myQuota.initial_grams.toFixed(0)}
                  </span>
                </span>
              </div>
              {myHasDebt && (
                <p className="text-[11px] tabular-nums font-medium" style={{ color: "var(--danger)" }}>
                  Debito quota: {myQuota.remaining_grams.toFixed(1)}g
                </p>
              )}
              <div
                className="h-2 w-full rounded-full overflow-hidden"
                style={{ backgroundColor: "var(--surface-well)" }}
              >
                <div
                  ref={myBarRef}
                  className="h-full w-full rounded-full"
                  style={{
                    backgroundColor: isLow
                      ? "var(--danger)"
                      : isNearLow
                        ? "var(--warn)"
                        : "var(--accent)",
                    transformOrigin: "left center",
                    transform: `scaleX(${myPct / 100})`,
                  }}
                />
              </div>
            </div>
          )}

          {partnerQuota ? (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-1 text-xs">
                <span className="truncate" style={{ color: "var(--ink-2)" }}>
                  {partnerQuota.display_name}
                </span>
                <span
                  className="tabular-nums font-medium shrink-0"
                  style={{
                    color: partnerHasDebt ? "var(--danger)" : "var(--ink-1)",
                  }}
                >
                  <AnimatedGrams value={partnerQuota.remaining_grams} decimals={1} />{" "}
                  <span className="font-normal" style={{ color: "var(--ink-2)" }}>
                    /{partnerQuota.initial_grams.toFixed(0)}
                  </span>
                </span>
              </div>
              {partnerHasDebt && (
                <p className="text-[11px] tabular-nums font-medium" style={{ color: "var(--danger)" }}>
                  Debito quota: {partnerQuota.remaining_grams.toFixed(1)}g
                </p>
              )}
              <div
                className="h-2 w-full rounded-full overflow-hidden"
                style={{ backgroundColor: "var(--surface-well)" }}
              >
                <div
                  ref={partnerBarRef}
                  className="h-full w-full rounded-full"
                  style={{
                    backgroundColor: "var(--partner)",
                    transformOrigin: "left center",
                    transform: `scaleX(${partnerPct / 100})`,
                  }}
                />
              </div>
            </div>
          ) : (
            <p className="text-[11px]" style={{ color: "var(--ink-2)" }}>
              Metà bobina riservata al tuo amico.
            </p>
          )}
        </div>
      </div>

      {/* Bottom 1-click Actions */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t text-xs"
        style={{ borderColor: "var(--hairline)" }}
      >
        {spool.ace_slot !== null ? (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onMountSlot(spool.id, null);
                } finally {
                  setBusy(false);
                }
              }}
              className="tactile-btn inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg apple-well font-medium disabled:opacity-50 cursor-pointer"
            >
              <PackageOpen className="w-3.5 h-3.5" style={{ color: "var(--partner)" }} />
              Togli → Scaffale
            </button>
            <button
              type="button"
              onClick={() => onOpenModal(spool, "replace")}
              className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1 rounded-lg apple-well font-medium cursor-pointer"
              title="Archivia questa bobina e carica una nuova nello stesso slot ACE"
            >
              <Repeat className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
              Sostituisci
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-1.5">
            <select
              aria-label={`Seleziona slot ACE Pro per ${spool.name}`}
              value={mountTarget}
              onChange={(e) => setMountTarget(e.target.value)}
              className="rounded-lg apple-well px-2 py-1 font-mono text-xs"
            >
              <option value="1">ACE #1</option>
              <option value="2">ACE #2</option>
              <option value="3">ACE #3</option>
              <option value="4">ACE #4</option>
            </select>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onMountSlot(spool.id, Number(mountTarget));
                } finally {
                  setBusy(false);
                }
              }}
              className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-semibold disabled:opacity-50 cursor-pointer"
              style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
            >
              <ArrowUpFromLine className="w-3.5 h-3.5" />
              Rimonta
            </button>
          </div>
        )}

        <button
          type="button"
          disabled={busy}
          onClick={handleArchiveClick}
          className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-medium cursor-pointer"
          style={{
            backgroundColor: confirmArchive ? "var(--danger)" : "transparent",
            color: confirmArchive ? "#FFFFFF" : "var(--ink-2)",
          }}
          title={confirmArchive ? "Clicca ancora per confermare" : "Archivia bobina finita"}
        >
          <Archive className="w-3.5 h-3.5" />
          {confirmArchive ? "Conferma?" : "Archivia"}
        </button>
      </div>
    </article>
  );
}
