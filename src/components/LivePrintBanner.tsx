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
import { formatUserError } from "../lib/errors";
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
          dot: "var(--accent)",
          bg: "var(--accent-soft)",
          fg: "var(--accent)",
        };
      case "paused":
        return {
          label: "In pausa",
          dot: "var(--warn)",
          bg: "var(--warn-soft)",
          fg: "var(--warn)",
        };
      case "completed":
        return {
          label: "Completata",
          dot: "var(--ok)",
          bg: "var(--ok-soft)",
          fg: "var(--ok)",
        };
      case "cancelled":
        return {
          label: "Annullata",
          dot: "var(--danger)",
          bg: "var(--danger-soft)",
          fg: "var(--danger)",
        };
      case "idle":
        return {
          label: printerOnline ? "Collegata" : "Pronta",
          dot: "var(--ok)",
          bg: "var(--ok-soft)",
          fg: "var(--ok)",
        };
      default:
        return {
          label: printerOnline ? "Collegata" : "Offline",
          dot: printerOnline ? "var(--ok)" : "var(--ink-3)",
          bg: printerOnline ? "var(--ok-soft)" : "var(--surface-well)",
          fg: printerOnline ? "var(--ok)" : "var(--ink-2)",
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
      setSyncErr(formatUserError(e));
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
    <section className="rounded-2xl apple-surface p-4 space-y-3.5">
      {/* Hardware Identity + Status Pill + Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl apple-well flex items-center justify-center shrink-0">
            <Printer className="w-4 h-4" style={{ color: "var(--accent)" }} />
          </div>
          <div className="min-w-0 flex items-center gap-2 flex-wrap">
            <span className="text-[15px] font-semibold tracking-tight truncate">
              {printerName}
            </span>
            {telemetry.is_mock && (
              <span
                className="px-2 py-0.5 text-[10px] font-semibold uppercase rounded-full"
                style={{ backgroundColor: "var(--partner-soft)", color: "var(--partner)" }}
              >
                Demo
              </span>
            )}
            <span
              className="inline-flex items-center gap-1.5 px-2.5 py-0.5 text-[11px] font-medium rounded-full"
              style={{ backgroundColor: stateBadge.bg, color: stateBadge.fg }}
            >
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{ backgroundColor: stateBadge.dot }}
              />
              {stateBadge.label}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={syncingAce}
            onClick={handleSyncAce}
            className="tactile-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl apple-well text-xs font-medium disabled:opacity-50 cursor-pointer"
            title="Sincronizza slot ACE Pro e stato stampante"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${syncingAce ? "animate-spin" : ""}`}
              style={{ color: "var(--accent)" }}
            />
            Sincronizza ACE
          </button>

          {snapshot.active_group && (
            <button
              type="button"
              onClick={copyInvite}
              className="tactile-btn inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl apple-well font-mono text-[11px] cursor-pointer"
              title="Copia codice invito gruppo"
            >
              {copiedCode ? (
                <Check className="w-3 h-3" style={{ color: "var(--ok)" }} />
              ) : (
                <Copy className="w-3 h-3" style={{ color: "var(--ink-2)" }} />
              )}
              {copiedCode ? "Copiato" : snapshot.active_group.invite_code}
            </button>
          )}
        </div>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-3 gap-2 rounded-xl apple-well px-3.5 py-2.5 text-xs">
        <div className="min-w-0">
          <span className="text-[11px] block" style={{ color: "var(--ink-2)" }}>
            Tuo residuo
          </span>
          <AnimatedGrams
            value={myTotalGrams}
            decimals={0}
            className="text-[15px] font-semibold"
          />
        </div>
        <div
          className="min-w-0 border-l pl-3"
          style={{ borderColor: "var(--hairline)" }}
        >
          <span className="text-[11px] block truncate" style={{ color: "var(--ink-2)" }}>
            Quota {partnerName}
          </span>
          <span style={{ color: "var(--partner)" }}>
            <AnimatedGrams
              value={partnerTotalGrams}
              decimals={0}
              className="text-[15px] font-semibold"
            />
          </span>
        </div>
        <div
          className="min-w-0 border-l pl-3"
          style={{ borderColor: "var(--hairline)" }}
        >
          <span className="text-[11px] block" style={{ color: "var(--ink-2)" }}>
            Inventario
          </span>
          <span className="tabular-nums text-[13px] font-semibold">
            {mountedCount}/4 ACE · {shelfCount} Scaffale
          </span>
        </div>
      </div>

      {/* Live Print Progress */}
      {(isActive || hasMap) && (
        <div className="space-y-2 rounded-xl apple-well p-3">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-mono font-medium truncate">
              {telemetry.filename ?? activeGcodeMap?.filename ?? "job.gcode"}
            </span>
            <span className="tabular-nums font-medium shrink-0" style={{ color: "var(--ink-2)" }}>
              {isActive
                ? `Layer ${telemetry.current_layer}/${telemetry.total_layers} · ${telemetry.progress_pct.toFixed(0)}%`
                : `Stima ${totalExpected.toFixed(1)}g (${activeGcodeMap?.total_layers ?? 0} layer)`}
            </span>
          </div>

          {isActive && (
            <div className="space-y-1.5">
              <div
                className="h-2 w-full rounded-full overflow-hidden"
                style={{ backgroundColor: "var(--hairline)" }}
              >
                <div
                  ref={barRef}
                  className="h-full w-full rounded-full"
                  style={{
                    backgroundColor:
                      telemetry.state === "paused" ? "var(--warn)" : "var(--accent)",
                    transformOrigin: "left center",
                    transform: `scaleX(${Math.min(1, Math.max(0, telemetry.progress_pct / 100))})`,
                  }}
                />
              </div>
              <div
                className="flex items-center justify-between text-xs"
                style={{ color: "var(--ink-2)" }}
              >
                <span className="flex items-center gap-1.5 tabular-nums">
                  <Layers className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
                  Estrusi:{" "}
                  <AnimatedGrams
                    value={telemetry.estimated_grams}
                    decimals={1}
                    className="font-semibold"
                  />
                </span>
                {telemetry.nozzle_temp_c !== null && (
                  <span className="tabular-nums text-[11px]">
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
                  className="px-2 py-0.5 rounded-lg text-[11px] tabular-nums font-medium border"
                  style={{
                    backgroundColor: "var(--surface-card)",
                    borderColor: "var(--hairline)",
                  }}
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

      {/* Apple Segmented Ownership Switch */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t"
        style={{ borderColor: "var(--hairline)" }}
      >
        <div className="flex items-center gap-2 text-xs">
          <Users className="w-3.5 h-3.5" style={{ color: "var(--ink-2)" }} />
          <span style={{ color: "var(--ink-2)" }}>Chi stampa:</span>
          {activeClaim && (
            <span className="font-semibold">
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
          className="inline-flex rounded-xl apple-well p-0.5"
        >
          {(
            [
              { id: "self_user", label: "Io" },
              { id: "partner_user", label: partnerName || "Amico" },
              { id: "split5050", label: "50 / 50" },
            ] as const
          ).map((opt) => {
            const active = assignment === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={() => onChangeAssignment(opt.id)}
                className="tactile-btn px-3 py-1 text-xs font-medium rounded-[10px] cursor-pointer"
                style={{
                  backgroundColor: active ? "var(--surface-card)" : "transparent",
                  color: active ? "var(--ink-1)" : "var(--ink-2)",
                  boxShadow: active ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Demo Controls */}
      {telemetry.is_mock && isActive && (
        <div
          className="flex flex-wrap items-center gap-1.5 pt-2 border-t"
          style={{ borderColor: "var(--hairline)" }}
        >
          <button
            type="button"
            onClick={() => api.mockStepLayers(10)}
            className="tactile-btn px-2.5 py-1 text-xs font-medium rounded-lg apple-well cursor-pointer"
          >
            +10 Layer
          </button>
          {telemetry.state === "printing" ? (
            <button
              type="button"
              onClick={() => api.mockPause()}
              className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg cursor-pointer"
              style={{ backgroundColor: "var(--warn-soft)", color: "var(--warn)" }}
            >
              <Pause className="w-3 h-3" /> Pausa
            </button>
          ) : (
            <button
              type="button"
              onClick={() => api.mockResume()}
              className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg cursor-pointer"
              style={{ backgroundColor: "var(--ok-soft)", color: "var(--ok)" }}
            >
              <Play className="w-3 h-3" /> Riprendi
            </button>
          )}
          <button
            type="button"
            onClick={() => api.mockCancelNow()}
            className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg cursor-pointer"
            style={{ backgroundColor: "var(--danger-soft)", color: "var(--danger)" }}
          >
            <Square className="w-3 h-3" /> Annulla ora
          </button>
          <button
            type="button"
            onClick={() => api.mockComplete()}
            className="tactile-btn ml-auto px-2.5 py-1 text-xs font-medium rounded-lg cursor-pointer"
            style={{ backgroundColor: "var(--ok-soft)", color: "var(--ok)" }}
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
              className="flex items-start gap-2 rounded-xl border p-2.5 text-xs"
              style={{
                backgroundColor: "var(--danger-soft)",
                borderColor: "var(--danger)",
                color: "var(--danger)",
              }}
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{w.message}</span>
            </div>
          ))}
        </div>
      )}

      {syncErr && (
        <p
          className="text-xs rounded-xl px-3 py-2 border"
          style={{
            backgroundColor: "var(--danger-soft)",
            borderColor: "var(--danger)",
            color: "var(--danger)",
          }}
        >
          {syncErr}
        </p>
      )}

      {telemetry.last_error && !telemetry.is_mock && !snapshot.anycubic_token_expired && (
        <p className="text-[11px]" style={{ color: "var(--ink-2)" }}>
          Stato Cloud: {formatUserError(telemetry.last_error)}
        </p>
      )}
    </section>
  );
}
