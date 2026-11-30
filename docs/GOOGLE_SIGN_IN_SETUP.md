# Setting up "Continue with Google"

> One-time setup so the app's Google button works. You need the Google account you want to own the
> Oshi login, and access to the Supabase project. About 15 minutes.
> Why it works this way: [ADR-0026](adr/0026-social-accounts-provisioned-on-first-profile-load.md).
>
> **Doc version:** 1.1 · **Created:** 2026-11-30 10:30 UTC · **Last updated:** 2026-11-30 12:00 UTC

How it fits together: the app opens Google's sign-in page, Google sends you to Supabase, and Supabase
sends you back into the app. So Google needs to know Supabase's address, and Supabase needs Google's
keys and the app's return address. Google's screens get reworded often, so if a button is named slightly
differently, look for the closest match.

## Part A — Google Cloud (create the Google login keys)

1. Go to [console.cloud.google.com](https://console.cloud.google.com) and sign in.
2. At the top, click the project picker → **New project** → name it `Oshi` → **Create**. Make sure
   `Oshi` is the selected project afterwards.
3. In the search bar type **Google Auth Platform** and open it. Click **Get started**:
   - **App name:** `Oshi` · **User support email:** your email → **Next**
   - **Audience:** **External** → **Next**
   - **Contact information:** your email → **Next** → tick the agreement → **Create**
4. In the left menu click **Audience**. Under **Test users** click **Add users** and add every Google
   address that will test the app (yours included) → **Save**.
   *Don't click **Publish app** now: leave the app in "Testing". That's all testing needs; only these
   addresses (up to 100) can sign in. Publishing is a pre-launch step, and Google first asks for
   branding (app home page, privacy policy and terms links on a domain you own).*
5. Open Supabase in another tab: **Authentication → Sign In / Providers → Google**. Copy the
   **Callback URL (for OAuth)** shown there (it ends in `/auth/v1/callback`). Leave this tab open.
6. Back in Google, left menu **Clients** → **Create client**:
   - **Application type:** **Web application** (yes, web, even though Oshi is a phone app:
     Supabase does the Google step on the web)
   - **Name:** `Oshi Supabase`
   - **Authorized redirect URIs** → **Add URI** → paste the Callback URL from step 5
   - **Create**
7. A box shows the **Client ID** and **Client secret**. Copy both somewhere safe for the next part.
   (If the box closed, open the client from **Clients**; the secret is under **Client secrets**.)

## Part B — Supabase (turn Google on)

8. In the Supabase tab from step 5 (**Authentication → Sign In / Providers → Google**):
   - Turn on **Enable Sign in with Google**
   - **Client IDs:** paste the Client ID
   - **Client Secret (for OAuth):** paste the Client secret
   - **Save**
9. Go to **Authentication → URL Configuration**. Under **Redirect URLs** click **Add URL**, enter
   exactly `oshi://auth/callback` → **Save URLs**.
   *Without this, Google sign-in ends on a blank or "localhost" page instead of returning to the app.*

## Part C — Try it

10. Install the latest Oshi APK (the one built after this fix), open it and tap **Continue with
    Google**. Pick one of your test-user accounts.
11. Expected: Google's page closes by itself. A brand-new account carries on through onboarding (reminder
    time and so on); an account that's signed in before goes straight to the Library.
    The full check is TC-AUTH-10 in [TEST_CASES.md](TEST_CASES.md).

## If it doesn't work

| What you see | Fix |
|---|---|
| "Unsupported provider: provider is not enabled" | Step 8 isn't saved: Google must be switched on in Supabase. |
| Google says **Error 400: redirect_uri_mismatch** | The redirect URI in step 6 doesn't exactly match Supabase's Callback URL. Copy it again. |
| Google says **Access blocked** / "app has not completed verification" | The Google account isn't in Test users (step 4). |
| The browser ends on a blank, "localhost" or Supabase page and stays open | `oshi://auth/callback` is missing or mistyped in Redirect URLs (step 9). |
| Signed in, but the Library is empty with no categories | The backend on Render is out of date: check the latest deploy is **Live**. |

---

| Doc version | Date (UTC) | Change |
|-------------|------------|--------|
| 1.0 | 2026-11-30 10:30 | Initial setup guide. |
| 1.1 | 2026-11-30 12:00 | Step 4: say plainly not to publish while testing (publishing needs branding first). |
