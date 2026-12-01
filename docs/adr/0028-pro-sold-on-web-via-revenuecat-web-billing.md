# ADR-0028 — Pro is sold on the web through RevenueCat Web Billing

**Status:** Accepted · **Decided:** 2026-12-01 (product owner, web app planning session)

## Context
People can sign up on the web app (ADR-0027), so some will never install the phone app. Until now Pro could only be bought through the App Store or Google Play, via RevenueCat's native SDK. A web-only person whose trial ends would have no way to upgrade. RevenueCat already tells the backend who is Pro: its webhook (`POST /subscriptions/webhook`) updates `users.subscription_status`, keyed by the Oshi user id, and doesn't care which store a purchase came from.

## Decision
The web app sells Pro through **RevenueCat Web Billing**, with Stripe as the card processor. It uses the same plans and prices ($4.99/month, $39.99/year) and the same `pro` entitlement, and the RevenueCat customer is identified by the Oshi user id, exactly as on the phone. A web purchase reaches the backend through the existing webhook, so Pro unlocks in both apps. Someone who is already Pro sees "You're Pro" and a link to manage the subscription where they bought it (App Store, Google Play or the web), never a second paywall.

## Considered Options
- **No buying on the web** ("upgrade in the phone app"): simplest, but a dead end for web-only users.
- **Stripe directly, without RevenueCat**: needs a second webhook and a second record of who is Pro, which can disagree with RevenueCat's.

## Consequences
The owner needs a Stripe account connected to RevenueCat and the web products set up in the RevenueCat dashboard. Card fees (about 3%) are far below the stores' 15–30%. A person can still end up with two subscriptions (for example, one through Apple, then one on the web from a different signed-in state). The "You're Pro" screen is the guard, and support refunds the duplicate.
