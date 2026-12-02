'use client';

import { useEffect } from 'react';
import { reportError } from '@/lib/errorReporting';

/**
 * The last resort, when the root layout itself breaks (#21). It replaces the
 * whole document, and theme/tokens.css doesn't reach it, so it carries its
 * own small styles with colours copied from the tokens. They follow the
 * system's light or dark setting.
 */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    reportError(error, { boundary: 'root' });
  }, [error]);

  return (
    <html lang="en">
      <body>
        <title>Something went wrong · Oshi</title>
        <style>{`
          :root { color-scheme: light dark; --bg: #fafafa; --text: #1a1a2e; --muted: #666666; --accent: #e94560; }
          @media (prefers-color-scheme: dark) { :root { --bg: #0f0f1a; --text: #ffffff; --muted: #aaaaaa; } }
          body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px 16px; box-sizing: border-box;
                 background: var(--bg); color: var(--text); font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; }
          main { max-width: 400px; text-align: center; }
          h1 { font-size: 24px; margin: 0 0 8px; }
          p { color: var(--muted); line-height: 1.5; margin: 0 0 24px; }
          button { font: inherit; font-weight: 600; color: #fff; background: var(--accent); border: 0; border-radius: 999px;
                   min-height: 48px; padding: 0 32px; cursor: pointer; }
          button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
        `}</style>
        <main role="alert">
          <h1>Something went wrong</h1>
          <p>Oshi ran into a problem. Your Saves are safe. Try again in a moment.</p>
          <button type="button" onClick={() => retry()}>
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
