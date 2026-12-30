import { AlertTriangle, Layers, Pause, Play, Printer, Square, Users } from "lucide-react";
import type {
  ActivePrintClaim,
  GcodeFilamentMap,
  GroupMemberRecord,
  PrePrintWarning,
  PrintAssignment,
  PrinterTelemetry,
} from "../types";
import { api } from "../lib/tauri";

interface LivePrintBannerProps {
  telemetry: PrinterTelemetry;
  activeGcodeMap: GcodeFilamentMap | null;
  assignment: PrintAssignment;
  activeClaim: ActivePrintClaim | null;
  members: GroupMemberRecord[];
  warnings: PrePrintWarning[];
  partnerName: string;
  onChangeAssignment: (a: PrintAssignment) => void;
}

export function LivePrintBanner({
  telemetry,
  activeGcodeMap,
  assignment,
  activeClaim,
  members,
  warnings,
  partnerName,
  onChangeAssignment,
}: LivePrintBannerProps) {
  const isActive = telemetry.state === "printing" || telemetry.state === "paused";
  const hasMap = activeGcodeMap !== null;

  const totalExpected = activeGcodeMap
    ? Object.values(activeGcodeMap.slot_totals).reduce((a, b) => a + b, 0)
    : 0;

  const stateBadge = (() => {
    switch (telemetry.state) {
      case "printing":
        return { label: "In stampa", cls: "bg-[#F97316]/15 text-[#F97316] border-[#F97316]/40" };
      case "paused":
        return { label: "In pausa", cls: "bg-[#F59E0B]/15 text-[#F59E0B] border-[#F59E0B]/40" };
      case "completed":
        return { label: "Completata", cls: "bg-[#22C55E]/15 text-[#22C55E] border-[#22C55E]/40" };
      case "cancelled":
        return { label: "Annullata", cls: "bg-[#EF4444]/15 text-[#EF4444] border-[#EF4444]/40" };
      case "idle":
        return { label: "Pronta", cls: "bg-[#22C55E]/10 text-[#22C55E] border-[#22C55E]/30" };
      default:
        return { label: "Disconnessa", cls: "bg-[#1B2129] text-[#94A3B8] border-[#262E3A]" };
    }
  })();

  const slotEntries = activeGcodeMap
    ? Object.entries(activeGcodeMap.slot_totals).map(([slotIdx, total]) => {
        const layerMap = activeGcodeMap.layers[telemetry.current_layer];
        const current =
          isActive && layerMap
            ? (layerMap[Number(slotIdx)] ?? 0)
            : telemetry.state === "completed"
              ? total
              : 0;
        return {
          slot1Based: Number(slotIdx) + 1,
          current,
          total,
        };
      })
    : [];

  return (
    <section className="rounded-xl border border-[#262E3A] bg-[#14181E] p-3.5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Printer className="w-4 h-4 text-[#F97316] shrink-0" />
          <span className="text-sm font-medium text-[#E6E9EF] truncate">
            {telemetry.printer_name}
          </span>
          {telemetry.is_mock && (
            <span className="px-1.5 py-0.5 text-[11px] rounded bg-[#38BDF8]/15 text-[#38BDF8] border border-[#38BDF8]/30">
              Demo
            </span>
          )}
        </div>
        <span className={`px-2 py-0.5 text-xs font-medium rounded-full border ${stateBadge.cls}`}>
          {stateBadge.label}
        </span>
      </div>

      {(isActive || hasMap) && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-mono text-[#CBD5E1] truncate">
              {telemetry.filename ?? activeGcodeMap?.filename ?? "job.gcode"}
            </span>
            <span className="tabular-nums text-[#94A3B8] shrink-0">
              {isActive
                ? `Layer ${telemetry.current_layer}/${telemetry.total_layers} · ${telemetry.progress_pct.toFixed(0)}%`
                : `Stima ${totalExpected.toFixed(1)}g (${activeGcodeMap?.total_layers ?? 0} layer)`}
            </span>
          </div>

          {isActive && (
            <div className="space-y-1.5">
              <div className="h-2 w-full rounded-full bg-[#0D0F12] overflow-hidden border border-[#262E3A]">
                <div
                  className="h-full bg-[#F97316] transition-all duration-200"
                  style={{ width: `${Math.min(100, Math.max(0, telemetry.progress_pct))}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-xs text-[#94A3B8]">
                <span className="flex items-center gap-1 tabular-nums">
                  <Layers className="w-3.5 h-3.5 text-[#F97316]" />
                  Estrusi finora:{" "}
                  <strong className="text-[#E6E9EF] font-semibold">
                    {telemetry.estimated_grams.toFixed(1)}g
                  </strong>
                </span>
                {telemetry.nozzle_temp_c !== null && (
                  <span className="tabular-nums">
                    Ugello {telemetry.nozzle_temp_c.toFixed(0)}°C · Piatto{" "}
                    {(telemetry.bed_temp_c ?? 0).toFixed(0)}°C
                  </span>
                )}
              </div>
            </div>
          )}

          {slotEntries.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {slotEntries.map((s) => (
                <span
                  key={s.slot1Based}
                  className="px-2 py-1 rounded-md bg-[#1B2129] border border-[#262E3A] text-[11px] tabular-nums text-[#CBD5E1]"
                >
                  ACE #{s.slot1Based}:{" "}
                  {isActive ? `${s.current.toFixed(1)} / ` : ""}
                  {s.total.toFixed(1)}g
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Quick selector: Chi sta stampando? (synced via active_print_claim) */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#262E3A]/80">
        <div className="flex flex-col">
          <span className="flex items-center gap-1.5 text-xs text-[#94A3B8]">
            <Users className="w-3.5 h-3.5" />
            Chi sta stampando?
          </span>
          {activeClaim && (
            <span className="text-[11px] text-[#CBD5E1]">
              {activeClaim.split_mode === "shared_50_50"
                ? "Rivendicata: Divisa 50/50"
                : `Rivendicata da: ${
                    members.find((m) => m.user_id === activeClaim.claimed_by_user_id)
                      ?.display_name ?? "Membro"
                  }`}
            </span>
          )}
        </div>
        <div className="inline-flex rounded-lg bg-[#0D0F12] p-0.5 border border-[#262E3A]">
          {(
            [
              { id: "self_user", label: "Io" },
              { id: "partner_user", label: partnerName || "Amico" },
              { id: "split5050", label: "Divisa 50/50" },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => onChangeAssignment(opt.id)}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                assignment === opt.id
                  ? "bg-[#F97316] text-[#0D0F12]"
                  : "text-[#94A3B8] hover:text-[#E6E9EF]"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Inline Demo quick controls when Mock active and printing */}
      {telemetry.is_mock && isActive && (
        <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[#262E3A]/80">
          <button
            type="button"
            onClick={() => api.mockStepLayers(10)}
            className="px-2.5 py-1 text-xs rounded-md bg-[#1B2129] hover:bg-[#242C37] border border-[#262E3A] text-[#E6E9EF] cursor-pointer"
          >
            +10 Layer
          </button>
          {telemetry.state === "printing" ? (
            <button
              type="button"
              onClick={() => api.mockPause()}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-md bg-[#1B2129] hover:bg-[#242C37] border border-[#262E3A] text-[#F59E0B] cursor-pointer"
            >
              <Pause className="w-3 h-3" /> Pausa
            </button>
          ) : (
            <button
              type="button"
              onClick={() => api.mockResume()}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-md bg-[#1B2129] hover:bg-[#242C37] border border-[#262E3A] text-[#22C55E] cursor-pointer"
            >
              <Play className="w-3 h-3" /> Riprendi
            </button>
          )}
          <button
            type="button"
            onClick={() => api.mockCancelNow()}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-md bg-[#EF4444]/15 hover:bg-[#EF4444]/25 border border-[#EF4444]/40 text-[#FCA5A5] cursor-pointer"
          >
            <Square className="w-3 h-3" /> Annulla ora
          </button>
          <button
            type="button"
            onClick={() => api.mockComplete()}
            className="ml-auto px-2.5 py-1 text-xs rounded-md bg-[#22C55E]/15 hover:bg-[#22C55E]/25 border border-[#22C55E]/40 text-[#86EFAC] cursor-pointer"
          >
            Completa
          </button>
        </div>
      )}

      {/* Pre-print quota overage warnings */}
      {warnings.length > 0 && (
        <div className="space-y-1.5">
          {warnings.map((w) => (
            <div
              key={`${w.spool_id}-${w.ace_slot}`}
              className="flex items-start gap-2 rounded-lg border border-[#EF4444]/50 bg-[#EF4444]/10 p-2.5 text-xs text-[#FECACA]"
            >
              <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" />
              <span>{w.message}</span>
            </div>
          ))}
        </div>
      )}

      {telemetry.last_error && !telemetry.is_mock && (
        <p className="text-[11px] text-[#94A3B8] truncate" title={telemetry.last_error}>
          {telemetry.last_error}
        </p>
      )}
    </section>
  );
}
