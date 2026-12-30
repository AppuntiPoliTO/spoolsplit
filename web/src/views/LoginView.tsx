import { useState, type FormEvent } from "react";
import { Lock, LogIn, UserPlus } from "lucide-react";
import { supabase } from "../lib/supabase";

function translateAuthError(msg: string): string {
  const lower = msg.toLowerCase();
  if (lower.includes("invalid login credentials")) {
    return "Email o password non validi.";
  }
  if (lower.includes("email not confirmed")) {
    return "Email non ancora confermata. Controlla la casella di posta (o disattiva 'Confirm email' su Supabase).";
  }
  if (lower.includes("already registered")) {
    return "Esiste già un account con questa email. Usa 'Accedi'.";
  }
  if (lower.includes("password should be at least")) {
    return "La password deve contenere almeno 6 caratteri.";
  }
  return msg;
}

export function LoginView() {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setBusy(true);
    try {
      if (mode === "signin") {
        const { error: signInError } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (signInError) {
          setError(translateAuthError(signInError.message));
        }
      } else {
        const { data, error: signUpError } = await supabase.auth.signUp({
          email: email.trim(),
          password,
        });
        if (signUpError) {
          setError(translateAuthError(signUpError.message));
        } else if (!data.session) {
          setInfo("Account creato! Se hai la conferma attiva, controlla l'email e poi accedi.");
          setMode("signin");
        }
      }
    } catch (err) {
      setError(translateAuthError(String(err)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0D0F12] text-[#E6E9EF] flex items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-5">
        <div className="flex items-center gap-3">
          <img
            src="./icons/icon-192.png"
            alt="SpoolSplit"
            className="w-10 h-10 rounded-xl border border-[#262E3A]"
          />
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-[#E6E9EF]">SpoolSplit</h1>
            <p className="text-xs text-[#94A3B8]">Controllo rapido bobine e stampe Kobra 3</p>
          </div>
        </div>

        <form
          onSubmit={handleSubmit}
          className="rounded-2xl border border-[#262E3A] bg-[#14181E] p-4 space-y-3.5"
        >
          <div className="grid grid-cols-2 rounded-xl bg-[#0D0F12] p-0.5 border border-[#262E3A]">
            <button
              type="button"
              onClick={() => {
                setMode("signin");
                setError(null);
              }}
              className={`py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                mode === "signin" ? "bg-[#1B2129] text-[#E6E9EF]" : "text-[#94A3B8]"
              }`}
            >
              Accedi
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("signup");
                setError(null);
              }}
              className={`py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                mode === "signup" ? "bg-[#1B2129] text-[#E6E9EF]" : "text-[#94A3B8]"
              }`}
            >
              Registrati
            </button>
          </div>

          <p className="text-xs text-[#94A3B8] leading-relaxed">
            {mode === "signin"
              ? "Usa la stessa email e password dell'app desktop SpoolSplit."
              : "Crea il tuo account personale per dividere le bobine con il tuo amico."}
          </p>

          <label className="block space-y-1">
            <span className="text-xs text-[#CBD5E1]">Email</span>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="nome@esempio.it"
              className="w-full rounded-xl bg-[#0D0F12] border border-[#262E3A] px-3 py-2.5 text-sm text-[#E6E9EF] focus:outline-none focus:border-[#F97316]"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-xs text-[#CBD5E1]">Password</span>
            <input
              type="password"
              required
              minLength={6}
              autoComplete={mode === "signin" ? "current-password" : "new-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full rounded-xl bg-[#0D0F12] border border-[#262E3A] px-3 py-2.5 text-sm text-[#E6E9EF] focus:outline-none focus:border-[#F97316]"
            />
          </label>

          <button
            type="submit"
            disabled={busy}
            className="w-full py-2.5 rounded-xl bg-[#F97316] hover:bg-[#EA580C] active:bg-[#C2410C] disabled:opacity-50 text-sm font-semibold text-[#0D0F12] flex items-center justify-center gap-2 cursor-pointer"
          >
            {mode === "signin" ? (
              <LogIn className="w-4 h-4" />
            ) : (
              <UserPlus className="w-4 h-4" />
            )}
            {busy
              ? "Attendere..."
              : mode === "signin"
                ? "Accedi"
                : "Crea account"}
          </button>

          {error && (
            <div className="rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 p-2.5 text-xs text-[#FECACA]">
              {error}
            </div>
          )}
          {info && (
            <div className="rounded-xl border border-[#22C55E]/40 bg-[#22C55E]/10 p-2.5 text-xs text-[#86EFAC]">
              {info}
            </div>
          )}
        </form>

        <p className="flex items-center justify-center gap-1.5 text-[11px] text-[#64748B]">
          <Lock className="w-3 h-3" />
          Protetto da Supabase Auth e Row Level Security
        </p>
      </div>
    </div>
  );
}
