import { useState, type FormEvent } from "react";
import { Lock, LogIn } from "lucide-react";
import { supabase } from "../lib/supabase";

export function LoginView() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (signInError) {
        setError(signInError.message);
      }
    } catch (err) {
      setError(String(err));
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
          <p className="text-xs text-[#94A3B8] leading-relaxed">
            Accedi con lo stesso account email e password usato nell&apos;app desktop SpoolSplit.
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
              autoComplete="current-password"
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
            <LogIn className="w-4 h-4" />
            {busy ? "Accesso in corso..." : "Accedi"}
          </button>

          {error && (
            <div className="rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 p-2.5 text-xs text-[#FECACA]">
              {error}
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
