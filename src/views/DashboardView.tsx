import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  Disc,
  FileCode2,
  Layers,
  PackageOpen,
  Plus,
  X,
} from "lucide-react";
import type { BootstrapSnapshot } from "../types";
import { api } from "../lib/tauri";
import { staggerCards } from "../lib/motion";
import { SpoolCard } from "../components/SpoolCard";

interface DashboardViewProps {
  snapshot: BootstrapSnapshot;
  onUpdated: (snap: BootstrapSnapshot) => void;
}

export function DashboardView({ snapshot, onUpdated }: DashboardViewProps) {
  const gridRef = useRef<HTMLDivElement>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState("");
  const [material, setMaterial] = useState("PLA+");
  const [colorHex, setColorHex] = useState("#FF5C1B");
  const [totalGrams, setTotalGrams] = useState("1000");
  const [aceSlot, setAceSlot] = useState("1");
  const [myHalf, setMyHalf] = useState("500");
  const [gcodePath, setGcodePath] = useState("");
  const [showGcodeInput, setShowGcodeInput] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const myUserId = snapshot.session_user_id ?? "";
  const activeSpools = snapshot.spools.filter((s) => !s.archived);
  const mountedSpools = activeSpools.filter((s) => s.ace_slot !== null);
  const shelfSpools = activeSpools.filter((s) => s.ace_slot === null);

  const isPrinting = snapshot.telemetry.state === "printing";
  const activePrintSlots = new Set<number>(
    snapshot.active_gcode_map
      ? Object.keys(snapshot.active_gcode_map.slot_totals).map((idx) => Number(idx) + 1)
      : [],
  );

  useEffect(() => {
    staggerCards(gridRef.current, "[data-bench-bay]");
  }, [mountedSpools.length]);

  const handleAddSpool = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const total = Number(totalGrams) || 1000;
      const customMine = Number(myHalf);
      const snap = await api.createSpool({
        name,
        material,
        colorHex,
        initialTotalGrams: total,
        aceSlot: aceSlot === "" ? null : Number(aceSlot),
        lowThresholdGrams: snapshot.settings.default_low_threshold_grams,
        myInitialGrams: Number.isFinite(customMine) ? customMine : null,
      });
      onUpdated(snap);
      setName("");
      setShowAdd(false);
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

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

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-[#F3EFEA] flex items-center gap-2">
          <Layers className="w-4 h-4 text-[#FF5C1B]" />
          Unità ACE Pro (Slot 1–4)
        </h2>
        <div className="flex items-center gap-1.5">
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
            onClick={() => setShowAdd((v) => !v)}
            className="tactile-btn inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#FF5C1B] hover:bg-[#E54D10] text-xs font-semibold text-[#11100F] cursor-pointer"
          >
            {showAdd ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
            Nuova bobina
          </button>
        </div>
      </div>

      {showGcodeInput && (
        <form
          onSubmit={handleLoadGcode}
          className="rounded-xl border border-[#2E2A26] bg-[#181614] p-3 flex items-center gap-2"
        >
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
        </form>
      )}

      {showAdd && (
        <form
          onSubmit={handleAddSpool}
          className="rounded-xl border border-[#2E2A26] bg-[#181614] p-3.5 space-y-3 text-xs"
        >
          <div className="grid grid-cols-2 gap-2.5">
            <label className="space-y-1">
              <span className="text-[#A8A095]">Nome bobina</span>
              <input
                type="text"
                required
                placeholder="es. Anycubic PLA+ Nero"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-lg bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-1.5 text-[#F3EFEA]"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#A8A095]">Materiale</span>
              <input
                type="text"
                required
                value={material}
                onChange={(e) => setMaterial(e.target.value)}
                className="w-full rounded-lg bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-1.5 text-[#F3EFEA]"
              />
            </label>
          </div>

          <div className="grid grid-cols-4 gap-2">
            <label className="space-y-1">
              <span className="text-[#A8A095]">Colore</span>
              <input
                type="color"
                value={colorHex}
                onChange={(e) => setColorHex(e.target.value)}
                className="w-full h-8 rounded-lg bg-[#0C0B0A] border border-[#2E2A26] p-0.5 cursor-pointer"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#A8A095]">Totale (g)</span>
              <input
                type="number"
                min={50}
                value={totalGrams}
                onChange={(e) => {
                  setTotalGrams(e.target.value);
                  const n = Number(e.target.value);
                  if (Number.isFinite(n)) setMyHalf(String(Math.round(n / 2)));
                }}
                className="w-full rounded-lg bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-1.5 font-mono text-[#F3EFEA] tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#A8A095]">Tua quota (g)</span>
              <input
                type="number"
                min={0}
                value={myHalf}
                onChange={(e) => setMyHalf(e.target.value)}
                className="w-full rounded-lg bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-1.5 font-mono text-[#F3EFEA] tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#A8A095]">Posizione</span>
              <select
                value={aceSlot}
                onChange={(e) => setAceSlot(e.target.value)}
                className="w-full rounded-lg bg-[#0C0B0A] border border-[#2E2A26] px-2 py-1.5 text-[#F3EFEA]"
              >
                <option value="">In Scaffale</option>
                <option value="1">ACE #1</option>
                <option value="2">ACE #2</option>
                <option value="3">ACE #3</option>
                <option value="4">ACE #4</option>
              </select>
            </label>
          </div>

          <button
            type="submit"
            disabled={busy}
            className="tactile-btn w-full py-2 rounded-lg bg-[#FF5C1B] hover:bg-[#E54D10] disabled:opacity-50 text-[#11100F] font-semibold cursor-pointer"
          >
            {busy ? "Salvataggio..." : "Aggiungi bobina divisa"}
          </button>
        </form>
      )}

      {err && (
        <div className="rounded-lg border border-[#F04438]/40 bg-[#F04438]/10 p-2.5 text-xs text-[#FCA5A5]">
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
                  onUpdateSlot={async (spoolId, slot, thr) => {
                    onUpdated(
                      await api.updateSpool({
                        spoolId,
                        aceSlot: slot,
                        lowThresholdGrams: thr,
                        archived: false,
                      }),
                    );
                  }}
                  onMountSlot={async (spoolId, slot) => {
                    onUpdated(await api.mountSpoolToAce(spoolId, slot));
                  }}
                  onArchive={async (spoolId, archived) => {
                    onUpdated(await api.archiveSpool(spoolId, archived));
                  }}
                  onManualAdjust={async (spoolId, targetUserId, gramsDeltaDeduct, notes) => {
                    onUpdated(
                      await api.adjustSpoolManual({
                        spoolId,
                        targetUserId,
                        gramsDeltaDeduct,
                        notes,
                      }),
                    );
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
                  <Disc className="w-4 h-4 text-[#787168]" />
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
                onClick={() => {
                  setAceSlot(String(slotNum));
                  setShowAdd(true);
                }}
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
                onUpdateSlot={async (spoolId, slot, thr) => {
                  onUpdated(
                    await api.updateSpool({
                      spoolId,
                      aceSlot: slot,
                      lowThresholdGrams: thr,
                      archived: false,
                    }),
                  );
                }}
                onMountSlot={async (spoolId, slot) => {
                  onUpdated(await api.mountSpoolToAce(spoolId, slot));
                }}
                onArchive={async (spoolId, archived) => {
                  onUpdated(await api.archiveSpool(spoolId, archived));
                }}
                onManualAdjust={async (spoolId, targetUserId, gramsDeltaDeduct, notes) => {
                  onUpdated(
                    await api.adjustSpoolManual({
                      spoolId,
                      targetUserId,
                      gramsDeltaDeduct,
                      notes,
                    }),
                  );
                }}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
