import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { Session } from "@supabase/supabase-js";
import {
  Disc,
  History,
  Layers,
  LogOut,
  PackageOpen,
  Plus,
  Radio,
  RefreshCw,
  UserPlus,
  Users,
} from "lucide-react";
import { supabase } from "./lib/supabase";
import { bytesToBase64, deriveGroupKey } from "./lib/crypto";
import { staggerCards } from "./lib/motion";
import type {
  ActivePrintClaim,
  EncryptedPrintLogRow,
  GroupMember,
  GroupRecord,
  PrintAssignment,
  SpoolRow,
} from "./types";
import { LoginView } from "./views/LoginView";
import { HistoryView } from "./views/HistoryView";
import { LivePrintCard } from "./components/LivePrintCard";
import { SpoolCard } from "./components/SpoolCard";
import { QuickActionModal } from "./components/QuickActionModal";

type Tab = "spools" | "history";

const SESSION_PASS_KEY = "spoolsplit_web_pass_";

export function App() {
  const bayGridRef = useRef<HTMLDivElement>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [groups, setGroups] = useState<GroupRecord[]>([]);
  const [activeGroup, setActiveGroup] = useState<GroupRecord | null>(null);
  const [members, setMembers] = useState<GroupMember[]>([]);
  const [spools, setSpools] = useState<SpoolRow[]>([]);
  const [claim, setClaim] = useState<ActivePrintClaim | null>(null);
  const [logs, setLogs] = useState<EncryptedPrintLogRow[]>([]);

  const [groupKey, setGroupKey] = useState<CryptoKey | null>(null);
  const [tab, setTab] = useState<Tab>("spools");
  const [realtimeConnected, setRealtimeConnected] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [modalTab, setModalTab] = useState<"new_spool" | "adjust">("new_spool");
  const [modalSpool, setModalSpool] = useState<SpoolRow | null>(null);
  const [modalAceSlot, setModalAceSlot] = useState<number | null>(null);

  const [onboardMode, setOnboardMode] = useState<"create" | "join">("create");
  const [groupNameInput, setGroupNameInput] = useState("Kobra 3 Condivisa");
  const [displayNameInput, setDisplayNameInput] = useState("");
  const [inviteCodeInput, setInviteCodeInput] = useState("");
  const [onboardPassphrase, setOnboardPassphrase] = useState("");
  const [onboardBusy, setOnboardBusy] = useState(false);
  const [onboardErr, setOnboardErr] = useState<string | null>(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setAuthReady(true);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      if (!nextSession) {
        setGroupKey(null);
      }
    });
    return () => {
      sub.subscription.unsubscribe();
    };
  }, []);

  const loadGroupData = useCallback(async (groupId: string) => {
    const [grpRes, membersRes, spoolsRes, claimRes, logsRes] = await Promise.all([
      supabase
        .from("groups")
        .select(
          "id,name,invite_code,kdf_salt,created_by,created_at,connected_printer_name,connected_printer_online,ace_slots_snapshot",
        )
        .eq("id", groupId)
        .maybeSingle(),
      supabase
        .from("group_members")
        .select("group_id,user_id,display_name,role,joined_at")
        .eq("group_id", groupId),
      supabase
        .from("spools")
        .select(
          "id,group_id,name,material,color_hex,initial_total_grams,ace_slot,last_ace_slot,ace_sku,source,low_threshold_grams,archived,updated_at,spool_quotas(id,group_id,spool_id,user_id,initial_grams,remaining_grams,updated_at)",
        )
        .eq("group_id", groupId)
        .order("updated_at", { ascending: false }),
      supabase
        .from("active_print_claim")
        .select(
          "group_id,cloud_project_id,filename,claimed_by_user_id,split_mode,status,progress_percent,current_layer,total_layers,grams_used_so_far,estimated_total_grams,spool_id,updated_at",
        )
        .eq("group_id", groupId)
        .maybeSingle(),
      supabase
        .from("encrypted_print_logs")
        .select(
          "id,group_id,spool_id,user_id,status,grams_deducted,encrypted_payload,nonce,cloud_project_id,created_at",
        )
        .eq("group_id", groupId)
        .order("created_at", { ascending: false })
        .limit(100),
    ]);

    if (grpRes.data) setActiveGroup(grpRes.data as GroupRecord);
    if (membersRes.data) setMembers(membersRes.data as GroupMember[]);
    if (spoolsRes.data) setSpools(spoolsRes.data as SpoolRow[]);
    if (claimRes.data !== undefined) setClaim(claimRes.data as ActivePrintClaim | null);
    if (logsRes.data) setLogs(logsRes.data as EncryptedPrintLogRow[]);
  }, []);

  const loadGroupsAndRestore = useCallback(async () => {
    if (!session) return;
    setRefreshing(true);
    try {
      const { data: grpList } = await supabase
        .from("groups")
        .select(
          "id,name,invite_code,kdf_salt,created_by,created_at,connected_printer_name,connected_printer_online,ace_slots_snapshot",
        )
        .order("created_at", { ascending: true });

      const list = (grpList ?? []) as GroupRecord[];
      setGroups(list);

      const selected =
        (activeGroup && list.find((g) => g.id === activeGroup.id)) ?? list[0] ?? null;
      setActiveGroup(selected);

      if (selected) {
        await loadGroupData(selected.id);
        const savedPass = sessionStorage.getItem(`${SESSION_PASS_KEY}${selected.id}`);
        if (savedPass && !groupKey) {
          deriveGroupKey(savedPass, selected.kdf_salt)
            .then(setGroupKey)
            .catch(() => sessionStorage.removeItem(`${SESSION_PASS_KEY}${selected.id}`));
        }
      }
    } finally {
      setRefreshing(false);
    }
  }, [session, activeGroup, groupKey, loadGroupData]);

  useEffect(() => {
    if (session) {
      loadGroupsAndRestore();
    }
  }, [session]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!session || !activeGroup) return;

    const gid = activeGroup.id;
    const channel = supabase
      .channel(`spoolsplit-live-${gid}`)
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "groups", filter: `id=eq.${gid}` },
        (payload) => {
          if (payload.new && typeof payload.new === "object") {
            setActiveGroup(payload.new as GroupRecord);
          }
        },
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "spools", filter: `group_id=eq.${gid}` },
        () => loadGroupData(gid),
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "spool_quotas", filter: `group_id=eq.${gid}` },
        () => loadGroupData(gid),
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "active_print_claim", filter: `group_id=eq.${gid}` },
        (payload) => {
          if (payload.new && typeof payload.new === "object") {
            setClaim(payload.new as ActivePrintClaim);
          } else {
            loadGroupData(gid);
          }
        },
      )
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "encrypted_print_logs",
          filter: `group_id=eq.${gid}`,
        },
        () => loadGroupData(gid),
      )
      .subscribe((status) => {
        setRealtimeConnected(status === "SUBSCRIBED");
      });

    return () => {
      setRealtimeConnected(false);
      supabase.removeChannel(channel);
    };
  }, [session, activeGroup?.id, loadGroupData]);

  const activeSpoolsCount = spools.filter((s) => !s.archived && s.ace_slot !== null).length;
  useEffect(() => {
    if (activeGroup && tab === "spools") {
      staggerCards(bayGridRef.current, "[data-bench-bay]");
    }
  }, [activeGroup?.id, tab, activeSpoolsCount]);

  const handleGroupOnboard = async (e: FormEvent) => {
    e.preventDefault();
    setOnboardErr(null);
    setOnboardBusy(true);
    try {
      if (onboardMode === "create") {
        const saltBytes = new Uint8Array(16);
        crypto.getRandomValues(saltBytes);
        const kdfSalt = bytesToBase64(saltBytes);
        const { data: grp, error } = await supabase.rpc("create_group_with_owner", {
          p_name: groupNameInput.trim(),
          p_kdf_salt: kdfSalt,
          p_display_name: displayNameInput.trim(),
        });
        if (error) throw new Error(error.message);
        const created = grp as GroupRecord;
        const key = await deriveGroupKey(onboardPassphrase, created.kdf_salt);
        setGroupKey(key);
        sessionStorage.setItem(`${SESSION_PASS_KEY}${created.id}`, onboardPassphrase);
      } else {
        const { data: grp, error } = await supabase.rpc("join_group_by_invite", {
          p_invite_code: inviteCodeInput.trim().toUpperCase(),
          p_display_name: displayNameInput.trim(),
        });
        if (error) throw new Error(error.message);
        const joined = grp as GroupRecord;
        const key = await deriveGroupKey(onboardPassphrase, joined.kdf_salt);
        setGroupKey(key);
        sessionStorage.setItem(`${SESSION_PASS_KEY}${joined.id}`, onboardPassphrase);
      }
      setOnboardPassphrase("");
      await loadGroupsAndRestore();
    } catch (err) {
      setOnboardErr(String(err));
    } finally {
      setOnboardBusy(false);
    }
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#11100F] flex items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-3">
          <div className="h-9 w-36 rounded-xl bg-[#181614] border border-[#2E2A26] animate-pulse" />
          <div className="h-28 w-full rounded-2xl bg-[#181614] border border-[#2E2A26] animate-pulse" />
          <div className="h-36 w-full rounded-2xl bg-[#181614] border border-[#2E2A26] animate-pulse" />
        </div>
      </div>
    );
  }

  if (!session) {
    return <LoginView />;
  }

  const myUserId = session.user.id;
  const partnerName =
    members.find((m) => m.user_id !== myUserId)?.display_name ?? "Amico";
  const activeSpools = spools.filter((s) => !s.archived);
  const mountedSpools = activeSpools.filter((s) => s.ace_slot !== null);
  const shelfSpools = activeSpools.filter((s) => s.ace_slot === null);

  const handleUpdateClaim = async (assignment: PrintAssignment) => {
    if (!activeGroup) return;
    const partnerUid = members.find((m) => m.user_id !== myUserId)?.user_id ?? myUserId;
    const claimedUid = assignment === "partner_user" ? partnerUid : myUserId;
    const splitMode = assignment === "split5050" ? "shared_50_50" : "owner";

    const { data, error } = await supabase.rpc("upsert_active_print_claim", {
      p_group_id: activeGroup.id,
      p_cloud_project_id: claim?.cloud_project_id ?? null,
      p_filename: claim?.filename ?? null,
      p_claimed_by_user_id: claimedUid,
      p_split_mode: splitMode,
    });
    if (!error && data) {
      setClaim(data as ActivePrintClaim);
    }
  };

  const handleMoveSlot = async (spoolId: string, newAceSlot: number | null) => {
    if (!activeGroup) return;
    await supabase.rpc("move_spool_slot", {
      p_spool_id: spoolId,
      p_new_ace_slot: newAceSlot,
    });
    await loadGroupData(activeGroup.id);
  };

  const handleArchiveSpool = async (spoolId: string) => {
    if (!activeGroup) return;
    await supabase
      .from("spools")
      .update({ archived: true, ace_slot: null })
      .eq("id", spoolId);
    await loadGroupData(activeGroup.id);
  };

  const handleUnlockKey = (key: CryptoKey, rememberInSession: boolean, passphrase: string) => {
    setGroupKey(key);
    if (rememberInSession && activeGroup) {
      sessionStorage.setItem(`${SESSION_PASS_KEY}${activeGroup.id}`, passphrase);
    }
  };

  const handleLockKey = () => {
    setGroupKey(null);
    if (activeGroup) {
      sessionStorage.removeItem(`${SESSION_PASS_KEY}${activeGroup.id}`);
    }
  };

  return (
    <div className="min-h-screen bg-[#11100F] text-[#F3EFEA] pb-24 sm:pb-8">
      {/* Top Bench Bar */}
      <header className="sticky top-0 z-30 border-b border-[#2E2A26] bg-[#11100F]/95 px-4 py-2.5">
        <div className="max-w-4xl mx-auto flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <svg viewBox="0 0 28 28" className="w-7 h-7 shrink-0" aria-hidden="true">
              <rect
                x="1"
                y="1"
                width="26"
                height="26"
                rx="6"
                fill="#181614"
                stroke="#2E2A26"
                strokeWidth="1.25"
              />
              <path
                d="M 14 21 A 7 7 0 0 1 14 7"
                fill="none"
                stroke="#FF5C1B"
                strokeWidth="2.4"
                strokeLinecap="round"
              />
              <path
                d="M 14 21 A 7 7 0 0 0 14 7"
                fill="none"
                stroke="#5BC0EB"
                strokeWidth="2.4"
                strokeLinecap="round"
              />
              <circle cx="14" cy="14" r="2.2" fill="#F3EFEA" />
            </svg>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-sm tracking-tight">SpoolSplit</span>
                <span
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-mono font-medium border ${
                    realtimeConnected
                      ? "bg-[#34D399]/15 border-[#34D399]/40 text-[#6EE7B7]"
                      : "bg-[#181614] border-[#2E2A26] text-[#A8A095]"
                  }`}
                >
                  <Radio className="w-2.5 h-2.5" />
                  {realtimeConnected ? "Live" : "Sync"}
                </span>
              </div>
              {activeGroup && (
                <p className="text-[11px] text-[#A8A095] truncate">{activeGroup.name}</p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <nav className="hidden sm:inline-flex rounded-xl bg-[#0C0B0A] p-0.5 border border-[#2E2A26] mr-1">
              <button
                type="button"
                onClick={() => setTab("spools")}
                className={`tactile-btn inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium cursor-pointer ${
                  tab === "spools"
                    ? "bg-[#1E1B18] text-[#F3EFEA] border border-[#433D37]"
                    : "text-[#A8A095] border border-transparent"
                }`}
              >
                <Disc className="w-3.5 h-3.5 text-[#FF5C1B]" /> Bobine
              </button>
              <button
                type="button"
                onClick={() => setTab("history")}
                className={`tactile-btn inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium cursor-pointer ${
                  tab === "history"
                    ? "bg-[#1E1B18] text-[#F3EFEA] border border-[#433D37]"
                    : "text-[#A8A095] border border-transparent"
                }`}
              >
                <History className="w-3.5 h-3.5" /> Storico
              </button>
            </nav>

            {activeGroup && (
              <button
                type="button"
                onClick={() => {
                  setModalTab("new_spool");
                  setModalSpool(null);
                  setModalAceSlot(1);
                  setModalOpen(true);
                }}
                className="tactile-btn hidden sm:inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#FF5C1B] hover:bg-[#E54D10] text-xs font-semibold text-[#11100F] cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Nuova
              </button>
            )}

            <button
              type="button"
              onClick={() =>
                activeGroup ? loadGroupData(activeGroup.id) : loadGroupsAndRestore()
              }
              className="tactile-btn p-2 rounded-xl bg-[#181614] hover:bg-[#1E1B18] border border-[#2E2A26] text-[#E6DFD6] cursor-pointer"
              title="Aggiorna dati"
              aria-label="Aggiorna dati"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? "animate-spin" : ""}`} />
            </button>

            <button
              type="button"
              onClick={() => supabase.auth.signOut()}
              className="tactile-btn p-2 rounded-xl bg-[#181614] hover:bg-[#1E1B18] border border-[#2E2A26] text-[#A8A095] hover:text-[#F3EFEA] cursor-pointer"
              title="Esci"
              aria-label="Esci"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-4xl mx-auto p-4 space-y-4">
        {groups.length > 1 && (
          <select
            value={activeGroup?.id ?? ""}
            onChange={(e) => {
              const g = groups.find((x) => x.id === e.target.value) ?? null;
              setActiveGroup(g);
              setGroupKey(null);
              if (g) loadGroupData(g.id);
            }}
            className="w-full sm:w-auto rounded-xl bg-[#181614] border border-[#2E2A26] px-3 py-2 text-xs text-[#F3EFEA]"
          >
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        )}

        {!activeGroup ? (
          <form
            onSubmit={handleGroupOnboard}
            className="max-w-md mx-auto rounded-2xl border border-[#2E2A26] bg-[#181614] p-4 space-y-3.5 text-xs"
          >
            <h2 className="text-sm font-semibold text-[#F3EFEA]">
              Configura il gruppo condiviso
            </h2>

            <div className="grid grid-cols-2 rounded-xl bg-[#0C0B0A] p-0.5 border border-[#2E2A26]">
              <button
                type="button"
                onClick={() => setOnboardMode("create")}
                className={`tactile-btn py-1.5 rounded-lg font-medium flex items-center justify-center gap-1 cursor-pointer ${
                  onboardMode === "create"
                    ? "bg-[#1E1B18] text-[#F3EFEA] border border-[#433D37]"
                    : "text-[#A8A095] border border-transparent"
                }`}
              >
                <Users className="w-3.5 h-3.5" /> Crea gruppo
              </button>
              <button
                type="button"
                onClick={() => setOnboardMode("join")}
                className={`tactile-btn py-1.5 rounded-lg font-medium flex items-center justify-center gap-1 cursor-pointer ${
                  onboardMode === "join"
                    ? "bg-[#1E1B18] text-[#F3EFEA] border border-[#433D37]"
                    : "text-[#A8A095] border border-transparent"
                }`}
              >
                <UserPlus className="w-3.5 h-3.5" /> Unisciti
              </button>
            </div>

            {onboardMode === "create" ? (
              <label className="block space-y-1">
                <span className="text-[#A8A095]">Nome gruppo</span>
                <input
                  type="text"
                  required
                  value={groupNameInput}
                  onChange={(e) => setGroupNameInput(e.target.value)}
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 text-[#F3EFEA]"
                />
              </label>
            ) : (
              <label className="block space-y-1">
                <span className="text-[#A8A095]">Codice invito</span>
                <input
                  type="text"
                  required
                  value={inviteCodeInput}
                  onChange={(e) => setInviteCodeInput(e.target.value.toUpperCase())}
                  placeholder="es. A1B2C3D4"
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 font-mono uppercase text-[#F3EFEA]"
                />
              </label>
            )}

            <label className="block space-y-1">
              <span className="text-[#A8A095]">Il tuo nome</span>
              <input
                type="text"
                required
                placeholder="es. Marco"
                value={displayNameInput}
                onChange={(e) => setDisplayNameInput(e.target.value)}
                className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 text-[#F3EFEA]"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[#A8A095]">Passphrase condivisa E2EE</span>
              <input
                type="password"
                required
                minLength={4}
                value={onboardPassphrase}
                onChange={(e) => setOnboardPassphrase(e.target.value)}
                placeholder="Frase segreta scelta tra voi due"
                className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 text-[#F3EFEA]"
              />
            </label>

            <button
              type="submit"
              disabled={onboardBusy}
              className="tactile-btn w-full py-2.5 rounded-xl bg-[#FF5C1B] hover:bg-[#E54D10] disabled:opacity-50 text-sm font-semibold text-[#11100F] cursor-pointer"
            >
              {onboardBusy
                ? "Configurazione..."
                : onboardMode === "create"
                  ? "Crea gruppo"
                  : "Unisciti al gruppo"}
            </button>

            {onboardErr && (
              <p className="rounded-xl border border-[#F04438]/40 bg-[#F04438]/10 p-2 text-[#FECACA]">
                {onboardErr}
              </p>
            )}
          </form>
        ) : (
          <>
            <LivePrintCard
              group={activeGroup}
              spools={spools}
              claim={claim}
              members={members}
              myUserId={myUserId}
              partnerName={partnerName}
              onUpdateClaim={handleUpdateClaim}
            />

            {tab === "spools" ? (
              <div className="space-y-4">
                <section className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-[#F3EFEA] flex items-center gap-2">
                      <Layers className="w-4 h-4 text-[#FF5C1B]" />
                      Unità ACE Pro (Slot 1–4)
                    </h2>
                  </div>

                  <div ref={bayGridRef} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {[1, 2, 3, 4].map((slotNum) => {
                      const spool = mountedSpools.find((s) => s.ace_slot === slotNum);
                      if (spool) {
                        return (
                          <div key={spool.id} data-bench-bay>
                            <SpoolCard
                              spool={spool}
                              members={members}
                              myUserId={myUserId}
                              isPrintingSlot={
                                claim?.status === "printing" && claim.spool_id === spool.id
                              }
                              onQuickAdjust={(sp) => {
                                setModalTab("adjust");
                                setModalSpool(sp);
                                setModalOpen(true);
                              }}
                              onMoveSlot={handleMoveSlot}
                              onArchive={handleArchiveSpool}
                            />
                          </div>
                        );
                      }
                      return (
                        <div
                          key={`empty-ace-${slotNum}`}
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
                              <span className="text-[11px] text-[#A8A095]">
                                Alloggiamento vuoto
                              </span>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setModalTab("new_spool");
                              setModalSpool(null);
                              setModalAceSlot(slotNum);
                              setModalOpen(true);
                            }}
                            className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#1E1B18] hover:bg-[#26221E] border border-[#2E2A26] text-[#E6DFD6] cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5 text-[#FF5C1B]" /> Carica
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </section>

                <section className="space-y-2.5 pt-2 border-t border-[#2E2A26]">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-[#F3EFEA] flex items-center gap-2">
                      <PackageOpen className="w-4 h-4 text-[#5BC0EB]" />
                      In Scaffale · Memoria ({shelfSpools.length})
                    </h2>
                    <span className="text-[11px] text-[#A8A095]">Tolte dall&apos;ACE</span>
                  </div>

                  {shelfSpools.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-[#2E2A26] bg-[#181614] p-5 text-center text-xs text-[#A8A095]">
                      Le bobine tolte dall&apos;ACE Pro con filamento residuo restano qui con le quote intatte.
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {shelfSpools.map((spool) => (
                        <SpoolCard
                          key={spool.id}
                          spool={spool}
                          members={members}
                          myUserId={myUserId}
                          onQuickAdjust={(sp) => {
                            setModalTab("adjust");
                            setModalSpool(sp);
                            setModalOpen(true);
                          }}
                          onMoveSlot={handleMoveSlot}
                          onArchive={handleArchiveSpool}
                        />
                      ))}
                    </div>
                  )}
                </section>
              </div>
            ) : (
              <HistoryView
                group={activeGroup}
                logs={logs}
                spools={spools}
                members={members}
                groupKey={groupKey}
                onUnlockKey={handleUnlockKey}
                onLockKey={handleLockKey}
              />
            )}
          </>
        )}
      </main>

      {/* Mobile Bottom Navigation */}
      {activeGroup && (
        <nav className="sm:hidden fixed bottom-0 inset-x-0 z-30 border-t border-[#2E2A26] bg-[#11100F]/95 px-4 pt-2 pb-safe">
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => setTab("spools")}
              className={`tactile-btn flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[11px] font-medium cursor-pointer ${
                tab === "spools" ? "text-[#FF5C1B] bg-[#181614]" : "text-[#A8A095]"
              }`}
            >
              <Disc className="w-4 h-4" />
              Bobine
            </button>

            <button
              type="button"
              onClick={() => {
                setModalTab("new_spool");
                setModalSpool(null);
                setModalAceSlot(1);
                setModalOpen(true);
              }}
              className="tactile-btn flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[11px] font-semibold bg-[#FF5C1B] text-[#11100F] cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Nuova / Rett.
            </button>

            <button
              type="button"
              onClick={() => setTab("history")}
              className={`tactile-btn flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[11px] font-medium cursor-pointer ${
                tab === "history" ? "text-[#FF5C1B] bg-[#181614]" : "text-[#A8A095]"
              }`}
            >
              <History className="w-4 h-4" />
              Storico
            </button>
          </div>
        </nav>
      )}

      {activeGroup && (
        <QuickActionModal
          open={modalOpen}
          initialTab={modalTab}
          initialSpool={modalSpool}
          initialAceSlot={modalAceSlot}
          group={activeGroup}
          members={members}
          spools={spools}
          myUserId={myUserId}
          groupKey={groupKey}
          onUnlockKey={handleUnlockKey}
          onClose={() => setModalOpen(false)}
          onDone={() => loadGroupData(activeGroup.id)}
        />
      )}
    </div>
  );
}

export default App;
