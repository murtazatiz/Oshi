# Deploying the web app on Vercel

> How to get the Oshi **web app** (`web/`) running on Vercel, on a free `*.vercel.app` address while
> testing. Why a separate Next.js app on Vercel: [ADR-0027](adr/0027-web-app-is-a-separate-nextjs-companion.md).
>
> **Doc version:** 1.0 · **Created:** 2026-12-02 (#9)

The web app holds no data and no secrets. It talks to the same backend (on Render) and the same Supabase
project as the phone app. Setup takes about 10 minutes.

## One-time setup

1. **Sign in** at [vercel.com](https://vercel.com) (your existing account is fine).
2. **Add New → Project**, then import the GitHub repo **murtazatiz/Oshi**. If Vercel can't see it, click
   **Adjust GitHub App Permissions** and allow `murtazatiz/Oshi`.
3. On the configure screen:
   - **Root Directory:** click **Edit** and choose **`web`**. This matters: it makes Vercel build only the web app.
   - **Framework Preset:** Next.js (detected automatically).
   - Leave the build and install commands as they are.
4. **Environment Variables:** add these three, for all environments. They're public values (they reach the
   browser anyway), and they're the same ones the phone app uses:

   | Name | Where to find the value |
   |---|---|
   | `NEXT_PUBLIC_API_BASE_URL` | Your Render backend address plus `/api/v1`, e.g. `https://oshi-backend.onrender.com/api/v1` (Render dashboard → `oshi-backend` → the URL at the top) |
   | `NEXT_PUBLIC_SUPABASE_URL` | Supabase dashboard → Project Settings → API → **Project URL** (same as the app's `EXPO_PUBLIC_SUPABASE_URL`) |
   | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase dashboard → Project Settings → API → **anon public** key (same as the app's `EXPO_PUBLIC_SUPABASE_ANON_KEY`). Never the `service_role` key |

   Later, once the phone app is in the stores, add `NEXT_PUBLIC_APP_STORE_URL` and `NEXT_PUBLIC_PLAY_STORE_URL`
   (each store page's `https://` address) and redeploy. Settings then shows the store links, and its QR code sends
   a phone straight to its store. Until then both say "Coming soon".

   **Optional, error reports and usage analytics** (each stays off until set; redeploy after adding):

   | Name | Where to find the value |
   |---|---|
   | `NEXT_PUBLIC_SENTRY_DSN` | Sentry → **Create Project** → platform **Browser JavaScript**, name it e.g. `oshi-web` → copy the **DSN** (Project Settings → Client Keys). A separate project from the phone's keeps web errors apart; the phone's DSN also works |
   | `NEXT_PUBLIC_POSTHOG_API_KEY` | PostHog → Project Settings → **Project API key**: the same value as the phone's `EXPO_PUBLIC_POSTHOG_API_KEY`, so phone, web and server events land on the same people |
   | `NEXT_PUBLIC_POSTHOG_HOST` | Only if your PostHog project is in the EU: `https://eu.i.posthog.com` |

   Web events are tagged `source: web` and web errors `app: web`. Accounts that switched analytics off send nothing.

5. Click **Deploy**. After a minute or two Vercel shows the address, e.g. `https://oshi-web.vercel.app`.
   Copy it (no trailing slash).
6. **Let the backend accept the web app:** Render dashboard → `oshi-backend` → **Environment** → add
   `WEB_APP_ORIGINS` = the address from step 5 (several addresses can be comma-separated). Save; Render
   restarts the backend. The first address there is also where password reset emails asked for on the web
   link to (`/reset-password`). If the web app later gets its own domain, put that first, or set
   `WEB_APP_URL` to it.
7. **Let Supabase send people back to the web app:** Supabase dashboard → Authentication → URL
   Configuration → **Redirect URLs** → add `https://<your-address>/**`. Keep `oshi://auth/callback`; the phone
   app still needs it, and add `oshi://auth/reset` if it isn't there (the phone's reset link). Without these,
   Supabase sends reset links to the Site URL instead.
8. Open the address and sign in with an account you made in the phone app. You should see your Library.
9. **Password reset email (recommended):** Supabase dashboard → Authentication → Email Templates →
   **Reset Password**. Make the link `{{ .RedirectTo }}?token={{ .TokenHash }}`, e.g.
   `<a href="{{ .RedirectTo }}?token={{ .TokenHash }}">Choose a new password</a>`. The phone app's reset
   screen needs this shape; the web app works with it or with Supabase's default template.

## How deploys work

- Every push to `main` that changes something inside `web/` builds and deploys the web app.
  `web/vercel.json` tells Vercel to skip pushes that don't touch `web/`.
- Backend-only pushes redeploy only the backend. Render only watches `backend/`, because its Root Directory is set there.
- If a deploy fails, Vercel keeps serving the previous version, so nothing breaks for people using it.

## Local development

```bash
cd web
cp .env.example .env.local   # then fill in the three values
npm install
npm run dev                  # http://localhost:3001 (3000 is the backend)
```

For local work against a local backend, add `http://localhost:3001` to the backend's `WEB_APP_ORIGINS`.

## If something's wrong

| What you see | Fix |
|---|---|
| "NEXT_PUBLIC_… is not set" or a 500 on every page | An env var is missing in Vercel (step 4). Add it, then **Redeploy** |
| Sign-in works but the Library says "We couldn't load your Library" | `WEB_APP_ORIGINS` on Render doesn't exactly match the web address (step 6), or the backend is asleep on the free plan. Wait 1 minute and click Try again |
| A reset email asked for on the web opens the phone app or the Supabase Site URL | `WEB_APP_ORIGINS` isn't set on Render (step 6), or `https://<your-address>/**` is missing from Supabase's Redirect URLs (step 7) |
| "Email or password is incorrect" for an account that works on the phone | `NEXT_PUBLIC_SUPABASE_URL`/`ANON_KEY` point at a different Supabase project than the phone's |
