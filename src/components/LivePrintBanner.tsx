import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Layers,
  Pause,
  Play,
  Printer,
  RefreshCw,
  Square,
  Users,
} from "lucide-react";
import type { BootstrapSnapshot, PrintAssignment } from "../types";
import { api } from "../lib/tauri";
import { animateScaleX } from "../lib/motion";
import { AnimatedGrams } from "./AnimatedGrams";

interface LivePrintBannerProps {
  snapshot: BootstrapSnapshot;
  partnerName: string;
  onUpdated: (snap: BootstrapSnapshot) => void;
  onChangeAssignment: (a: PrintAssignment) => void;
}

export function LivePrintBanner({
  snapshot,
  partnerName,
  onUpdated,
  onChangeAssignment,
}: LivePrintBannerProps) {
  const barRef = useRef<HTMLDivElement>(null);
  const [syncingAce, setSyncingAce] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [syncErr, setSyncErr] = useState<string | null>(null);

  const telemetry = snapshot.telemetry;
  const activeGcodeMap = snapshot.active_gcode_map;
  const assignment = snapshot.print_assignment;
  const activeClaim = snapshot.active_print_claim;
  const members = snapshot.group_members;
  const warnings = snapshot.pre_print_warnings;

  const isActive = telemetry.state === "printing" || telemetry.state === "paused";
  const hasMap = activeGcodeMap !== null;

  useEffect(() => {
    if (isActive) {
      animateScaleX(barRef.current, telemetry.progress_pct);
    }
  }, [isActive, telemetry.progress_pct]);

  const myUserId = snapshot.session_user_id ?? "";
  const activeSpools = snapshot.spools.filter((s) => !s.archived);
  const mountedCount = activeSpools.filter((s) => s.ace_slot !== null).length;
  const shelfCount = activeSpools.filter((s) => s.ace_slot === null).length;

  let myTotalGrams = 0;
  let partnerTotalGrams = 0;
  for (const sp of activeSpools) {
    for (const q of sp.quotas) {
      if (q.user_id === myUserId) myTotalGrams += q.remaining_grams;
      else partnerTotalGrams += q.remaining_grams;
    }
  }

  const printerName =
    snapshot.active_group?.connected_printer_name ||
    telemetry.printer_name ||
    "Anycubic Kobra 3";
  const printerOnline =
    telemetry.printer_online ||
    Boolean(snapshot.active_group?.connected_printer_online);

  const totalExpected = activeGcodeMap
    ? Object.values(activeGcodeMap.slot_totals).reduce((a, b) => a + b, 0)
    : 0;

  const stateBadge = (() => {
    switch (telemetry.state) {
      case "printing":
        return {
          label: "In stampa",
          dot: "bg-[#FF5C1B]",
          cls: "bg-[#FF5C1B]/15 text-[#FF8A5C] border-[#FF5C1B]/45",
        };
      case "paused":
        return {
          label: "In pausa",
          dot: "bg-[#E0A44B]",
          cls: "bg-[#E0A44B]/15 text-[#F2C374] border-[#E0A44B]/45",
        };
      case "completed":
        return {
          label: "Completata",
          dot: "bg-[#34D399]",
          cls: "bg-[#34D399]/15 text-[#6EE7B7] border-[#34D399]/40",
        };
      case "cancelled":
        return {
          label: "Annullata",
          dot: "bg-[#F04438]",
          cls: "bg-[#F04438]/15 text-[#FCA5A5] border-[#F04438]/40",
        };
      case "idle":
        return {
          label: printerOnline ? "Collegata" : "Pronta",
          dot: "bg-[#34D399]",
          cls: "bg-[#34D399]/12 text-[#6EE7B7] border-[#34D399]/35",
        };
      default:
        return {
          label: printerOnline ? "Collegata" : "Offline",
          dot: printerOnline ? "bg-[#34D399]" : "bg-[#787168]",
          cls: printerOnline
            ? "bg-[#34D399]/12 text-[#6EE7B7] border-[#34D399]/35"
            : "bg-[#0C0B0A] text-[#A8A095] border-[#2E2A26]",
        };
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

  const handleSyncAce = async () => {
    setSyncErr(null);
    setSyncingAce(true);
    try {
      const snap = await new Promise<BootstrapSnapshot>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("Timeout sincronizzazione ACE Pro (20s).")),
          20000,
        );
        api.syncAceProNow().then(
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
      onUpdated(snap);
    } catch (e) {
      setSyncErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSyncingAce(false);
    }
  };

  const copyInvite = async () => {
    if (!snapshot.active_group) return;
    await navigator.clipboard.writeText(snapshot.active_group.invite_code);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 1800);
  };

  return (
    <section className="rounded-2xl border border-[#2E2A26] bg-[#181614] p-3.5 space-y-3">
      {/* Row 1: Hardware Identity + LED + ACE Sync + Invite */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-[#0C0B0A] border border-[#2E2A26] flex items-center justify-center shrink-0">
            <Printer className="w-3.5 h-3.5 text-[#FF5C1B]" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-[#F3EFEA] truncate">
                {printerName}
              </span>
              {telemetry.is_mock && (
                <span className="px-1.5 py-0.5 text-[10px] font-mono uppercase rounded bg-[#5BC0EB]/15 text-[#7AD0F2] border border-[#5BC0EB]/35">
                  Demo
                </span>
              )}
              <span
                className={`inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] font-medium rounded-full border ${stateBadge.cls}`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${stateBadge.dot}`} />
                {stateBadge.label}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={syncingAce}
            onClick={handleSyncAce}
            className="tactile-btn inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#1E1B18] hover:bg-[#26221E] border border-[#2E2A26] text-xs font-medium text-[#F3EFEA] disabled:opacity-50 cursor-pointer"
            title="Sincronizza slot ACE Pro e stato stampante"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 text-[#FF5C1B] ${syncingAce ? "animate-spin" : ""}`}
            />
            Sincronizza ACE
          </button>

          {snapshot.active_group && (
            <button
              type="button"
              onClick={copyInvite}
              className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#0C0B0A] hover:bg-[#1E1B18] border border-[#2E2A26] font-mono text-[11px] text-[#E6DFD6] cursor-pointer"
              title="Copia codice invito gruppo"
            >
              {copiedCode ? (
                <Check className="w-3 h-3 text-[#34D399]" />
              ) : (
                <Copy className="w-3 h-3 text-[#5BC0EB]" />
              )}
              {copiedCode ? "Copiato" : snapshot.active_group.invite_code}
            </button>
          )}
        </div>
      </div>

      {/* Row 2: Compact Bench Telemetry Readout */}
      <div className="grid grid-cols-3 gap-2 rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 text-xs">
        <div className="min-w-0">
          <span className="text-[11px] text-[#A8A095] block">Tuo residuo</span>
          <AnimatedGrams
            value={myTotalGrams}
            decimals={0}
            className="text-sm font-semibold text-[#FF5C1B]"
          />
        </div>
        <div className="min-w-0 border-l border-[#2E2A26] pl-2.5">
          <span className="text-[11px] text-[#A8A095] block truncate">
            Quota {partnerName}
          </span>
          <AnimatedGrams
            value={partnerTotalGrams}
            decimals={0}
            className="text-sm font-semibold text-[#5BC0EB]"
          />
        </div>
        <div className="min-w-0 border-l border-[#2E2A26] pl-2.5">
          <span className="text-[11px] text-[#A8A095] block">Inventario</span>
          <span className="font-mono tabular-nums text-xs font-medium text-[#F3EFEA]">
            {mountedCount}/4 ACE · {shelfCount} Scaf.
          </span>
        </div>
      </div>

      {/* Row 3: Live Print Oscilloscope */}
      {(isActive || hasMap) && (
        <div className="space-y-2 rounded-xl bg-[#1E1B18] border border-[#2E2A26] p-3">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-mono text-[#F3EFEA] truncate">
              {telemetry.filename ?? activeGcodeMap?.filename ?? "job.gcode"}
            </span>
            <span className="font-mono tabular-nums text-[#A8A095] shrink-0">
              {isActive
                ? `L${telemetry.current_layer}/${telemetry.total_layers} · ${telemetry.progress_pct.toFixed(0)}%`
                : `Stima ${totalExpected.toFixed(1)}g (${activeGcodeMap?.total_layers ?? 0} layer)`}
            </span>
          </div>

          {isActive && (
            <div className="space-y-1.5">
              <div className="h-2 w-full rounded-full bg-[#0C0B0A] overflow-hidden border border-[#2E2A26]">
                <div
                  ref={barRef}
                  className={`h-full w-full ${
                    telemetry.state === "paused" ? "bg-[#E0A44B]" : "bg-[#FF5C1B]"
                  }`}
                  style={{
                    transformOrigin: "left center",
                    transform: `scaleX(${Math.min(1, Math.max(0, telemetry.progress_pct / 100))})`,
                  }}
                />
              </div>
              <div className="flex items-center justify-between text-xs text-[#A8A095]">
                <span className="flex items-center gap-1.5 tabular-nums">
                  <Layers className="w-3.5 h-3.5 text-[#FF5C1B]" />
                  Estrusi:{" "}
                  <AnimatedGrams
                    value={telemetry.estimated_grams}
                    decimals={1}
                    className="text-[#F3EFEA] font-semibold"
                  />
                </span>
                {telemetry.nozzle_temp_c !== null && (
                  <span className="font-mono tabular-nums text-[11px]">
                    {telemetry.nozzle_temp_c.toFixed(0)}°C /{" "}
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
                  className="px-2 py-0.5 rounded-md bg-[#0C0B0A] border border-[#2E2A26] font-mono text-[11px] tabular-nums text-[#E6DFD6]"
                >
                  ACE #{s.slot1Based}:{" "}
                  {isActive ? `${s.current.toFixed(1)}/` : ""}
                  {s.total.toFixed(1)}g
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Row 4: Mechanical 3-position Print Ownership Switch */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#2E2A26]">
        <div className="flex items-center gap-2 text-xs">
          <Users className="w-3.5 h-3.5 text-[#A8A095]" />
          <span className="text-[#A8A095]">Chi stampa:</span>
          {activeClaim && (
            <span className="font-medium text-[#F3EFEA]">
              {activeClaim.split_mode === "shared_50_50"
                ? "Divisa 50/50"
                : members.find((m) => m.user_id === activeClaim.claimed_by_user_id)
                    ?.display_name ?? "Membro"}
            </span>
          )}
        </div>

        <div
          role="group"
          aria-label="Assegnazione stampa"
          className="inline-flex rounded-lg bg-[#0C0B0A] p-0.5 border border-[#2E2A26]"
        >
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
              aria-pressed={assignment === opt.id}
              onClick={() => onChangeAssignment(opt.id)}
              className={`tactile-btn px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                assignment === opt.id
                  ? "bg-[#FF5C1B] text-[#11100F] font-semibold"
                  : "text-[#A8A095] hover:text-[#F3EFEA]"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Inline Demo quick controls when Mock active and printing */}
      {telemetry.is_mock && isActive && (
        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[#2E2A26]">
          <button
            type="button"
            onClick={() => api.mockStepLayers(10)}
            className="tactile-btn px-2.5 py-1 text-xs font-mono rounded-md bg-[#1E1B18] hover:bg-[#2A2521] border border-[#2E2A26] text-[#F3EFEA] cursor-pointer"
          >
            +10 Layer
          </button>
          {telemetry.state === "printing" ? (
            <button
              type="button"
              onClick={() => api.mockPause()}
              className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-md bg-[#1E1B18] hover:bg-[#2A2521] border border-[#2E2A26] text-[#E0A44B] cursor-pointer"
            >
              <Pause className="w-3 h-3" /> Pausa
            </button>
          ) : (
            <button
              type="button"
              onClick={() => api.mockResume()}
              className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-md bg-[#1E1B18] hover:bg-[#2A2521] border border-[#2E2A26] text-[#34D399] cursor-pointer"
            >
              <Play className="w-3 h-3" /> Riprendi
            </button>
          )}
          <button
            type="button"
            onClick={() => api.mockCancelNow()}
            className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-md bg-[#F04438]/15 hover:bg-[#F04438]/25 border border-[#F04438]/40 text-[#FCA5A5] cursor-pointer"
          >
            <Square className="w-3 h-3" /> Annulla ora
          </button>
          <button
            type="button"
            onClick={() => api.mockComplete()}
            className="tactile-btn ml-auto px-2.5 py-1 text-xs rounded-md bg-[#34D399]/15 hover:bg-[#34D399]/25 border border-[#34D399]/40 text-[#6EE7B7] cursor-pointer"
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
              className="flex items-start gap-2 rounded-lg border border-[#F04438]/50 bg-[#F04438]/10 p-2.5 text-xs text-[#FECACA]"
            >
              <AlertTriangle className="w-4 h-4 text-[#F04438] shrink-0 mt-0.5" />
              <span>{w.message}</span>
            </div>
          ))}
        </div>
      )}

      {syncErr && (
        <p className="text-[11px] text-[#FCA5A5] rounded-lg bg-[#F04438]/10 border border-[#F04438]/35 px-2.5 py-1.5">
          {syncErr}
        </p>
      )}

      {telemetry.last_error && !telemetry.is_mock && (
        <p className="text-[11px] text-[#A8A095] truncate" title={telemetry.last_error}>
          {telemetry.last_error}
        </p>
      )}
    </section>
  );
}
