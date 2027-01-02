import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import {
  Archive,
  ChevronDown,
  ChevronUp,
  Disc,
  FileCode2,
  FolderOpen,
  Layers,
  PackageOpen,
  Plus,
  RotateCcw,
  Scale,
  Search,
  Trash2,
  X,
} from "lucide-react";
import type { BootstrapSnapshot, Spool } from "../types";
import { api } from "../lib/tauri";
import { formatUserError } from "../lib/errors";
import { staggerCards } from "../lib/motion";
import { SpoolCard } from "../components/SpoolCard";
import { SpoolSetupModal, type SpoolModalTab } from "../components/SpoolSetupModal";

interface DashboardViewProps {
  snapshot: BootstrapSnapshot;
  viewMode: "overview" | "shelf";
  onUpdated: (snap: BootstrapSnapshot) => void;
}

export function DashboardView({ snapshot, viewMode, onUpdated }: DashboardViewProps) {
  const gridRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [modalTab, setModalTab] = useState<SpoolModalTab>("new");
  const [modalSpool, setModalSpool] = useState<Spool | null>(null);
  const [modalAceSlot, setModalAceSlot] = useState<number | null>(1);

  const [searchQuery, setSearchQuery] = useState("");
  const [materialFilter, setMaterialFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "low" | "setup">("all");

  const [gcodePath, setGcodePath] = useState("");
  const [showGcodeInput, setShowGcodeInput] = useState(false);
  const [showArchived, setShowArchived] = useState(viewMode === "shelf");
  const [settleModalOpen, setSettleModalOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const settleDialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const myUserId = snapshot.session_user_id ?? "";
  const partnerName =
    snapshot.group_members.find((m) => m.user_id !== myUserId)?.display_name ?? "Amico";

  const activeSpools = snapshot.spools.filter((s) => !s.archived);
  const mountedSpools = activeSpools.filter((s) => s.ace_slot !== null);
  const shelfSpools = activeSpools.filter((s) => s.ace_slot === null);
  const archivedSpools = snapshot.spools.filter((s) => s.archived);

  const availableMaterials = useMemo(() => {
    const set = new Set<string>();
    for (const s of activeSpools) {
      if (s.material.trim()) set.add(s.material.trim().toUpperCase());
    }
    return Array.from(set).sort();
  }, [activeSpools]);

  const matchesFilter = (s: Spool): boolean => {
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      if (!s.name.toLowerCase().includes(q) && !s.material.toLowerCase().includes(q)) {
        return false;
      }
    }
    if (materialFilter !== "all" && s.material.trim().toUpperCase() !== materialFilter) {
      return false;
    }
    if (statusFilter === "setup" && !s.needs_setup) return false;
    if (statusFilter === "low") {
      const myQ = s.quotas.find((q) => q.user_id === myUserId);
      if (!myQ || myQ.remaining_grams > s.low_threshold_grams) return false;
    }
    return true;
  };

  const filteredShelf = shelfSpools.filter(matchesFilter);
  const hasActiveFilter =
    searchQuery.trim() !== "" || materialFilter !== "all" || statusFilter !== "all";

  const isPrinting = snapshot.telemetry.state === "printing";
  const activePrintSlots = new Set<number>(
    snapshot.active_gcode_map
      ? Object.keys(snapshot.active_gcode_map.slot_totals).map((idx) => Number(idx) + 1)
      : [],
  );

  useEffect(() => {
    if (viewMode === "overview") {
      staggerCards(gridRef.current, "[data-bench-bay]");
    }
  }, [mountedSpools.length, viewMode]);

  useEffect(() => {
    if (!settleModalOpen) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    const t = setTimeout(() => settleDialogRef.current?.focus(), 0);
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && !busy) {
        setSettleModalOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      clearTimeout(t);
      window.removeEventListener("keydown", onKeyDown);
      previousFocusRef.current?.focus();
    };
  }, [settleModalOpen, busy]);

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
      setErr(formatUserError(e));
    }
  };

  const handleFileInputChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setErr(null);
    setBusy(true);
    try {
      const content = await file.text();
      const snap = await api.loadGcodeContent(file.name, content);
      onUpdated(snap);
      setShowGcodeInput(false);
    } catch (e) {
      setErr(formatUserError(e));
    } finally {
      setBusy(false);
    }
  };

  const handleQuickConfirmNew = async (spool: Spool) => {
    setErr(null);
    try {
      const snap = await api.calibrateSpool({
        spoolId: spool.id,
        nominalTotalGrams: spool.initial_total_grams,
        actualRemainingGrams: spool.initial_total_grams,
        splitMode: "split5050",
        customMyRemaining: null,
        notes: "Confermata bobina nuova 100% (50/50)",
      });
      onUpdated(snap);
    } catch (e) {
      setErr(formatUserError(e));
    }
  };

  const handleSettleBalance = async () => {
    setErr(null);
    setBusy(true);
    try {
      onUpdated(await api.settleFriendBalance(null));
      setSettleModalOpen(false);
    } catch (e) {
      setErr(formatUserError(e));
    } finally {
      setBusy(false);
    }
  };

  const openNewSpoolModal = (slot: number | null) => {
    setModalSpool(null);
    setModalTab("new");
    setModalAceSlot(slot);
    setModalOpen(true);
  };

  const openEditSpoolModal = (spool: Spool, tab: SpoolModalTab) => {
    setModalSpool(spool);
    setModalTab(tab);
    setModalAceSlot(spool.ace_slot);
    setModalOpen(true);
  };

  const friendBalance = snapshot.friend_balance;
  const hasFriendDebt = friendBalance && friendBalance.per_spool_debts.length > 0;
  const netEur = friendBalance?.net_eur_owed_to_me ?? 0;

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <h2 className="text-[17px] font-semibold tracking-tight flex items-center gap-2">
          {viewMode === "overview" ? (
            <>
              <Layers className="w-4 h-4" style={{ color: "var(--accent)" }} />
              Unità ACE Pro (Slot 1–4)
            </>
          ) : (
            <>
              <PackageOpen className="w-4 h-4" style={{ color: "var(--partner)" }} />
              Scaffale & Archivio
            </>
          )}
        </h2>

        <div className="flex items-center gap-1.5">
          {snapshot.active_gcode_map && (
            <button
              type="button"
              onClick={async () => {
                setErr(null);
                try {
                  onUpdated(await api.clearGcodeMap());
                } catch (e) {
                  setErr(formatUserError(e));
                }
              }}
              className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl apple-well text-xs font-medium cursor-pointer"
              style={{ color: "var(--danger)" }}
              title="Rimuovi G-code attivo"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Pulisci G-code
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowGcodeInput((v) => !v)}
            className="tactile-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl apple-well text-xs font-medium cursor-pointer"
          >
            <FileCode2 className="w-3.5 h-3.5" style={{ color: "var(--partner)" }} />
            Verifica G-code
          </button>
          <button
            type="button"
            onClick={() => openNewSpoolModal(viewMode === "shelf" ? null : 1)}
            className="tactile-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer"
            style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
          >
            <Plus className="w-3.5 h-3.5" />
            Nuova bobina
          </button>
        </div>
      </div>

      {/* Search & Filter Bar */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <Search
            className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            style={{ color: "var(--ink-3)" }}
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cerca bobina per nome o materiale..."
            className="w-full rounded-xl apple-well pl-8 pr-3 py-1.5 text-xs"
          />
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto">
          <button
            type="button"
            onClick={() => {
              setMaterialFilter("all");
              setStatusFilter("all");
            }}
            className="tactile-btn px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer shrink-0"
            style={{
              backgroundColor:
                materialFilter === "all" && statusFilter === "all"
                  ? "var(--accent)"
                  : "var(--surface-well)",
              color:
                materialFilter === "all" && statusFilter === "all"
                  ? "var(--accent-fg)"
                  : "var(--ink-2)",
            }}
          >
            Tutte
          </button>
          {availableMaterials.map((mat) => (
            <button
              key={mat}
              type="button"
              onClick={() => setMaterialFilter(materialFilter === mat ? "all" : mat)}
              className="tactile-btn px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer shrink-0"
              style={{
                backgroundColor:
                  materialFilter === mat ? "var(--accent)" : "var(--surface-well)",
                color: materialFilter === mat ? "var(--accent-fg)" : "var(--ink-2)",
              }}
            >
              {mat}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setStatusFilter(statusFilter === "low" ? "all" : "low")}
            className="tactile-btn px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer shrink-0"
            style={{
              backgroundColor:
                statusFilter === "low" ? "var(--danger)" : "var(--surface-well)",
              color: statusFilter === "low" ? "#FFFFFF" : "var(--ink-2)",
            }}
          >
            Sotto soglia
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter(statusFilter === "setup" ? "all" : "setup")}
            className="tactile-btn px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer shrink-0"
            style={{
              backgroundColor:
                statusFilter === "setup" ? "var(--warn)" : "var(--surface-well)",
              color: statusFilter === "setup" ? "#FFFFFF" : "var(--ink-2)",
            }}
          >
            Da calibrare
          </button>
        </div>
      </div>

      {showGcodeInput && (
        <div className="rounded-2xl apple-surface p-3.5 space-y-2">
          <form onSubmit={handleLoadGcode} className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={gcodePath}
              onChange={(e) => setGcodePath(e.target.value)}
              placeholder="Incolla percorso file .gcode o .gcode.3mf per controllo pre-stampa..."
              className="flex-1 min-w-[220px] rounded-xl apple-well px-3 py-1.5 text-xs font-mono"
            />
            <button
              type="submit"
              className="tactile-btn px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer"
              style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
            >
              Verifica
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".gcode,.gco,.3mf"
              onChange={handleFileInputChange}
              className="hidden"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
              className="tactile-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl apple-well text-xs font-medium cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
              Sfoglia
            </button>
          </form>
        </div>
      )}

      {/* Friend Balance / Overage Tracking */}
      {hasFriendDebt && (
        <div
          className="rounded-2xl border p-3.5 flex flex-wrap items-center justify-between gap-2.5 text-xs"
          style={{
            backgroundColor: "var(--danger-soft)",
            borderColor: "var(--danger)",
          }}
        >
          <div className="space-y-0.5 min-w-0">
            <div className="flex items-center gap-1.5 font-semibold" style={{ color: "var(--danger)" }}>
              <Scale className="w-4 h-4 shrink-0" />
              <span>Saldo tra amici:</span>
              <span className="tabular-nums">
                {friendBalance.net_grams_owed_to_me < 0
                  ? `Devi ${Math.abs(friendBalance.net_grams_owed_to_me).toFixed(1)}g a ${partnerName}`
                  : friendBalance.net_grams_owed_to_me > 0
                    ? `${partnerName} ti deve ${friendBalance.net_grams_owed_to_me.toFixed(1)}g`
                    : "Debiti incrociati in pari"}
                {Math.abs(netEur) >= 0.01 && (
                  <span className="ml-1.5 font-semibold">
                    (€{Math.abs(netEur).toFixed(2)})
                  </span>
                )}
              </span>
            </div>
            <p className="text-[11px] truncate" style={{ color: "var(--ink-2)" }}>
              {friendBalance.per_spool_debts
                .map(
                  (d) =>
                    `${d.spool_name}: -${d.amount_grams.toFixed(1)}g${
                      d.amount_eur ? ` (€${d.amount_eur.toFixed(2)})` : ""
                    }`,
                )
                .join(" · ")}
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => setSettleModalOpen(true)}
            className="tactile-btn px-3 py-1.5 rounded-xl font-semibold shrink-0 cursor-pointer disabled:opacity-50"
            style={{ backgroundColor: "var(--danger)", color: "#FFFFFF" }}
          >
            Compensa quota
          </button>
        </div>
      )}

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

      {/* ACE Pro 4 Bays (Overview mode) */}
      {viewMode === "overview" && (
        <div ref={gridRef} className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {[1, 2, 3, 4].map((slotNum) => {
            const spool = mountedSpools.find((s) => s.ace_slot === slotNum);
            if (spool) {
              if (hasActiveFilter && !matchesFilter(spool)) return null;
              return (
                <div key={spool.id} data-bench-bay>
                  <SpoolCard
                    spool={spool}
                    myUserId={myUserId}
                    isPrintingSlot={isPrinting && activePrintSlots.has(slotNum)}
                    onOpenModal={openEditSpoolModal}
                    onQuickConfirmNew={handleQuickConfirmNew}
                    onMountSlot={async (spoolId, slot) => {
                      setErr(null);
                      try {
                        onUpdated(await api.mountSpoolToAce(spoolId, slot));
                      } catch (e) {
                        setErr(formatUserError(e));
                      }
                    }}
                    onArchive={async (spoolId, archived) => {
                      setErr(null);
                      try {
                        onUpdated(await api.archiveSpool(spoolId, archived));
                      } catch (e) {
                        setErr(formatUserError(e));
                      }
                    }}
                  />
                </div>
              );
            }

            if (hasActiveFilter) return null;

            return (
              <div
                key={`empty-slot-${slotNum}`}
                data-bench-bay
                className="rounded-2xl border border-dashed p-4 flex items-center justify-between gap-2 text-xs"
                style={{
                  backgroundColor: "var(--surface-card)",
                  borderColor: "var(--hairline-strong)",
                }}
              >
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-full apple-well flex items-center justify-center shrink-0">
                    <Disc className="w-4 h-4" style={{ color: "var(--ink-3)" }} />
                  </div>
                  <div>
                    <span className="font-mono font-semibold block">ACE 0{slotNum}</span>
                    <span className="text-[11px]" style={{ color: "var(--ink-2)" }}>
                      Alloggiamento vuoto
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => openNewSpoolModal(slotNum)}
                  className="tactile-btn inline-flex items-center gap-1 px-3 py-1.5 rounded-xl apple-well font-medium cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
                  Carica
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Shelf / Memory tray */}
      <section
        className={`space-y-3 ${viewMode === "overview" ? "pt-3 border-t" : ""}`}
        style={{ borderColor: "var(--hairline)" }}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-[15px] font-semibold tracking-tight flex items-center gap-2">
            <PackageOpen className="w-4 h-4" style={{ color: "var(--partner)" }} />
            In Scaffale · Memoria ({filteredShelf.length})
          </h3>
          <span className="text-xs" style={{ color: "var(--ink-2)" }}>
            Bobine tolte con filamento residuo
          </span>
        </div>

        {filteredShelf.length === 0 ? (
          <div
            className="rounded-2xl border border-dashed p-5 text-center text-xs"
            style={{
              backgroundColor: "var(--surface-card)",
              borderColor: "var(--hairline-strong)",
              color: "var(--ink-2)",
            }}
          >
            {hasActiveFilter
              ? "Nessuna bobina in scaffale corrisponde ai filtri."
              : "Quando togli una bobina dall'ACE Pro con filamento rimasto, comparirà qui con le quote intatte."}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {filteredShelf.map((spool) => (
              <SpoolCard
                key={spool.id}
                spool={spool}
                myUserId={myUserId}
                onOpenModal={openEditSpoolModal}
                onQuickConfirmNew={handleQuickConfirmNew}
                onMountSlot={async (spoolId, slot) => {
                  setErr(null);
                  try {
                    onUpdated(await api.mountSpoolToAce(spoolId, slot));
                  } catch (e) {
                    setErr(formatUserError(e));
                  }
                }}
                onArchive={async (spoolId, archived) => {
                  setErr(null);
                  try {
                    onUpdated(await api.archiveSpool(spoolId, archived));
                  } catch (e) {
                    setErr(formatUserError(e));
                  }
                }}
              />
            ))}
          </div>
        )}
      </section>

      {/* Collapsible Archived Spools */}
      {archivedSpools.length > 0 && (
        <section className="space-y-2 pt-3 border-t" style={{ borderColor: "var(--hairline)" }}>
          <button
            type="button"
            onClick={() => setShowArchived((v) => !v)}
            className="w-full flex items-center justify-between text-xs font-medium py-1 cursor-pointer"
            style={{ color: "var(--ink-2)" }}
          >
            <span className="inline-flex items-center gap-2">
              <Archive className="w-3.5 h-3.5" />
              Bobine archiviate ({archivedSpools.length})
            </span>
            {showArchived ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>

          {showArchived && (
            <div className="space-y-2">
              {archivedSpools.map((spool) => {
                const rem = spool.quotas.reduce((acc, q) => acc + q.remaining_grams, 0);
                return (
                  <div
                    key={spool.id}
                    className="rounded-xl apple-surface px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="w-3 h-3 rounded-full border shrink-0"
                        style={{
                          backgroundColor: spool.color_hex,
                          borderColor: "var(--hairline-strong)",
                        }}
                      />
                      <div className="min-w-0">
                        <span className="font-medium truncate block">{spool.name}</span>
                        <span className="text-[11px] tabular-nums" style={{ color: "var(--ink-2)" }}>
                          {spool.material} · Residui {rem.toFixed(1)}g
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        setErr(null);
                        try {
                          onUpdated(await api.archiveSpool(spool.id, false));
                        } catch (e) {
                          setErr(formatUserError(e));
                        }
                      }}
                      className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1 rounded-lg apple-well shrink-0 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" style={{ color: "var(--ok)" }} />
                      Ripristina
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {settleModalOpen && hasFriendDebt && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !busy) setSettleModalOpen(false);
          }}
        >
          <div
            ref={settleDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="settle-dialog-title"
            tabIndex={-1}
            className="w-full max-w-md rounded-2xl apple-sheet p-5 space-y-3.5 text-xs focus:outline-none"
          >
            <div className="flex items-center justify-between gap-2">
              <h3
                id="settle-dialog-title"
                className="text-[15px] font-semibold flex items-center gap-2"
              >
                <Scale className="w-4 h-4" style={{ color: "var(--danger)" }} />
                Conferma compensazione quote
              </h3>
              <button
                type="button"
                disabled={busy}
                onClick={() => setSettleModalOpen(false)}
                className="tactile-btn p-1.5 rounded-lg cursor-pointer"
                style={{ color: "var(--ink-2)" }}
                aria-label="Chiudi"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p style={{ color: "var(--ink-2)" }}>
              Verranno registrati log cifrati di compensazione per riequilibrare le quote sforate:
            </p>
            <ul className="space-y-1.5 rounded-xl apple-well p-3">
              {friendBalance.per_spool_debts.map((d) => {
                const debtorName =
                  snapshot.group_members.find((m) => m.user_id === d.debtor_user_id)
                    ?.display_name ?? "Membro";
                const creditorName =
                  snapshot.group_members.find((m) => m.user_id === d.creditor_user_id)
                    ?.display_name ?? "Amico";
                return (
                  <li
                    key={d.spool_id}
                    className="flex items-center justify-between gap-2 tabular-nums"
                  >
                    <span className="truncate font-medium">{d.spool_name}</span>
                    <span className="shrink-0 font-medium" style={{ color: "var(--danger)" }}>
                      {debtorName} → {creditorName}: {d.amount_grams.toFixed(1)}g
                      {d.amount_eur ? ` (€${d.amount_eur.toFixed(2)})` : ""}
                    </span>
                  </li>
                );
              })}
            </ul>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setSettleModalOpen(false)}
                className="tactile-btn flex-1 py-2 rounded-xl apple-well font-medium cursor-pointer"
              >
                Annulla
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleSettleBalance}
                className="tactile-btn flex-1 py-2 rounded-xl font-semibold cursor-pointer disabled:opacity-50"
                style={{ backgroundColor: "var(--danger)", color: "#FFFFFF" }}
              >
                {busy ? "Registrazione..." : "Conferma compensazione"}
              </button>
            </div>
          </div>
        </div>
      )}

      <SpoolSetupModal
        open={modalOpen}
        initialTab={modalTab}
        spool={modalSpool}
        initialAceSlot={modalAceSlot}
        members={snapshot.group_members}
        myUserId={myUserId}
        defaultLowThreshold={snapshot.settings.default_low_threshold_grams}
        logs={snapshot.logs}
        onUpdated={onUpdated}
        onClose={() => setModalOpen(false)}
      />
    </div>
  );
}
