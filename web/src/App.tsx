import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { Session } from "@supabase/supabase-js";
import {
  Disc,
  History,
  Layers,
  LogOut,
  PackageOpen,
  Plus,
  Printer,
  Radio,
  RefreshCw,
  UserPlus,
  Users,
} from "lucide-react";
import { supabase } from "./lib/supabase";
import { bytesToBase64, deriveGroupKey } from "./lib/crypto";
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
import { SummaryStrip } from "./components/SummaryStrip";
import { LivePrintCard } from "./components/LivePrintCard";
import { SpoolCard } from "./components/SpoolCard";
import { QuickActionModal } from "./components/QuickActionModal";

type Tab = "spools" | "history";

const SESSION_PASS_KEY = "spoolsplit_web_pass_";

export function App() {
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

  // Mobile onboarding state (Create or Join group when groups.length === 0)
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

  // Supabase Realtime subscription on groups, spools, spool_quotas, active_print_claim, encrypted_print_logs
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
        { event: "INSERT", schema: "public", table: "encrypted_print_logs", filter: `group_id=eq.${gid}` },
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
      <div className="min-h-screen bg-[#0D0F12] flex items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-3">
          <div className="h-9 w-36 rounded-xl bg-[#14181E] animate-pulse" />
          <div className="h-28 w-full rounded-2xl bg-[#14181E] animate-pulse" />
          <div className="h-36 w-full rounded-2xl bg-[#14181E] animate-pulse" />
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
    <div className="min-h-screen bg-[#0D0F12] text-[#E6E9EF] pb-24 sm:pb-8">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-[#262E3A] bg-[#0D0F12]/95 px-4 py-2.5">
        <div className="max-w-4xl mx-auto flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="./icons/icon-192.png"
              alt="SpoolSplit"
              className="w-7 h-7 rounded-lg border border-[#262E3A] shrink-0"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-sm tracking-tight">SpoolSplit</span>
                <span
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium border ${
                    realtimeConnected
                      ? "bg-[#22C55E]/15 border-[#22C55E]/40 text-[#86EFAC]"
                      : "bg-[#14181E] border-[#262E3A] text-[#94A3B8]"
                  }`}
                >
                  <Radio className="w-2.5 h-2.5" />
                  {realtimeConnected ? "Live" : "Sync"}
                </span>
              </div>
              {activeGroup && (
                <p className="text-[11px] text-[#94A3B8] truncate">{activeGroup.name}</p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {/* Desktop Nav */}
            <nav className="hidden sm:inline-flex rounded-xl bg-[#14181E] p-0.5 border border-[#262E3A] mr-1">
              <button
                type="button"
                onClick={() => setTab("spools")}
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium cursor-pointer ${
                  tab === "spools" ? "bg-[#1B2129] text-[#E6E9EF]" : "text-[#94A3B8]"
                }`}
              >
                <Disc className="w-3.5 h-3.5 text-[#F97316]" /> Bobine
              </button>
              <button
                type="button"
                onClick={() => setTab("history")}
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium cursor-pointer ${
                  tab === "history" ? "bg-[#1B2129] text-[#E6E9EF]" : "text-[#94A3B8]"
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
                className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#F97316] hover:bg-[#EA580C] text-xs font-semibold text-[#0D0F12] cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Nuova
              </button>
            )}

            <button
              type="button"
              onClick={() =>
                activeGroup ? loadGroupData(activeGroup.id) : loadGroupsAndRestore()
              }
              className="p-2 rounded-xl bg-[#14181E] hover:bg-[#1B2129] border border-[#262E3A] text-[#CBD5E1] cursor-pointer"
              title="Aggiorna dati"
              aria-label="Aggiorna dati"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? "animate-spin" : ""}`} />
            </button>

            <button
              type="button"
              onClick={() => supabase.auth.signOut()}
              className="p-2 rounded-xl bg-[#14181E] hover:bg-[#1B2129] border border-[#262E3A] text-[#94A3B8] hover:text-[#E6E9EF] cursor-pointer"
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
            className="w-full sm:w-auto rounded-xl bg-[#14181E] border border-[#262E3A] px-3 py-2 text-xs text-[#E6E9EF]"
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
            className="max-w-md mx-auto rounded-2xl border border-[#262E3A] bg-[#14181E] p-4 space-y-3.5 text-xs"
          >
            <h2 className="text-sm font-semibold text-[#E6E9EF]">
              Configura il gruppo condiviso
            </h2>

            <div className="grid grid-cols-2 rounded-xl bg-[#0D0F12] p-0.5 border border-[#262E3A]">
              <button
                type="button"
                onClick={() => setOnboardMode("create")}
                className={`py-1.5 rounded-lg font-medium flex items-center justify-center gap-1 cursor-pointer ${
                  onboardMode === "create" ? "bg-[#1B2129] text-[#E6E9EF]" : "text-[#94A3B8]"
                }`}
              >
                <Users className="w-3.5 h-3.5" /> Crea gruppo
              </button>
              <button
                type="button"
                onClick={() => setOnboardMode("join")}
                className={`py-1.5 rounded-lg font-medium flex items-center justify-center gap-1 cursor-pointer ${
                  onboardMode === "join" ? "bg-[#1B2129] text-[#E6E9EF]" : "text-[#94A3B8]"
                }`}
              >
                <UserPlus className="w-3.5 h-3.5" /> Unisciti
              </button>
            </div>

            {onboardMode === "create" ? (
              <label className="block space-y-1">
                <span className="text-[#94A3B8]">Nome gruppo</span>
                <input
                  type="text"
                  required
                  value={groupNameInput}
                  onChange={(e) => setGroupNameInput(e.target.value)}
                  className="w-full rounded-xl bg-[#0D0F12] border border-[#262E3A] px-3 py-2 text-[#E6E9EF]"
                />
              </label>
            ) : (
              <label className="block space-y-1">
                <span className="text-[#94A3B8]">Codice invito</span>
                <input
                  type="text"
                  required
                  value={inviteCodeInput}
                  onChange={(e) => setInviteCodeInput(e.target.value.toUpperCase())}
                  placeholder="es. A1B2C3D4"
                  className="w-full rounded-xl bg-[#0D0F12] border border-[#262E3A] px-3 py-2 font-mono uppercase text-[#E6E9EF]"
                />
              </label>
            )}

            <label className="block space-y-1">
              <span className="text-[#94A3B8]">Il tuo nome</span>
              <input
                type="text"
                required
                placeholder="es. Marco"
                value={displayNameInput}
                onChange={(e) => setDisplayNameInput(e.target.value)}
                className="w-full rounded-xl bg-[#0D0F12] border border-[#262E3A] px-3 py-2 text-[#E6E9EF]"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[#94A3B8]">Passphrase condivisa E2EE</span>
              <input
                type="password"
                required
                minLength={4}
                value={onboardPassphrase}
                onChange={(e) => setOnboardPassphrase(e.target.value)}
                placeholder="Frase segreta scelta tra voi due"
                className="w-full rounded-xl bg-[#0D0F12] border border-[#262E3A] px-3 py-2 text-[#E6E9EF]"
              />
            </label>

            <button
              type="submit"
              disabled={onboardBusy}
              className="w-full py-2.5 rounded-xl bg-[#F97316] hover:bg-[#EA580C] disabled:opacity-50 text-sm font-semibold text-[#0D0F12] cursor-pointer"
            >
              {onboardBusy
                ? "Configurazione..."
                : onboardMode === "create"
                  ? "Crea gruppo"
                  : "Unisciti al gruppo"}
            </button>

            {onboardErr && (
              <p className="rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 p-2 text-[#FECACA]">
                {onboardErr}
              </p>
            )}
          </form>
        ) : (
          <>
            {/* Connected Printer & ACE Pro Status Strip */}
            <section className="rounded-2xl border border-[#262E3A] bg-[#14181E] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <Printer className="w-4 h-4 text-[#F97316] shrink-0" />
                <span className="font-semibold text-[#E6E9EF] truncate">
                  {activeGroup.connected_printer_name || "Anycubic Kobra 3"}
                </span>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border ${
                    activeGroup.connected_printer_online
                      ? "bg-[#22C55E]/15 border-[#22C55E]/40 text-[#86EFAC]"
                      : "bg-[#1B2129] border-[#262E3A] text-[#94A3B8]"
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      activeGroup.connected_printer_online ? "bg-[#22C55E]" : "bg-[#64748B]"
                    }`}
                  />
                  {activeGroup.connected_printer_online ? "Collegata" : "Offline"}
                </span>
              </div>

              <span className="text-[11px] text-[#94A3B8] tabular-nums">
                ACE Pro: {mountedSpools.length}/4 caricati · Scaffale: {shelfSpools.length}
              </span>
            </section>

            <SummaryStrip spools={spools} myUserId={myUserId} partnerName={partnerName} />

            <LivePrintCard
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
                    <h2 className="text-sm font-semibold text-[#E6E9EF] flex items-center gap-1.5">
                      <Layers className="w-4 h-4 text-[#F97316]" />
                      Unità ACE Pro (Slot 1–4)
                    </h2>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {[1, 2, 3, 4].map((slotNum) => {
                      const spool = mountedSpools.find((s) => s.ace_slot === slotNum);
                      if (spool) {
                        return (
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
                        );
                      }
                      return (
                        <div
                          key={`empty-ace-${slotNum}`}
                          className="rounded-2xl border border-dashed border-[#262E3A] bg-[#14181E] p-3.5 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="flex items-center gap-2 text-[#94A3B8]">
                            <Disc className="w-4 h-4 text-[#64748B]" />
                            <span>
                              <strong className="text-[#CBD5E1]">ACE #{slotNum}</strong> · Slot vuoto
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setModalTab("new_spool");
                              setModalSpool(null);
                              setModalAceSlot(slotNum);
                              setModalOpen(true);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#1B2129] hover:bg-[#242C37] border border-[#262E3A] text-[#CBD5E1] cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5 text-[#F97316]" /> Aggiungi
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </section>

                <section className="space-y-2.5 pt-2 border-t border-[#262E3A]/80">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-[#E6E9EF] flex items-center gap-1.5">
                      <PackageOpen className="w-4 h-4 text-[#38BDF8]" />
                      In Scaffale · Memoria ({shelfSpools.length})
                    </h2>
                    <span className="text-[11px] text-[#94A3B8]">Tolte dall&apos;ACE</span>
                  </div>

                  {shelfSpools.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-[#262E3A] bg-[#14181E] p-5 text-center text-xs text-[#94A3B8]">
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
        <nav className="sm:hidden fixed bottom-0 inset-x-0 z-30 border-t border-[#262E3A] bg-[#0D0F12]/95 px-4 pt-2 pb-safe">
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => setTab("spools")}
              className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[11px] font-medium cursor-pointer ${
                tab === "spools" ? "text-[#F97316] bg-[#14181E]" : "text-[#94A3B8]"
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
              className="flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[11px] font-semibold bg-[#F97316] text-[#0D0F12] cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Nuova / Rett.
            </button>

            <button
              type="button"
              onClick={() => setTab("history")}
              className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[11px] font-medium cursor-pointer ${
                tab === "history" ? "text-[#F97316] bg-[#14181E]" : "text-[#94A3B8]"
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
