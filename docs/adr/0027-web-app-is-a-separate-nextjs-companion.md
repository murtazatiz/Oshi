# ADR-0027 — The web app is a separate Next.js companion, hosted on Vercel

**Status:** Accepted · **Decided:** 2026-12-01 (product owner, web app planning session)

## Context
The owner wants a web app that stays in sync with the phone app. It is for reading and organising the Library on a laptop or desktop. The phone app is built with Expo, which can also produce a web build ("Expo web") from the same code. A web build gives one codebase, but the screens are phone-shaped (portrait, one column). Several pieces the phone app depends on don't run in a browser: SecureStore, RevenueCat's native purchases SDK, push notifications, the share extension and haptics. Every one would need a web branch inside phone code.

## Decision
- The web app is a **third independently installed package, `web/`**, built with **Next.js** and hosted on **Vercel**. It has no root `package.json`, like `app/` and `backend/`.
- It is a **companion, not a twin**. It covers the Library, a save's detail, adding links by paste or bookmarks import, categories, settings, plan and upgrade, streak, and data export. It does **not** have the share sheet, delivered reminders, notification permission, a home-screen widget or an offline queue. The phone stays the place to capture from other apps and to receive reminders.
- It is designed for laptop and desktop first, works on tablets, and shows a "Get the Oshi app" banner on phone-sized browsers.
- It is free for everyone. Free-plan limits are per account, so saves made in either app count toward the same 20 a month.
- A browser extension for one-click saving is **out of scope** (PRD Phase 3) and will be its own project.

## Considered Options
- **Expo web from the phone codebase**: rejected. The result looks like a stretched phone app, and native-only modules would spread `Platform.OS === 'web'` branches through the phone code.
- **Vite single-page app**: workable, but Next.js was chosen because the owner already runs Next.js on Vercel, and it leaves room for public pages (landing page, shared links) later.

## Consequences
The backend's CORS allowlist must include the web app's addresses (the Vercel test address now, the owner's own domain at launch). The web app's look is a stand-in: the owner plans a full UI overhaul later, so styling should be easy to replace. Pushes to `main` will deploy the web app as well as the backend.
