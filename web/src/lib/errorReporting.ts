/**
 * Error reporting for the web app (#21): Sentry, tagged `app: web`, the web
 * counterpart of the phone's services/errorMonitoring.ts.
 *
 * - No personal information: the account id is the only thing about the
 *   person (as on the phone). No cookies (the session), headers, bodies or
 *   query strings; addresses lose their query and #fragment; click
 *   breadcrumbs (which can quote a Save's title) are off.
 * - Errors are reported whatever the analytics choice: that switch is about
 *   usage data (ADR-0024), and the phone does the same.
 * - With no NEXT_PUBLIC_SENTRY_DSN (local work, tests) it does nothing.
 */
import * as Sentry from '@sentry/browser';
import { withoutQuery } from './analytics';

let isStarted = false;
let userId: string | null = null;

function scrub(value: unknown): unknown {
  return typeof value === 'string' ? withoutQuery(value) : value;
}

export function startErrorReporting(): void {
  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN?.trim();
  if (isStarted || !dsn) return;
  isStarted = true;
  Sentry.init({
    dsn,
    environment: process.env.NEXT_PUBLIC_WEB_ENV ?? 'local',
    release: process.env.NEXT_PUBLIC_WEB_RELEASE ?? 'local',
    // Collect nothing about the person or their requests. Above all no cookies:
    // the sign-in session lives in one (ADR-0030).
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      stackFrameVariables: false,
    },
    initialScope: { tags: { app: 'web' } },
    integrations: [Sentry.breadcrumbsIntegration({ dom: false })],
    // Noise from the browser itself or from extensions, not from Oshi.
    ignoreErrors: ['ResizeObserver loop limit exceeded', 'ResizeObserver loop completed with undelivered notifications'],
    denyUrls: [/^chrome-extension:\/\//i, /^moz-extension:\/\//i, /^safari-(web-)?extension:\/\//i],
    beforeSend(event) {
      if (event.request?.url) event.request.url = withoutQuery(event.request.url);
      const headers = event.request?.headers;
      if (headers?.['Referer']) headers['Referer'] = withoutQuery(headers['Referer']);
      return event;
    },
    beforeBreadcrumb(crumb) {
      if (crumb.data) {
        for (const key of ['url', 'from', 'to']) {
          if (key in crumb.data) crumb.data[key] = scrub(crumb.data[key]);
        }
      }
      return crumb;
    },
  });
}

/** The signed-in account's id, or null when signed out. */
export function setErrorUser(id: string | null): void {
  if (!isStarted || id === userId) return;
  userId = id;
  Sentry.setUser(id ? { id } : null);
}

/** Report an error the page caught itself (an error boundary). */
export function reportError(error: unknown, context?: Record<string, string>): void {
  if (!isStarted) return;
  Sentry.captureException(error, context ? { tags: context } : undefined);
}
