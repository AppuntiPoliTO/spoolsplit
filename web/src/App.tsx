import { useCallback, useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { Disc, History, LogOut, Plus, Radio, RefreshCw } from "lucide-react";
import { supabase } from "./lib/supabase";
import { deriveGroupKey } from "./lib/crypto";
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
    const [membersRes, spoolsRes, claimRes, logsRes] = await Promise.all([
      supabase
        .from("group_members")
        .select("group_id,user_id,display_name,role,joined_at")
        .eq("group_id", groupId),
      supabase
        .from("spools")
        .select(
          "id,group_id,name,material,color_hex,initial_total_grams,ace_slot,low_threshold_grams,archived,updated_at,spool_quotas(id,group_id,spool_id,user_id,initial_grams,remaining_grams,updated_at)",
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
        .select("id,name,invite_code,kdf_salt,created_by,created_at")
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

  // Supabase Realtime subscription on spools, spool_quotas, active_print_claim, encrypted_print_logs
  useEffect(() => {
    if (!session || !activeGroup) return;

    const gid = activeGroup.id;
    const channel = supabase
      .channel(`spoolsplit-live-${gid}`)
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
  }, [session, activeGroup, loadGroupData]);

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
                  setModalOpen(true);
                }}
                className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#F97316] hover:bg-[#EA580C] text-xs font-semibold text-[#0D0F12] cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Nuova
              </button>
            )}

            <button
              type="button"
              onClick={() => activeGroup && loadGroupData(activeGroup.id)}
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
          <div className="rounded-2xl border border-[#262E3A] bg-[#14181E] p-6 text-center space-y-2">
            <p className="text-sm font-semibold text-[#E6E9EF]">Nessun gruppo trovato</p>
            <p className="text-xs text-[#94A3B8]">
              Crea o unisciti a un gruppo dall&apos;app desktop SpoolSplit, poi premi Aggiorna qui in alto.
            </p>
          </div>
        ) : (
          <>
            <SummaryStrip spools={spools} myUserId={myUserId} partnerName={partnerName} />

            <LivePrintCard
              claim={claim}
              members={members}
              myUserId={myUserId}
              partnerName={partnerName}
              onUpdateClaim={handleUpdateClaim}
            />

            {tab === "spools" ? (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-[#E6E9EF]">
                    Bobine condivise ({activeSpools.length})
                  </h2>
                </div>

                {activeSpools.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-[#262E3A] bg-[#14181E] p-6 text-center space-y-2">
                    <p className="text-sm font-medium text-[#E6E9EF]">Nessuna bobina registrata</p>
                    <p className="text-xs text-[#94A3B8]">
                      Tocca &quot;+ Nuova&quot; per aggiungere la prima bobina divisa 500g / 500g.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {activeSpools.map((spool) => (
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
                      />
                    ))}
                  </div>
                )}
              </section>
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
