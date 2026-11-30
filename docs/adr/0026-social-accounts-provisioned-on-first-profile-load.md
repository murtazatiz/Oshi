# ADR-0026 — Social sign-in accounts are set up on the first profile load

**Status:** Accepted · **Decided:** 2026-11-30

## Context
Email sign-up goes through `POST /auth/signup`, which creates the Supabase auth user and the Oshi account (user row, 11 default categories, trial) together. Google and Apple sign-in create the auth user inside Supabase, so the backend never got a chance to create the Oshi account: those users had a session but `GET /users/me` returned 404 and saving failed. In the app, Google sign-in didn't open anything, because `signInWithOAuth` only returns a URL on React Native.

## Decision
`backend/src/services/userProvisioning.ts` is the only code that creates an Oshi account. Sign-up calls it directly. `GET /users/me` calls it when the caller has a valid Supabase session but no user row, reading the name and photo from the auth user's metadata, and flags that response `just_created: true`. Every app sign-in path already loads `/users/me` first, so no new endpoint or client call is needed, and Apple gets the same fix. A duplicate-key error means another request provisioned first and is treated as success. The app opens Google's URL with `expo-web-browser`'s auth session, takes the tokens from the `oshi://auth/callback` redirect, and uses `just_created` to send a first-time Google user through the rest of onboarding instead of straight to the app.

## Consequences
The first `/users/me` for a social account does one extra Supabase admin lookup and a short transaction; later calls are unchanged. Supabase must list `oshi://auth/callback` under Redirect URLs, and Google must be enabled as a provider (setup: `docs/GOOGLE_SIGN_IN_SETUP.md`). A Supabase user who never calls `/users/me` has no Oshi account, which is harmless because they can't reach anything that needs one. TC-AUTH-10.
