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
    <div className="min-h-screen bg-[#11100F] text-[#F3EFEA] flex items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-5">
        <div className="flex items-center gap-3">
          <svg viewBox="0 0 40 40" className="w-10 h-10 shrink-0" aria-hidden="true">
            <rect
              x="1"
              y="1"
              width="38"
              height="38"
              rx="10"
              fill="#181614"
              stroke="#2E2A26"
              strokeWidth="1.5"
            />
            <path
              d="M 20 30 A 10 10 0 0 1 20 10"
              fill="none"
              stroke="#FF5C1B"
              strokeWidth="3.2"
              strokeLinecap="round"
            />
            <path
              d="M 20 30 A 10 10 0 0 0 20 10"
              fill="none"
              stroke="#5BC0EB"
              strokeWidth="3.2"
              strokeLinecap="round"
            />
            <circle cx="20" cy="20" r="3" fill="#F3EFEA" />
          </svg>
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-[#F3EFEA]">SpoolSplit</h1>
            <p className="text-xs text-[#A8A095]">Controllo rapido bobine e stampe Kobra 3</p>
          </div>
        </div>

        <form
          onSubmit={handleSubmit}
          className="rounded-2xl border border-[#2E2A26] bg-[#181614] p-4 space-y-3.5"
        >
          <div
            role="tablist"
            aria-label="Modalità accesso"
            className="grid grid-cols-2 rounded-xl bg-[#0C0B0A] p-0.5 border border-[#2E2A26]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === "signin"}
              onClick={() => {
                setMode("signin");
                setError(null);
              }}
              className={`tactile-btn py-2 sm:py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                mode === "signin"
                  ? "bg-[#1E1B18] text-[#F3EFEA] border border-[#433D37]"
                  : "text-[#A8A095] border border-transparent"
              }`}
            >
              Accedi
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "signup"}
              onClick={() => {
                setMode("signup");
                setError(null);
              }}
              className={`tactile-btn py-2 sm:py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                mode === "signup"
                  ? "bg-[#1E1B18] text-[#F3EFEA] border border-[#433D37]"
                  : "text-[#A8A095] border border-transparent"
              }`}
            >
              Registrati
            </button>
          </div>

          <p className="text-xs text-[#A8A095] leading-relaxed">
            {mode === "signin"
              ? "Usa la stessa email e password dell'app desktop SpoolSplit."
              : "Crea il tuo account personale per dividere le bobine con il tuo amico."}
          </p>

          <label className="block space-y-1">
            <span className="text-xs text-[#E6DFD6]">Email</span>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="nome@esempio.it"
              className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2.5 text-sm text-[#F3EFEA]"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-xs text-[#E6DFD6]">Password</span>
            <input
              type="password"
              required
              minLength={6}
              autoComplete={mode === "signin" ? "current-password" : "new-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2.5 text-sm text-[#F3EFEA]"
            />
          </label>

          <button
            type="submit"
            disabled={busy}
            className="tactile-btn w-full py-2.5 rounded-xl bg-[#FF5C1B] hover:bg-[#E54D10] disabled:opacity-50 text-sm font-semibold text-[#11100F] flex items-center justify-center gap-2 cursor-pointer"
          >
            {mode === "signin" ? (
              <LogIn className="w-4 h-4" />
            ) : (
              <UserPlus className="w-4 h-4" />
            )}
            {busy ? "Attendere..." : mode === "signin" ? "Accedi" : "Crea account"}
          </button>

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-[#F04438]/40 bg-[#F04438]/10 p-2.5 text-xs text-[#FECACA]"
            >
              {error}
            </div>
          )}
          {info && (
            <div
              role="status"
              aria-live="polite"
              className="rounded-xl border border-[#34D399]/40 bg-[#34D399]/10 p-2.5 text-xs text-[#6EE7B7]"
            >
              {info}
            </div>
          )}
        </form>

        <p className="flex items-center justify-center gap-1.5 text-xs text-[#908980]">
          <Lock className="w-3.5 h-3.5 shrink-0" />
          Protetto da Supabase Auth e Row Level Security
        </p>
      </div>
    </div>
  );
}
