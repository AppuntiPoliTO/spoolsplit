import { useEffect, useRef, useState } from "react";
import { Layers, Printer, Users } from "lucide-react";
import type {
  ActivePrintClaim,
  GroupMember,
  GroupRecord,
  PrintAssignment,
  SpoolRow,
} from "../types";
import { animateScaleX } from "../lib/motion";
import { AnimatedGrams } from "./AnimatedGrams";

interface LivePrintCardProps {
  group: GroupRecord;
  spools: SpoolRow[];
  claim: ActivePrintClaim | null;
  members: GroupMember[];
  myUserId: string;
  partnerName: string;
  onUpdateClaim: (assignment: PrintAssignment) => Promise<void>;
}

export function LivePrintCard({
  group,
  spools,
  claim,
  members,
  myUserId,
  partnerName,
  onUpdateClaim,
}: LivePrintCardProps) {
  const barRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);

  const status = claim?.status ?? "idle";
  const isActive = status === "printing" || status === "paused";
  const pct = Math.max(0, Math.min(100, Number(claim?.progress_percent ?? 0)));

  useEffect(() => {
    animateScaleX(barRef.current, pct);
  }, [pct]);

  const activeSpools = spools.filter((s) => !s.archived);
  const mountedCount = activeSpools.filter((s) => s.ace_slot !== null).length;
  const shelfCount = activeSpools.filter((s) => s.ace_slot === null).length;

  let myTotal = 0;
  let partnerTotal = 0;
  for (const s of activeSpools) {
    const mine = s.spool_quotas.find((q) => q.user_id === myUserId);
    const partner = s.spool_quotas.find((q) => q.user_id !== myUserId);
    if (mine) myTotal += Number(mine.remaining_grams);
    if (partner) partnerTotal += Number(partner.remaining_grams);
  }

  const currentAssignment: PrintAssignment = !claim
    ? "self_user"
    : claim.split_mode === "shared_50_50"
      ? "split5050"
      : claim.claimed_by_user_id === myUserId
        ? "self_user"
        : "partner_user";

  const claimOwnerName = claim
    ? claim.split_mode === "shared_50_50"
      ? "Divisa 50/50"
      : members.find((m) => m.user_id === claim.claimed_by_user_id)?.display_name ?? "Membro"
    : "Non impostata";

  const printerOnline = Boolean(group.connected_printer_online);

  const statusBadge = (() => {
    switch (status) {
      case "printing":
        return {
          label: "In stampa",
          dot: "bg-[var(--accent)]",
          cls: "bg-[var(--accent-soft)] text-[var(--accent)] border-transparent",
        };
      case "paused":
        return {
          label: "In pausa",
          dot: "bg-[var(--warn)]",
          cls: "bg-[var(--warn-soft)] text-[var(--warn)] border-transparent",
        };
      case "completed":
        return {
          label: "Completata",
          dot: "bg-[var(--ok)]",
          cls: "bg-[var(--ok-soft)] text-[var(--ok)] border-transparent",
        };
      case "cancelled":
        return {
          label: "Annullata",
          dot: "bg-[var(--danger)]",
          cls: "bg-[var(--danger-soft)] text-[var(--danger)] border-transparent",
        };
      default:
        return {
          label: printerOnline ? "Collegata" : "In attesa",
          dot: printerOnline ? "bg-[var(--ok)]" : "bg-[var(--ink-3)]",
          cls: printerOnline
            ? "bg-[var(--ok-soft)] text-[var(--ok)] border-transparent"
            : "bg-[var(--surface-well)] text-[var(--ink-2)] border-[var(--hairline)]",
        };
    }
  })();

  const handleSelect = async (next: PrintAssignment) => {
    setBusy(true);
    try {
      await onUpdateClaim(next);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="apple-surface rounded-2xl p-4 space-y-3">
      {/* Hardware Identity + Status Pill */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] flex items-center justify-center shrink-0">
            <Printer className="w-4 h-4 text-[var(--accent)]" />
          </div>
          <span className="text-[14px] font-semibold text-[var(--ink-1)] tracking-tight truncate">
            {group.connected_printer_name || "Anycubic Kobra 3"}
          </span>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 text-[11px] font-medium rounded-full border shrink-0 ${statusBadge.cls}`}
        >
          <span className={`w-1.5 h-1.5 rounded-full ${statusBadge.dot}`} />
          {statusBadge.label}
        </span>
      </div>

      {/* Unified Inventory & Totals Strip */}
      <div className="apple-well grid grid-cols-3 gap-2 rounded-xl px-3 py-2.5 text-xs">
        <div className="min-w-0">
          <span className="text-[11px] text-[var(--ink-2)] block">Tuo residuo</span>
          <AnimatedGrams
            value={myTotal}
            decimals={0}
            className="text-[15px] font-semibold text-[var(--accent)]"
          />
        </div>
        <div className="min-w-0 border-l border-[var(--hairline)] pl-3">
          <span className="text-[11px] text-[var(--ink-2)] block truncate">
            Quota {partnerName}
          </span>
          <AnimatedGrams
            value={partnerTotal}
            decimals={0}
            className="text-[15px] font-semibold text-[var(--partner)]"
          />
        </div>
        <div className="min-w-0 border-l border-[var(--hairline)] pl-3">
          <span className="text-[11px] text-[var(--ink-2)] block">ACE / Scaf.</span>
          <span className="tabular-nums text-[14px] font-semibold text-[var(--ink-1)]">
            {mountedCount}/4 · {shelfCount}
          </span>
        </div>
      </div>

      {/* Live Job Progress when active or has filename */}
      {claim && (isActive || claim.filename) && (
        <div className="apple-well rounded-xl p-3 space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-[var(--ink-1)] truncate">
              {claim.filename ?? "stampa.gcode"}
            </span>
            <span className="tabular-nums text-[var(--ink-1)] font-semibold shrink-0">
              {pct.toFixed(0)}%
            </span>
          </div>

          <div className="h-2 w-full rounded-full bg-[var(--surface-card)] overflow-hidden border border-[var(--hairline)]">
            <div
              ref={barRef}
              className="h-full w-full"
              style={{
                backgroundColor: status === "paused" ? "var(--warn)" : "var(--accent)",
                transformOrigin: "left center",
                transform: `scaleX(${pct / 100})`,
              }}
            />
          </div>

          <div className="flex items-center justify-between text-xs text-[var(--ink-2)]">
            <span className="flex items-center gap-1.5 tabular-nums">
              <Layers className="w-3.5 h-3.5 text-[var(--accent)]" />
              L{claim.current_layer}/{claim.total_layers}
            </span>
            <span className="tabular-nums">
              <AnimatedGrams
                value={Number(claim.grams_used_so_far ?? 0)}
                decimals={1}
                className="text-[var(--ink-1)] font-semibold"
              />
              {Number(claim.estimated_total_grams ?? 0) > 0 && (
                <span> / {Number(claim.estimated_total_grams).toFixed(1)}g</span>
              )}
            </span>
          </div>
        </div>
      )}

      {/* Segmented Print Ownership Switch */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--hairline)]">
        <div className="text-xs">
          <span className="inline-flex items-center gap-1 text-[var(--ink-2)]">
            <Users className="w-3.5 h-3.5" />
            Chi stampa:
          </span>{" "}
          <strong className="text-[var(--ink-1)]">{claimOwnerName}</strong>
        </div>

        <div
          role="group"
          aria-label="Assegnazione stampa"
          className="inline-flex rounded-xl bg-[var(--surface-well)] p-0.5 border border-[var(--hairline)]"
        >
          {(
            [
              { id: "self_user", label: "Io" },
              { id: "partner_user", label: partnerName || "Amico" },
              { id: "split5050", label: "50/50" },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              disabled={busy}
              aria-pressed={currentAssignment === opt.id}
              onClick={() => handleSelect(opt.id)}
              className={`tactile-btn min-h-[44px] sm:min-h-0 px-3 sm:px-2.5 py-1.5 text-xs font-medium rounded-lg cursor-pointer disabled:opacity-50 ${
                currentAssignment === opt.id
                  ? "bg-[var(--surface-card)] text-[var(--ink-1)] shadow-xs border border-[var(--hairline)] font-semibold"
                  : "text-[var(--ink-2)] hover:text-[var(--ink-1)] border border-transparent"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
