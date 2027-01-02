import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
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
  Trash2,
  X,
} from "lucide-react";
import type { BootstrapSnapshot, Spool } from "../types";
import { api } from "../lib/tauri";
import { staggerCards } from "../lib/motion";
import { SpoolCard } from "../components/SpoolCard";
import { SpoolSetupModal, type SpoolModalTab } from "../components/SpoolSetupModal";

interface DashboardViewProps {
  snapshot: BootstrapSnapshot;
  onUpdated: (snap: BootstrapSnapshot) => void;
}

export function DashboardView({ snapshot, onUpdated }: DashboardViewProps) {
  const gridRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [modalTab, setModalTab] = useState<SpoolModalTab>("new");
  const [modalSpool, setModalSpool] = useState<Spool | null>(null);
  const [modalAceSlot, setModalAceSlot] = useState<number | null>(1);

  const [gcodePath, setGcodePath] = useState("");
  const [showGcodeInput, setShowGcodeInput] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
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

  const isPrinting = snapshot.telemetry.state === "printing";
  const activePrintSlots = new Set<number>(
    snapshot.active_gcode_map
      ? Object.keys(snapshot.active_gcode_map.slot_totals).map((idx) => Number(idx) + 1)
      : [],
  );

  useEffect(() => {
    staggerCards(gridRef.current, "[data-bench-bay]");
  }, [mountedSpools.length]);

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
      setErr(String(e));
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
      setErr(String(e));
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
      setErr(String(e));
    }
  };

  const handleSettleBalance = async () => {
    setErr(null);
    setBusy(true);
    try {
      onUpdated(await api.settleFriendBalance(null));
      setSettleModalOpen(false);
    } catch (e) {
      setErr(String(e));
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

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-[#F3EFEA] flex items-center gap-2">
          <Layers className="w-4 h-4 text-[#FF5C1B]" />
          Unità ACE Pro (Slot 1–4)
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
                  setErr(String(e));
                }
              }}
              className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#181614] hover:bg-[#1E1B18] border border-[#2E2A26] text-xs font-medium text-[#FCA5A5] cursor-pointer"
              title="Rimuovi G-code attivo"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Pulisci G-code
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowGcodeInput((v) => !v)}
            className="tactile-btn inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#181614] hover:bg-[#1E1B18] border border-[#2E2A26] text-xs font-medium text-[#E6DFD6] cursor-pointer"
          >
            <FileCode2 className="w-3.5 h-3.5 text-[#5BC0EB]" />
            G-code
          </button>
          <button
            type="button"
            onClick={() => openNewSpoolModal(1)}
            className="tactile-btn inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#FF5C1B] hover:bg-[#E54D10] text-xs font-semibold text-[#11100F] cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Nuova bobina
          </button>
        </div>
      </div>

      {showGcodeInput && (
        <div className="rounded-xl border border-[#2E2A26] bg-[#181614] p-3 space-y-2">
          <form onSubmit={handleLoadGcode} className="flex items-center gap-2">
            <input
              type="text"
              value={gcodePath}
              onChange={(e) => setGcodePath(e.target.value)}
              placeholder="Incolla percorso file .gcode per controllo pre-stampa..."
              className="flex-1 rounded-lg bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-1.5 text-xs font-mono text-[#F3EFEA]"
            />
            <button
              type="submit"
              className="tactile-btn px-3 py-1.5 rounded-lg bg-[#5BC0EB] text-[#11100F] text-xs font-semibold cursor-pointer"
            >
              Verifica
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".gcode,.gco"
              onChange={handleFileInputChange}
              className="hidden"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
              className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#1E1B18] hover:bg-[#26221E] border border-[#2E2A26] text-xs text-[#E6DFD6] cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5 text-[#FF5C1B]" />
              Sfoglia
            </button>
          </form>
        </div>
      )}

      {/* Friend Balance / Overage Tracking */}
      {hasFriendDebt && (
        <div className="rounded-2xl border border-[#F04438]/50 bg-[#F04438]/10 p-3.5 flex flex-wrap items-center justify-between gap-2.5 text-xs">
          <div className="space-y-0.5 min-w-0">
            <div className="flex items-center gap-1.5 font-semibold text-[#FECACA]">
              <Scale className="w-4 h-4 text-[#F04438] shrink-0" />
              <span>Saldo tra amici:</span>
              <span className="font-mono tabular-nums text-[#F04438]">
                {friendBalance.net_grams_owed_to_me < 0
                  ? `Devi ${Math.abs(friendBalance.net_grams_owed_to_me).toFixed(1)}g a ${partnerName}`
                  : friendBalance.net_grams_owed_to_me > 0
                    ? `${partnerName} ti deve ${friendBalance.net_grams_owed_to_me.toFixed(1)}g`
                    : "Debiti incrociati in pari"}
              </span>
            </div>
            <p className="text-[11px] text-[#FCA5A5]/90 truncate">
              {friendBalance.per_spool_debts
                .map((d) => `${d.spool_name}: -${d.amount_grams.toFixed(1)}g`)
                .join(" · ")}
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => setSettleModalOpen(true)}
            className="tactile-btn px-3 py-1.5 rounded-lg bg-[#F04438] hover:bg-[#DC2626] disabled:opacity-50 text-white font-semibold shrink-0 cursor-pointer"
          >
            Compensa quota
          </button>
        </div>
      )}

      {err && (
        <div
          role="alert"
          className="rounded-lg border border-[#F04438]/40 bg-[#F04438]/10 p-2.5 text-xs text-[#FECACA]"
        >
          {err}
        </div>
      )}

      {/* 4 ACE Pro Physical Bays (2x2 on desktop, 1-col narrow) */}
      <div ref={gridRef} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {[1, 2, 3, 4].map((slotNum) => {
          const spool = mountedSpools.find((s) => s.ace_slot === slotNum);
          if (spool) {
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
                      setErr(String(e));
                    }
                  }}
                  onArchive={async (spoolId, archived) => {
                    setErr(null);
                    try {
                      onUpdated(await api.archiveSpool(spoolId, archived));
                    } catch (e) {
                      setErr(String(e));
                    }
                  }}
                />
              </div>
            );
          }

          return (
            <div
              key={`empty-slot-${slotNum}`}
              data-bench-bay
              className="rounded-2xl border border-dashed border-[#2E2A26] bg-[#181614] p-3.5 flex items-center justify-between gap-2 text-xs"
            >
              <div className="flex items-center gap-2.5 text-[#A8A095]">
                <div className="w-10 h-10 rounded-full border border-dashed border-[#37322D] bg-[#0C0B0A] flex items-center justify-center shrink-0">
                  <Disc className="w-4 h-4 text-[#908980]" />
                </div>
                <div>
                  <span className="font-mono font-semibold text-[#F3EFEA] block">
                    ACE 0{slotNum}
                  </span>
                  <span className="text-[11px] text-[#A8A095]">Alloggiamento vuoto</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => openNewSpoolModal(slotNum)}
                className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#1E1B18] hover:bg-[#26221E] border border-[#2E2A26] text-[#E6DFD6] cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 text-[#FF5C1B]" /> Carica
              </button>
            </div>
          );
        })}
      </div>

      {/* Shelf / Memory tray for removed spools */}
      <section className="space-y-2.5 pt-2 border-t border-[#2E2A26]">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#F3EFEA] flex items-center gap-2">
            <PackageOpen className="w-4 h-4 text-[#5BC0EB]" />
            In Scaffale · Memoria ({shelfSpools.length})
          </h2>
          <span className="text-[11px] text-[#A8A095]">
            Bobine tolte con filamento residuo
          </span>
        </div>

        {shelfSpools.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[#2E2A26] bg-[#181614] p-4 text-center text-xs text-[#A8A095]">
            Quando togli una bobina dall&apos;ACE Pro con filamento rimasto, comparirà qui con le quote intatte.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {shelfSpools.map((spool) => (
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
                    setErr(String(e));
                  }
                }}
                onArchive={async (spoolId, archived) => {
                  setErr(null);
                  try {
                    onUpdated(await api.archiveSpool(spoolId, archived));
                  } catch (e) {
                    setErr(String(e));
                  }
                }}
              />
            ))}
          </div>
        )}
      </section>

      {/* Collapsible Archived Spools section */}
      {archivedSpools.length > 0 && (
        <section className="space-y-2 pt-2 border-t border-[#2E2A26]">
          <button
            type="button"
            onClick={() => setShowArchived((v) => !v)}
            className="w-full flex items-center justify-between text-xs font-medium text-[#A8A095] hover:text-[#F3EFEA] py-1 cursor-pointer"
          >
            <span className="inline-flex items-center gap-2">
              <Archive className="w-3.5 h-3.5" />
              Bobine archiviate ({archivedSpools.length})
            </span>
            {showArchived ? (
              <ChevronUp className="w-4 h-4" />
            ) : (
              <ChevronDown className="w-4 h-4" />
            )}
          </button>

          {showArchived && (
            <div className="space-y-2">
              {archivedSpools.map((spool) => {
                const rem = spool.quotas.reduce((acc, q) => acc + q.remaining_grams, 0);
                return (
                  <div
                    key={spool.id}
                    className="rounded-xl border border-[#2E2A26] bg-[#181614] px-3 py-2.5 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="w-3 h-3 rounded-full border border-white/20 shrink-0"
                        style={{ backgroundColor: spool.color_hex }}
                      />
                      <div className="min-w-0">
                        <span className="font-medium text-[#F3EFEA] truncate block">
                          {spool.name}
                        </span>
                        <span className="font-mono text-[11px] text-[#A8A095] tabular-nums">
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
                          setErr(String(e));
                        }
                      }}
                      className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#1E1B18] hover:bg-[#26221E] border border-[#2E2A26] text-[#E6DFD6] shrink-0 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3 text-[#34D399]" />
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
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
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
            className="w-full max-w-md rounded-2xl border border-[#2E2A26] bg-[#181614] p-4 space-y-3.5 text-xs focus:outline-none"
          >
            <div className="flex items-center justify-between gap-2">
              <h3
                id="settle-dialog-title"
                className="text-sm font-semibold text-[#F3EFEA] flex items-center gap-2"
              >
                <Scale className="w-4 h-4 text-[#F04438]" />
                Conferma compensazione quote
              </h3>
              <button
                type="button"
                disabled={busy}
                onClick={() => setSettleModalOpen(false)}
                className="tactile-btn p-1.5 rounded-lg text-[#A8A095] hover:text-[#F3EFEA] cursor-pointer"
                aria-label="Chiudi"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[#A8A095]">
              Verranno registrati log cifrati di compensazione per riequilibrare le quote sforate:
            </p>
            <ul className="space-y-1.5 rounded-xl border border-[#2E2A26] bg-[#0C0B0A] p-3">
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
                    className="flex items-center justify-between gap-2 font-mono tabular-nums"
                  >
                    <span className="text-[#E6DFD6] truncate">{d.spool_name}</span>
                    <span className="text-[#FCA5A5] shrink-0">
                      {debtorName} → {creditorName}: {d.amount_grams.toFixed(1)}g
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
                className="tactile-btn flex-1 py-2 rounded-xl bg-[#0C0B0A] border border-[#2E2A26] text-[#E6DFD6] cursor-pointer"
              >
                Annulla
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleSettleBalance}
                className="tactile-btn flex-1 py-2 rounded-xl bg-[#F04438] hover:bg-[#DC2626] disabled:opacity-50 text-white font-semibold cursor-pointer"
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
        onUpdated={onUpdated}
        onClose={() => setModalOpen(false)}
      />
    </div>
  );
}
