import { useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  Cloud,
  Download,
  History,
  LockKeyhole,
  RefreshCw,
  Search,
  ShieldCheck,
  Undo2,
  X,
} from "lucide-react";
import type {
  BootstrapSnapshot,
  CloudProjectRecord,
  DecryptedLogEntry,
  PrintAssignment,
} from "../types";
import { api } from "../lib/tauri";
import { formatUserError } from "../lib/errors";
import {
  matchCloudMaterialToSpool,
  spoolRemainingGrams,
  type SpoolMatchConfidence,
} from "../lib/spoolMatch";

interface LogsViewProps {
  snapshot: BootstrapSnapshot;
  onUpdated: (snap: BootstrapSnapshot) => void;
  onRequestUnlock: () => void;
}

export function LogsView({ snapshot, onUpdated, onRequestUnlock }: LogsViewProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [spoolFilter, setSpoolFilter] = useState<string>("all");
  const [userFilter, setUserFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");

  const [extraLogs, setExtraLogs] = useState<DecryptedLogEntry[]>([]);
  const [hasMorePages, setHasMorePages] = useState<boolean>(snapshot.logs.length >= 200);
  const [loadingMore, setLoadingMore] = useState(false);

  const [cloudBusyId, setCloudBusyId] = useState<string | null>(null);
  const [refreshingCloud, setRefreshingCloud] = useState(false);
  const [spoolOverrides, setSpoolOverrides] = useState<Record<string, string>>({});
  const [slotOverrides, setSlotOverrides] = useState<Record<string, Record<number, string>>>({});
  const [previewModal, setPreviewModal] = useState<{ src: string; title: string } | null>(null);
  const [undoingId, setUndoingId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!previewModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPreviewModal(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [previewModal]);

  useEffect(() => {
    setExtraLogs([]);
    setHasMorePages(snapshot.logs.length >= 200);
  }, [snapshot.active_group?.id, snapshot.logs.length]);

  const allLogs = useMemo(() => {
    if (extraLogs.length === 0) return snapshot.logs;
    const seen = new Set(snapshot.logs.map((l) => l.id));
    return [...snapshot.logs, ...extraLogs.filter((l) => !seen.has(l.id))];
  }, [snapshot.logs, extraLogs]);

  const revertedTargetIds = useMemo(() => {
    const set = new Set<string>();
    for (const l of allLogs) {
      if (l.reverted_log_id) set.add(l.reverted_log_id);
    }
    return set;
  }, [allLogs]);

  const memberName = (uid: string, fallback = "Membro") =>
    snapshot.group_members.find((m) => m.user_id === uid)?.display_name ?? fallback;

  const chargedUserIdsForLog = (entry: DecryptedLogEntry): string[] => {
    const deds = entry.payload?.undo_deductions;
    if (deds && deds.length > 0) {
      return deds.map((d) => d.user_id);
    }
    const partnerUid = snapshot.group_members.find((m) => m.user_id !== entry.user_id)?.user_id;
    if (entry.payload?.assignment === "partner_user" && partnerUid) {
      return [partnerUid];
    }
    if (entry.payload?.assignment === "split5050" && partnerUid) {
      return [entry.user_id, partnerUid];
    }
    return [entry.user_id];
  };

  const chargedLabelForLog = (entry: DecryptedLogEntry): string => {
    const deds = entry.payload?.undo_deductions;
    if (deds && deds.length > 1) {
      return deds
        .map((d) => `${memberName(d.user_id)} (${d.grams.toFixed(1)}g)`)
        .join(" · ");
    }
    if (deds && deds.length === 1) {
      return memberName(deds[0].user_id, entry.user_display_name);
    }
    const partnerUid = snapshot.group_members.find((m) => m.user_id !== entry.user_id)?.user_id;
    if (entry.payload?.assignment === "partner_user" && partnerUid) {
      return memberName(partnerUid, partnerName);
    }
    if (entry.payload?.assignment === "split5050" && partnerUid) {
      return `50/50 (${memberName(entry.user_id)} · ${memberName(partnerUid, partnerName)})`;
    }
    return entry.user_display_name;
  };

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allLogs.filter((l) => {
      if (spoolFilter !== "all" && l.spool_id !== spoolFilter) return false;
      if (userFilter !== "all" && !chargedUserIdsForLog(l).includes(userFilter)) return false;
      if (statusFilter !== "all" && l.status !== statusFilter) return false;
      if (q) {
        const hay = `${l.payload?.filename ?? ""} ${l.payload?.notes ?? ""} ${l.payload?.stop_reason ?? ""} ${l.spool_name} ${chargedLabelForLog(l)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allLogs, spoolFilter, userFilter, statusFilter, searchQuery, snapshot.group_members]);

  const partnerName =
    snapshot.group_members.find((m) => m.user_id !== snapshot.session_user_id)?.display_name ??
    "Amico";
  const activeSpools = snapshot.spools.filter((s) => !s.archived);
  const aceSpools = useMemo(
    () =>
      activeSpools
        .filter((s) => s.ace_slot !== null)
        .sort((a, b) => (a.ace_slot ?? 99) - (b.ace_slot ?? 99)),
    [activeSpools],
  );
  const shelfSpools = useMemo(
    () => activeSpools.filter((s) => s.ace_slot === null),
    [activeSpools],
  );
  const slotHistory = snapshot.slot_history ?? [];
  const pendingCloud = snapshot.pending_cloud_projects ?? [];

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

  const handleRefreshCloud = async () => {
    setErr(null);
    setRefreshingCloud(true);
    try {
      onUpdated(
        await withTimeout(
          api.fetchCloudHistory(),
          15000,
          "Timeout aggiornamento storico Cloud (15s): riprova tra poco.",
        ),
      );
    } catch (e) {
      setErr(formatUserError(e));
    } finally {
      setRefreshingCloud(false);
    }
  };

  const handleImportCloud = async (proj: CloudProjectRecord, assignment: PrintAssignment) => {
    setErr(null);
    setCloudBusyId(proj.project_id);
    try {
      let resolvedSlotOverrides: Record<number, string> | null = null;
      let resolvedSingleSpool: string | null = null;

      if (proj.materials.length > 0) {
        const map: Record<number, string> = {};
        const projOverrides = slotOverrides[proj.project_id] ?? {};
        for (const m of proj.materials) {
          const autoMatch = matchCloudMaterialToSpool({
            slot: m.slot,
            materialType: m.material_type,
            colorHex: m.color_hex,
            printTs: proj.created_at_ts,
            activeSpools,
            slotHistory,
          });
          const picked = projOverrides[m.slot] || autoMatch?.spoolId;
          if (picked) {
            map[m.slot] = picked;
          }
        }
        if (Object.keys(map).length > 0) {
          resolvedSlotOverrides = map;
        }
      } else {
        const fallbackSlot = (proj.active_slot ?? 0) + 1;
        const autoMatch = matchCloudMaterialToSpool({
          slot: fallbackSlot,
          materialType: "",
          colorHex: "",
          printTs: proj.created_at_ts,
          activeSpools,
          slotHistory,
        });
        resolvedSingleSpool = spoolOverrides[proj.project_id] || autoMatch?.spoolId || null;
      }

      onUpdated(
        await withTimeout(
          api.importCloudProject({
            projectId: proj.project_id,
            assignment,
            spoolId: resolvedSingleSpool,
            slotSpoolOverrides: resolvedSlotOverrides,
          }),
          15000,
          "Timeout registrazione stampa (15s): riprova.",
        ),
      );
    } catch (e) {
      setErr(formatUserError(e));
    } finally {
      setCloudBusyId(null);
    }
  };

  const handleDismissCloud = async (projectId: string) => {
    setErr(null);
    setCloudBusyId(projectId);
    try {
      onUpdated(
        await withTimeout(
          api.dismissCloudProject(projectId),
          15000,
          "Timeout esclusione stampa (15s): riprova.",
        ),
      );
    } catch (e) {
      setErr(formatUserError(e));
    } finally {
      setCloudBusyId(null);
    }
  };

  const handleUndoLog = async (logId: string) => {
    setErr(null);
    setUndoingId(logId);
    try {
      onUpdated(
        await withTimeout(
          api.undoPrintLog(logId),
          15000,
          "Timeout annullamento log (15s): riprova.",
        ),
      );
    } catch (e) {
      setErr(formatUserError(e));
    } finally {
      setUndoingId(null);
    }
  };

  const handleLoadMore = async () => {
    setErr(null);
    setLoadingMore(true);
    try {
      const page = await api.fetchLogsPage(allLogs.length, 200);
      if (page.length < 200) setHasMorePages(false);
      if (page.length > 0) {
        setExtraLogs((prev) => [...prev, ...page]);
      }
    } catch (e) {
      setErr(formatUserError(e));
    } finally {
      setLoadingMore(false);
    }
  };

  const handleExportCsv = () => {
    const header = [
      "Data",
      "File / Operazione",
      "Bobina",
      "Utente",
      "Esito",
      "Grammi",
      "Risparmiati (g)",
      "Note",
    ];
    const escapeCsv = (val: string) => `"${val.replace(/"/g, '""')}"`;
    const rows = filtered.map((l) => [
      new Date(l.created_at).toISOString(),
      l.payload?.filename ?? "Record cifrato",
      l.spool_name,
      l.user_display_name,
      l.status,
      l.grams_deducted.toFixed(2),
      (l.payload?.saved_grams ?? 0).toFixed(2),
      l.payload?.notes ?? "",
    ]);
    const csv = [header, ...rows].map((r) => r.map(escapeCsv).join(",")).join("\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `spoolsplit-log-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const statusBadge = (status: string, isUndoRow: boolean) => {
    if (isUndoRow) {
      return { label: "Annullamento", bg: "var(--warn-soft)", fg: "var(--warn)" };
    }
    switch (status) {
      case "completed":
        return { label: "Completata", bg: "var(--ok-soft)", fg: "var(--ok)" };
      case "cancelled":
        return { label: "Annullata", bg: "var(--danger-soft)", fg: "var(--danger)" };
      default:
        return { label: "Rettifica", bg: "var(--partner-soft)", fg: "var(--partner)" };
    }
  };

  return (
    <div className="space-y-4">
      {err && (
        <div
          role="alert"
          className="rounded-xl border p-3 text-xs"
          style={{
            backgroundColor: "var(--danger-soft)",
            borderColor: "var(--danger)",
            color: "var(--danger)",
          }}
        >
          {err}
        </div>
      )}

      {/* Shared Cloud Review Inbox ("Stampe da attribuire") */}
      <section className="rounded-2xl apple-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Cloud className="w-4 h-4" style={{ color: "var(--accent)" }} />
            <h2 className="text-[15px] font-semibold tracking-tight">
              Stampe Cloud da attribuire ({pendingCloud.length})
            </h2>
          </div>
          <button
            type="button"
            disabled={refreshingCloud}
            onClick={handleRefreshCloud}
            className="tactile-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl apple-well text-xs font-medium disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshingCloud ? "animate-spin" : ""}`} />
            Aggiorna Cloud
          </button>
        </div>

        {pendingCloud.length === 0 ? (
          <p className="text-xs" style={{ color: "var(--ink-2)" }}>
            Nessuna stampa Cloud pendente dal cutoff configurato. Tutte le stampe recenti sono già state registrate o escluse dal gruppo.
          </p>
        ) : (
          <div className="space-y-2.5">
            {pendingCloud.map((proj) => {
              const busy = cloudBusyId === proj.project_id;
              const isCancelled = proj.state === "cancelled";
              const fallbackSlot = (proj.active_slot ?? 0) + 1;
              const singleAutoMatch =
                proj.materials.length === 0
                  ? matchCloudMaterialToSpool({
                      slot: fallbackSlot,
                      materialType: "",
                      colorHex: "",
                      printTs: proj.created_at_ts,
                      activeSpools,
                      slotHistory,
                    })
                  : null;
              const singleSelectedId =
                spoolOverrides[proj.project_id] || singleAutoMatch?.spoolId || "";

              const confidenceBadge = (
                conf: SpoolMatchConfidence | undefined,
                targetAceSlot: number | null,
                isManual: boolean,
              ) => {
                if (isManual) {
                  return {
                    label: "Scelta manuale",
                    bg: "var(--accent-soft)",
                    fg: "var(--accent)",
                  };
                }
                switch (conf) {
                  case "exact_history_match":
                    return { label: "Storico ACE", bg: "var(--ok-soft)", fg: "var(--ok)" };
                  case "exact_slot_and_color":
                    return { label: "Match esatto", bg: "var(--ok-soft)", fg: "var(--ok)" };
                  case "moved_slot":
                    return {
                      label: targetAceSlot ? `Spostata su ACE #${targetAceSlot}` : "Spostata",
                      bg: "var(--accent-soft)",
                      fg: "var(--accent)",
                    };
                  case "shelf_match":
                    return { label: "Su Scaffale", bg: "var(--surface)", fg: "var(--ink-2)" };
                  case "similar_color":
                    return {
                      label: "Colore simile",
                      bg: "var(--accent-soft)",
                      fg: "var(--accent)",
                    };
                  case "ambiguous_duplicate":
                    return {
                      label: "2+ bobine simili · verifica",
                      bg: "var(--warn-soft)",
                      fg: "var(--warn)",
                    };
                  default:
                    return {
                      label: "Controlla bobina",
                      bg: "var(--warn-soft)",
                      fg: "var(--warn)",
                    };
                }
              };

              return (
                <div
                  key={proj.project_id}
                  className="rounded-xl apple-well p-3 space-y-2.5 text-xs"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      {proj.preview_url && (
                        <button
                          type="button"
                          onClick={() =>
                            setPreviewModal({
                              src: proj.preview_url!,
                              title: proj.filename,
                            })
                          }
                          className="shrink-0 w-13 h-13 rounded-xl overflow-hidden border apple-surface cursor-zoom-in"
                          style={{ borderColor: "var(--hairline-strong)" }}
                          title="Ingrandisci anteprima 3D"
                        >
                          <img
                            src={proj.preview_url}
                            alt={`Anteprima 3D ${proj.filename}`}
                            loading="lazy"
                            onError={(e) => {
                              (e.currentTarget.parentElement as HTMLElement | null)?.classList.add(
                                "hidden",
                              );
                            }}
                            className="w-full h-full object-cover"
                          />
                        </button>
                      )}
                      <div className="min-w-0">
                        <div className="font-mono font-medium truncate">{proj.filename}</div>
                        <div
                          className="flex flex-wrap items-center gap-2 mt-1 text-[11px]"
                          style={{ color: "var(--ink-2)" }}
                        >
                          <span
                            className="px-2 py-0.5 rounded-full font-medium"
                            style={{
                              backgroundColor: isCancelled
                                ? "var(--danger-soft)"
                                : "var(--ok-soft)",
                              color: isCancelled ? "var(--danger)" : "var(--ok)",
                            }}
                          >
                            {isCancelled ? "Annullata" : "Completata"} ({proj.progress_pct.toFixed(0)}%)
                          </span>
                          <span className="tabular-nums font-semibold" style={{ color: "var(--ink-1)" }}>
                            {proj.used_grams.toFixed(1)}g
                          </span>
                          {proj.created_at_ts > 0 && (
                            <span>
                              {new Date(proj.created_at_ts * 1000).toLocaleString("it-IT")}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {proj.materials.length === 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <select
                          aria-label={`Bobina per ${proj.filename}`}
                          value={singleSelectedId}
                          onChange={(e) =>
                            setSpoolOverrides((prev) => ({
                              ...prev,
                              [proj.project_id]: e.target.value,
                            }))
                          }
                          className="rounded-lg apple-surface px-2.5 py-1 text-[11px]"
                        >
                          {aceSpools.length > 0 && (
                            <optgroup label="Montate in ACE Pro">
                              {aceSpools.map((s) => (
                                <option key={s.id} value={s.id}>
                                  ACE #{s.ace_slot} · {s.name} ({spoolRemainingGrams(s).toFixed(0)}g)
                                </option>
                              ))}
                            </optgroup>
                          )}
                          {shelfSpools.length > 0 && (
                            <optgroup label="Su Scaffale">
                              {shelfSpools.map((s) => (
                                <option key={s.id} value={s.id}>
                                  Scaffale · {s.name} ({spoolRemainingGrams(s).toFixed(0)}g)
                                </option>
                              ))}
                            </optgroup>
                          )}
                        </select>
                      </div>
                    )}
                  </div>

                  {proj.materials.length > 0 && (
                    <div className="space-y-1.5">
                      {proj.materials.map((m, idx) => {
                        const manualId = slotOverrides[proj.project_id]?.[m.slot];
                        const autoMatch = matchCloudMaterialToSpool({
                          slot: m.slot,
                          materialType: m.material_type,
                          colorHex: m.color_hex,
                          printTs: proj.created_at_ts,
                          activeSpools,
                          slotHistory,
                        });
                        const resolvedId = manualId || autoMatch?.spoolId || "";
                        const targetSpool = activeSpools.find((s) => s.id === resolvedId) ?? null;
                        const badge = confidenceBadge(
                          autoMatch?.confidence,
                          targetSpool?.ace_slot ?? null,
                          Boolean(manualId),
                        );

                        return (
                          <div
                            key={`${proj.project_id}-m-${idx}`}
                            className="flex flex-wrap items-center gap-2 rounded-lg px-2.5 py-1.5 apple-surface text-[11px]"
                          >
                            <span className="inline-flex items-center gap-1.5 font-medium shrink-0">
                              {m.color_hex && (
                                <span
                                  className="w-2.5 h-2.5 rounded-full border shrink-0"
                                  style={{
                                    backgroundColor: m.color_hex,
                                    borderColor: "var(--hairline-strong)",
                                  }}
                                />
                              )}
                              <span>
                                Slot {m.slot}: {m.material_type}
                              </span>
                              <span className="tabular-nums font-semibold">
                                · {m.counted_grams.toFixed(1)}g
                              </span>
                            </span>

                            <ArrowRight
                              className="w-3 h-3 shrink-0"
                              style={{ color: "var(--ink-3)" }}
                              aria-hidden="true"
                            />

                            <div className="inline-flex items-center gap-1.5 min-w-0 flex-1">
                              {targetSpool && (
                                <span
                                  className="w-2.5 h-2.5 rounded-full border shrink-0"
                                  style={{
                                    backgroundColor: targetSpool.color_hex,
                                    borderColor: "var(--hairline-strong)",
                                  }}
                                  aria-hidden="true"
                                />
                              )}
                              <select
                                aria-label={`Bobina destinataria Slot ${m.slot} per ${proj.filename}`}
                                value={resolvedId}
                                onChange={(e) => {
                                  const nextVal = e.target.value;
                                  setSlotOverrides((prev) => ({
                                    ...prev,
                                    [proj.project_id]: {
                                      ...(prev[proj.project_id] ?? {}),
                                      [m.slot]: nextVal,
                                    },
                                  }));
                                }}
                                className="rounded-md apple-well px-2 py-0.5 text-[11px] font-medium max-w-full truncate cursor-pointer"
                              >
                                {aceSpools.length > 0 && (
                                  <optgroup label="Montate in ACE Pro">
                                    {aceSpools.map((s) => (
                                      <option key={s.id} value={s.id}>
                                        ACE #{s.ace_slot} · {s.name} ({spoolRemainingGrams(s).toFixed(0)}g)
                                      </option>
                                    ))}
                                  </optgroup>
                                )}
                                {shelfSpools.length > 0 && (
                                  <optgroup label="Su Scaffale">
                                    {shelfSpools.map((s) => (
                                      <option key={s.id} value={s.id}>
                                        Scaffale · {s.name} ({spoolRemainingGrams(s).toFixed(0)}g)
                                      </option>
                                    ))}
                                  </optgroup>
                                )}
                              </select>
                            </div>

                            <span
                              className="px-2 py-0.5 rounded-full text-[10px] font-medium shrink-0"
                              style={{ backgroundColor: badge.bg, color: badge.fg }}
                            >
                              {badge.label}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleImportCloud(proj, "self_user")}
                      className="tactile-btn px-2.5 py-1 rounded-lg font-semibold cursor-pointer disabled:opacity-50"
                      style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
                    >
                      Mia
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleImportCloud(proj, "partner_user")}
                      className="tactile-btn px-2.5 py-1 rounded-lg apple-surface font-medium cursor-pointer disabled:opacity-50"
                    >
                      Di {partnerName}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleImportCloud(proj, "split5050")}
                      className="tactile-btn px-2.5 py-1 rounded-lg apple-surface font-medium cursor-pointer disabled:opacity-50"
                    >
                      50 / 50
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleDismissCloud(proj.project_id)}
                      className="tactile-btn ml-auto inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-medium cursor-pointer disabled:opacity-50"
                      style={{ color: "var(--ink-2)" }}
                    >
                      <X className="w-3 h-3" /> Escludi
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Decrypted Logs Header & Export */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[17px] font-semibold tracking-tight flex items-center gap-2">
          <ShieldCheck className="w-4 h-4" style={{ color: "var(--ok)" }} />
          Storico log decifrati ({filtered.length})
        </h2>
        <button
          type="button"
          disabled={filtered.length === 0}
          onClick={handleExportCsv}
          className="tactile-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl apple-well text-xs font-medium disabled:opacity-40 cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" />
          Esporta CSV
        </button>
      </div>

      {/* Search + Filters */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 text-xs">
        <div className="relative">
          <Search
            className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            style={{ color: "var(--ink-3)" }}
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cerca file o note..."
            className="w-full rounded-xl apple-well pl-8 pr-2.5 py-2"
          />
        </div>

        <select
          aria-label="Filtra per bobina"
          value={spoolFilter}
          onChange={(e) => setSpoolFilter(e.target.value)}
          className="rounded-xl apple-well px-2.5 py-2"
        >
          <option value="all">Tutte le bobine</option>
          {snapshot.spools.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>

        <select
          aria-label="Filtra per utente"
          value={userFilter}
          onChange={(e) => setUserFilter(e.target.value)}
          className="rounded-xl apple-well px-2.5 py-2"
        >
          <option value="all">Tutti gli utenti</option>
          {snapshot.group_members.map((m) => (
            <option key={m.user_id} value={m.user_id}>
              {m.display_name}
            </option>
          ))}
        </select>

        <select
          aria-label="Filtra per esito"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-xl apple-well px-2.5 py-2"
        >
          <option value="all">Tutti gli esiti</option>
          <option value="completed">Completata</option>
          <option value="cancelled">Annullata</option>
          <option value="manual_adjustment">Rettifica</option>
        </select>
      </div>

      {/* Log List */}
      {filtered.length === 0 ? (
        <div
          className="rounded-2xl border border-dashed p-6 text-center text-xs"
          style={{
            backgroundColor: "var(--surface-card)",
            borderColor: "var(--hairline-strong)",
            color: "var(--ink-2)",
          }}
        >
          <History className="w-5 h-5 mx-auto mb-1.5 opacity-60" />
          Nessun log corrispondente ai filtri selezionati.
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((entry) => {
            const isUndoRow = Boolean(entry.reverted_log_id);
            const wasReverted = revertedTargetIds.has(entry.id);
            const badge = statusBadge(entry.status, isUndoRow);
            const saved = entry.payload?.saved_grams ?? 0;
            const chargedLabel = chargedLabelForLog(entry);
            const thumbSrc = entry.payload?.thumbnail_data_url ?? null;
            const canUndo =
              !isUndoRow &&
              !wasReverted &&
              !entry.decrypt_error &&
              entry.payload !== null &&
              (Math.abs(entry.grams_deducted) > 0.001 ||
                entry.status === "completed" ||
                entry.status === "cancelled");

            return (
              <div
                key={entry.id}
                className="rounded-2xl apple-surface p-3.5 flex items-start gap-3"
                style={{ opacity: wasReverted ? 0.68 : 1 }}
              >
                {thumbSrc && (
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewModal({
                        src: thumbSrc,
                        title: entry.payload?.filename ?? "Anteprima 3D",
                      })
                    }
                    className="shrink-0 w-13 h-13 rounded-xl overflow-hidden border apple-well cursor-zoom-in"
                    style={{ borderColor: "var(--hairline-strong)" }}
                    title="Ingrandisci anteprima 3D"
                  >
                    <img
                      src={thumbSrc}
                      alt={`Anteprima 3D ${entry.payload?.filename ?? "stampa"}`}
                      className="w-full h-full object-cover"
                    />
                  </button>
                )}
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-medium truncate">
                      {entry.payload?.filename ?? "Record cifrato"}
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {wasReverted && (
                        <span
                          className="px-2 py-0.5 text-[11px] rounded-full font-medium"
                          style={{ backgroundColor: "var(--surface-well)", color: "var(--ink-2)" }}
                        >
                          Annullato
                        </span>
                      )}
                      <span
                        className="px-2 py-0.5 text-[11px] rounded-full font-medium"
                        style={{ backgroundColor: badge.bg, color: badge.fg }}
                      >
                        {badge.label}
                      </span>
                    </div>
                  </div>

                  {entry.decrypt_error ? (
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="flex items-center gap-1.5" style={{ color: "var(--warn)" }}>
                        <LockKeyhole className="w-3.5 h-3.5 shrink-0" />
                        {formatUserError(entry.decrypt_error)}
                      </span>
                      <button
                        type="button"
                        onClick={onRequestUnlock}
                        className="tactile-btn px-2.5 py-1 rounded-lg apple-well font-medium shrink-0 cursor-pointer"
                      >
                        Reinserisci passphrase
                      </button>
                    </div>
                  ) : (
                    <div
                      className="flex flex-wrap items-center justify-between gap-2 text-xs"
                      style={{ color: "var(--ink-2)" }}
                    >
                      <span>
                        {entry.spool_name} ·{" "}
                        <strong style={{ color: "var(--ink-1)" }}>{chargedLabel}</strong>
                        {entry.payload?.stopped_at_layer != null &&
                          ` · Stop L${entry.payload.stopped_at_layer}/${entry.payload.total_layers}`}
                      </span>
                      <span className="tabular-nums">
                        {entry.grams_deducted < 0 ? "Ripristinati " : "Scalati "}
                        <strong style={{ color: "var(--ink-1)" }}>
                          {Math.abs(entry.grams_deducted).toFixed(1)}g
                        </strong>
                        {entry.status === "cancelled" && saved > 0.05 && (
                          <span className="ml-1.5 font-medium" style={{ color: "var(--ok)" }}>
                            (risparmiati {saved.toFixed(1)}g)
                          </span>
                        )}
                      </span>
                    </div>
                  )}

                  <div
                    className="flex flex-wrap items-center justify-between gap-2 text-[11px]"
                    style={{ color: "var(--ink-3)" }}
                  >
                    <span>{new Date(entry.created_at).toLocaleString("it-IT")}</span>
                    <div className="flex items-center gap-2">
                      {entry.payload?.notes && (
                        <span style={{ color: "var(--ink-2)" }}>{entry.payload.notes}</span>
                      )}
                      {canUndo && (
                        <button
                          type="button"
                          disabled={undoingId === entry.id}
                          onClick={() => handleUndoLog(entry.id)}
                          className="tactile-btn inline-flex items-center gap-1 px-2 py-0.5 rounded-lg apple-well font-medium cursor-pointer disabled:opacity-50"
                          style={{ color: "var(--ink-1)" }}
                        >
                          <Undo2 className="w-3 h-3" />
                          {undoingId === entry.id ? "Annullamento..." : "Annulla"}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {hasMorePages && (
        <div className="flex justify-center pt-1">
          <button
            type="button"
            disabled={loadingMore}
            onClick={handleLoadMore}
            className="tactile-btn px-4 py-2 rounded-xl apple-surface text-xs font-medium disabled:opacity-50 cursor-pointer"
          >
            {loadingMore ? "Caricamento..." : "Carica altri log"}
          </button>
        </div>
      )}

      {previewModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Anteprima 3D ${previewModal.title}`}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setPreviewModal(null)}
        >
          <div
            className="max-w-md w-full rounded-2xl apple-sheet p-4 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-xs font-semibold truncate">
                {previewModal.title}
              </span>
              <button
                type="button"
                onClick={() => setPreviewModal(null)}
                className="tactile-btn p-1.5 rounded-lg cursor-pointer"
                style={{ color: "var(--ink-2)" }}
                aria-label="Chiudi anteprima"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="rounded-xl overflow-hidden apple-well flex items-center justify-center bg-black/20">
              <img
                src={previewModal.src}
                alt={previewModal.title}
                className="max-h-[60vh] w-auto object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
