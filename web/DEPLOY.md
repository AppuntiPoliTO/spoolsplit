# Pubblicazione Gratuita di SpoolSplit Web (PWA) in 2 Minuti

La cartella `web/` genera una web app **100% statica** in `web/dist/`, sicura per il web perché usa **solo** `VITE_SUPABASE_URL` e `VITE_SUPABASE_PUBLISHABLE_KEY` (protetta da Supabase Auth + Row Level Security, senza mai esporre secret key o token Anycubic Cloud).

---

## Opzione A — Deploy gratuito su Vercel (consigliato)

1. Carica il repository su GitHub (assicurati che nessun file `.env` venga committato).
2. Vai su [vercel.com/new](https://vercel.com/new) e importa il repository.
3. Imposta **Root Directory** su `web`.
4. Lascia **Framework Preset** su `Vite`, Build Command `npm run build`, Output Directory `dist`.
5. Aggiungi queste 2 **Environment Variables** (nessuna chiave segreta!):
   - `VITE_SUPABASE_URL` = `https://nwkzjbilduehcsnqtvnh.supabase.co`
   - `VITE_SUPABASE_PUBLISHABLE_KEY` = `sb_publishable_J1IKUPSqfsE2s08lEf-tZQ_5__tCXTq`
6. Premi **Deploy**: in circa 30 secondi avrai il link HTTPS pronto.

---

## Opzione B — Deploy gratuito su Cloudflare Pages

1. Vai su Cloudflare Dashboard → **Workers & Pages → Create → Pages → Connect to Git**.
2. Seleziona il repository e imposta:
   - **Root directory:** `web`
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
3. Aggiungi le stesse due variabili `VITE_SUPABASE_URL` e `VITE_SUPABASE_PUBLISHABLE_KEY` e premi **Save and Deploy**.

---

## Opzione C — GitHub Pages (automatico su `AppuntiPoliTO`)

Il repository include già il workflow [`.github/workflows/deploy-web.yml`](../.github/workflows/deploy-web.yml) pronto per pubblicare automaticamente `web/dist/` su GitHub Pages ad ogni push su `main`.

1. Crea il repository **pubblico** sotto `AppuntiPoliTO` *(GitHub Pages gratuito richiede un repo pubblico; se vuoi tenerlo privato usa Vercel o Cloudflare Pages qui sopra)*.
2. Su GitHub apri **Settings → Pages** del repository e imposta **Source: GitHub Actions**.
3. Lancia il workflow (o fai un push in `web/`): troverai il sito online su `https://appuntipolito.github.io/<nome-repo>/` (ricorda poi di aggiungere quell'URL in Supabase → **Authentication → URL Configuration**).

---

## Installazione come App (PWA) sullo Smartphone

- **Android (Chrome):** apri il link HTTPS pubblicato → menu `⋮` in alto a destra → **Installa app** (o **Aggiungi a schermata Home**).
- **iPhone / iPad (Safari):** apri il link HTTPS → tocca l'icona **Condividi** (`□↑`) → **Aggiungi alla schermata Home**.

Una volta installata, accedi con la tua email e password: vedrai subito quote bobina, avvisi sul mezzo chilo, stato stampa live in tempo reale e potrai decifrare lo storico inserendo la passphrase condivisa solo quando ti serve.
