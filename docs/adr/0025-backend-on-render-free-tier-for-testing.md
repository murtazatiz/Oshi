# ADR-0025 — The backend runs on Render, on the free plan while testing

**Status:** Accepted · **Decided:** 2026-11-29

## Context
The docs placed the backend and Redis on Railway, but the Railway trial expired before a deploy was ever verified, and Redis had only ever run locally (`REDIS_URL` pointed at localhost). Device testing of an Android build needs a reachable backend now, at no cost. The server, BullMQ workers and node-cron must stay one long-running process (see CLAUDE.md), and BullMQ needs a Redis that never evicts keys.

## Decision
A Render Blueprint (`render.yaml` at the repo root) defines the whole deployment: a Node web service `oshi-backend` (root `backend/`, build `npm ci --include=dev && npx prisma generate && npm run build`, start `npm start`, health check `/health`) and a Key Value instance `oshi-redis` (`maxmemoryPolicy: noeviction`, no public access) whose connection string is injected as `REDIS_URL`. Secrets are `sync: false`, so they're entered once in the Render dashboard and never committed. Both start on Render's free plan. Supabase stays the database. Setup steps: `docs/DEPLOY_RENDER.md`.

## Consequences
Free web services sleep after 15 idle minutes, so the first request after a quiet spell takes about a minute, and cron work doesn't run while asleep: reminders, Morning Digest, the nightly purge, and the monthly save-counter reset can be missed. The free Key Value has no persistence, so queued jobs can vanish on restart (affected saves can be retried; user data is in Supabase). Both are acceptable for testing and **not for launch**: move both resources to paid plans before real users arrive. Railway references in the older root docs (PRD, TECHNICAL_ARCHITECTURE, API_CONTRACT, context.md) are now historical.
