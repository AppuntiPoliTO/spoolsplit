import { useState, type FormEvent } from "react";
import { KeyRound, Lock, ShieldCheck, UserPlus, Users } from "lucide-react";
import type { BootstrapSnapshot } from "../types";
import { api } from "../lib/tauri";

interface AuthUnlockViewProps {
  snapshot: BootstrapSnapshot;
  onUpdated: (snap: BootstrapSnapshot) => void;
}

export function AuthUnlockView({ snapshot, onUpdated }: AuthUnlockViewProps) {
  const [authMode, setAuthMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const [groupMode, setGroupMode] = useState<"unlock" | "create" | "join">(
    snapshot.groups.length > 0 ? "unlock" : "create",
  );
  const [selectedGroupId, setSelectedGroupId] = useState(
    snapshot.active_group?.id ?? snapshot.groups[0]?.id ?? "",
  );
  const [groupName, setGroupName] = useState("Kobra 3 Condivisa");
  const [displayName, setDisplayName] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [passphrase, setPassphrase] = useState("");

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const handleAuthSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setBusy(true);
    try {
      if (authMode === "signin") {
        const snap = await api.authSignIn(email, password);
        onUpdated(snap);
      } else {
        const snap = await api.authSignUp(email, password);
        if (snap) {
          onUpdated(snap);
        } else {
          setInfo("Account creato! Controlla l'email per confermare, poi accedi.");
          setAuthMode("signin");
        }
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleGroupSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setBusy(true);
    try {
      if (groupMode === "unlock") {
        const gid = selectedGroupId || snapshot.groups[0]?.id;
        if (!gid) throw new Error("Seleziona un gruppo");
        const snap = await api.unlockGroup(gid, passphrase);
        onUpdated(snap);
      } else if (groupMode === "create") {
        const snap = await api.createGroup(groupName, displayName, passphrase);
        onUpdated(snap);
      } else {
        const snap = await api.joinGroup(inviteCode, displayName, passphrase);
        onUpdated(snap);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const isSignedIn = Boolean(snapshot.session_user_id);

  return (
    <div className="max-w-md mx-auto py-6 space-y-5">
      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-[#F97316]/15 border border-[#F97316]/40 flex items-center justify-center">
            <ShieldCheck className="w-4 h-4 text-[#F97316]" />
          </div>
          <h1 className="text-lg font-semibold text-[#E6E9EF] tracking-tight">
            {isSignedIn ? "Sblocca i log cifrati" : "Accedi a SpoolSplit"}
          </h1>
        </div>
        <p className="text-xs text-[#94A3B8] leading-relaxed">
          {isSignedIn
            ? "La passphrase condivisa resta solo su questo PC e deriva la chiave AES-256-GCM con Argon2id."
            : "Gestisci bobine divise a metà e log di stampa cifrati End-to-End con il tuo amico."}
        </p>
      </div>

      {!isSignedIn ? (
        <form
          onSubmit={handleAuthSubmit}
          className="rounded-xl border border-[#262E3A] bg-[#14181E] p-4 space-y-3.5"
        >
          <div className="grid grid-cols-2 rounded-lg bg-[#0D0F12] p-0.5 border border-[#262E3A]">
            <button
              type="button"
              onClick={() => setAuthMode("signin")}
              className={`py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                authMode === "signin"
                  ? "bg-[#1B2129] text-[#E6E9EF]"
                  : "text-[#94A3B8] hover:text-[#E6E9EF]"
              }`}
            >
              Accedi
            </button>
            <button
              type="button"
              onClick={() => setAuthMode("signup")}
              className={`py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                authMode === "signup"
                  ? "bg-[#1B2129] text-[#E6E9EF]"
                  : "text-[#94A3B8] hover:text-[#E6E9EF]"
              }`}
            >
              Registrati
            </button>
          </div>

          <label className="block space-y-1">
            <span className="text-xs text-[#94A3B8]">Email</span>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="nome@esempio.it"
              className="w-full rounded-lg bg-[#0D0F12] border border-[#262E3A] px-3 py-2 text-sm text-[#E6E9EF] focus:outline-none focus:border-[#F97316]"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-xs text-[#94A3B8]">Password</span>
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full rounded-lg bg-[#0D0F12] border border-[#262E3A] px-3 py-2 text-sm text-[#E6E9EF] focus:outline-none focus:border-[#F97316]"
            />
          </label>

          <button
            type="submit"
            disabled={busy}
            className="w-full py-2 rounded-lg bg-[#F97316] hover:bg-[#EA580C] disabled:opacity-50 text-sm font-semibold text-[#0D0F12] cursor-pointer"
          >
            {busy
              ? "Connessione..."
              : authMode === "signin"
                ? "Accedi a Supabase"
                : "Crea account"}
          </button>
        </form>
      ) : (
        <form
          onSubmit={handleGroupSubmit}
          className="rounded-xl border border-[#262E3A] bg-[#14181E] p-4 space-y-3.5"
        >
          <div className="flex items-center justify-between text-xs text-[#94A3B8]">
            <span>Connesso come {snapshot.session_email}</span>
            <button
              type="button"
              onClick={async () => onUpdated(await api.authSignOut())}
              className="text-[#F97316] hover:underline cursor-pointer"
            >
              Esci
            </button>
          </div>

          <div className="grid grid-cols-3 rounded-lg bg-[#0D0F12] p-0.5 border border-[#262E3A]">
            {snapshot.groups.length > 0 && (
              <button
                type="button"
                onClick={() => setGroupMode("unlock")}
                className={`py-1.5 text-xs font-medium rounded-md cursor-pointer flex items-center justify-center gap-1 ${
                  groupMode === "unlock"
                    ? "bg-[#1B2129] text-[#E6E9EF]"
                    : "text-[#94A3B8] hover:text-[#E6E9EF]"
                }`}
              >
                <Lock className="w-3 h-3" /> Sblocca
              </button>
            )}
            <button
              type="button"
              onClick={() => setGroupMode("create")}
              className={`py-1.5 text-xs font-medium rounded-md cursor-pointer flex items-center justify-center gap-1 ${
                groupMode === "create"
                  ? "bg-[#1B2129] text-[#E6E9EF]"
                  : "text-[#94A3B8] hover:text-[#E6E9EF]"
              }`}
            >
              <Users className="w-3 h-3" /> Crea gruppo
            </button>
            <button
              type="button"
              onClick={() => setGroupMode("join")}
              className={`py-1.5 text-xs font-medium rounded-md cursor-pointer flex items-center justify-center gap-1 ${
                groupMode === "join"
                  ? "bg-[#1B2129] text-[#E6E9EF]"
                  : "text-[#94A3B8] hover:text-[#E6E9EF]"
              }`}
            >
              <UserPlus className="w-3 h-3" /> Unisciti
            </button>
          </div>

          {groupMode === "unlock" && snapshot.groups.length > 0 && (
            <label className="block space-y-1">
              <span className="text-xs text-[#94A3B8]">Gruppo</span>
              <select
                value={selectedGroupId || snapshot.groups[0].id}
                onChange={(e) => setSelectedGroupId(e.target.value)}
                className="w-full rounded-lg bg-[#0D0F12] border border-[#262E3A] px-3 py-2 text-sm text-[#E6E9EF]"
              >
                {snapshot.groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} (codice: {g.invite_code})
                  </option>
                ))}
              </select>
            </label>
          )}

          {groupMode === "create" && (
            <>
              <label className="block space-y-1">
                <span className="text-xs text-[#94A3B8]">Nome gruppo condiviso</span>
                <input
                  type="text"
                  required
                  value={groupName}
                  onChange={(e) => setGroupName(e.target.value)}
                  className="w-full rounded-lg bg-[#0D0F12] border border-[#262E3A] px-3 py-2 text-sm text-[#E6E9EF]"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-[#94A3B8]">Il tuo nome visibile all&apos;amico</span>
                <input
                  type="text"
                  required
                  placeholder="es. Marco"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full rounded-lg bg-[#0D0F12] border border-[#262E3A] px-3 py-2 text-sm text-[#E6E9EF]"
                />
              </label>
            </>
          )}

          {groupMode === "join" && (
            <>
              <label className="block space-y-1">
                <span className="text-xs text-[#94A3B8]">Codice invito gruppo</span>
                <input
                  type="text"
                  required
                  placeholder="es. A1B2C3D4"
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                  className="w-full rounded-lg bg-[#0D0F12] border border-[#262E3A] px-3 py-2 text-sm font-mono uppercase text-[#E6E9EF]"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-[#94A3B8]">Il tuo nome visibile</span>
                <input
                  type="text"
                  required
                  placeholder="es. Luca"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full rounded-lg bg-[#0D0F12] border border-[#262E3A] px-3 py-2 text-sm text-[#E6E9EF]"
                />
              </label>
            </>
          )}

          <label className="block space-y-1">
            <span className="flex items-center gap-1 text-xs text-[#94A3B8]">
              <KeyRound className="w-3.5 h-3.5 text-[#F97316]" />
              Passphrase condivisa E2E
            </span>
            <input
              type="password"
              required
              minLength={4}
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              placeholder="Passphrase segreta scelta tra voi due"
              className="w-full rounded-lg bg-[#0D0F12] border border-[#262E3A] px-3 py-2 text-sm text-[#E6E9EF] focus:outline-none focus:border-[#F97316]"
            />
          </label>

          <button
            type="submit"
            disabled={busy}
            className="w-full py-2 rounded-lg bg-[#F97316] hover:bg-[#EA580C] disabled:opacity-50 text-sm font-semibold text-[#0D0F12] cursor-pointer"
          >
            {busy
              ? "Derivazione chiave Argon2id..."
              : groupMode === "unlock"
                ? "Sblocca gruppo"
                : groupMode === "create"
                  ? "Crea gruppo e genera codice invito"
                  : "Unisciti e sblocca"}
          </button>
        </form>
      )}

      {error && (
        <div className="rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 p-3 text-xs text-[#FCA5A5]">
          {error}
        </div>
      )}
      {info && (
        <div className="rounded-lg border border-[#22C55E]/40 bg-[#22C55E]/10 p-3 text-xs text-[#86EFAC]">
          {info}
        </div>
      )}
    </div>
  );
}
