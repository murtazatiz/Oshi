/**
 * Adding links on the web (#15): reading links out of pasted text or a
 * browser bookmarks file, and saving a list of them one at a time through
 * POST /saves — the same endpoint, AI pipeline and Free-plan limits as the
 * phone's share sheet and Import screen.
 */

// ── Reading links ────────────────────────────────────────────────────────────

/**
 * The link a person typed or pasted, as an http(s) URL, or null. A bare
 * "youtube.com/watch?v=…" gets https:// added, since that's what people paste
 * from an address bar. Otherwise it's kept exactly as given: the server spots
 * duplicates by comparing the text, so rewriting it would hide them.
 */
export function normaliseLink(input: string): string | null {
  const text = input.trim();
  if (text === '' || /\s/.test(text)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    // A host needs a dot (or to be localhost) to be a real address.
    if (!url.hostname.includes('.') && url.hostname !== 'localhost') return null;
    return withScheme;
  } catch {
    return null;
  }
}

export interface ExtractedLinks {
  /** Unique links, in the order they appeared */
  urls: string[];
  /** Non-empty lines with no link in them */
  ignoredLines: number;
}

/**
 * Every link in pasted text: one per line, or several on a line separated by
 * spaces. Only words starting http(s):// or www. count, so "e.g." or
 * "notes.txt" in a pasted note aren't mistaken for addresses.
 */
export function extractLinks(text: string): ExtractedLinks {
  const urls: string[] = [];
  const seen = new Set<string>();
  let ignoredLines = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    let foundOnLine = false;
    for (const word of line.split(/\s+/)) {
      const candidate = trimPunctuation(word);
      if (!/^(https?:\/\/|www\.)/i.test(candidate)) continue;
      const url = normaliseLink(candidate);
      if (!url) continue;
      foundOnLine = true;
      if (seen.has(url)) continue;
      seen.add(url);
      urls.push(url);
    }
    if (!foundOnLine) ignoredLines += 1;
  }
  return { urls, ignoredLines };
}

/**
 * A link written in a sentence: drop the quotes, brackets and full stop around
 * it, but keep a closing bracket that belongs to it (wiki/Foo_(bar)).
 */
function trimPunctuation(word: string): string {
  let text = word.replace(/^[<("'[]+/, '');
  for (;;) {
    const last = text.at(-1);
    if (last === undefined) return text;
    const isUnbalancedBracket = last === ')' && (text.match(/\(/g)?.length ?? 0) < (text.match(/\)/g)?.length ?? 0);
    if (!'.,;:!?"\'>]'.includes(last) && !isUnbalancedBracket) return text;
    text = text.slice(0, -1);
  }
}

export interface Bookmark {
  url: string;
  title: string;
  /** "Bookmarks Bar / Recipes", or '' at the top level */
  folder: string;
}

/**
 * Bookmarks from a browser's export file. Chrome, Edge, Firefox and Safari
 * all export the same "Netscape bookmark" HTML: folders are <H3> headings
 * followed by a <DL> list of <A HREF> links. Only http(s) links are kept
 * (not bookmarklets or Firefox's place: queries), each URL once.
 */
export function parseBookmarksFile(html: string): Bookmark[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const bookmarks: Bookmark[] = [];
  const seen = new Set<string>();
  doc.querySelectorAll('a[href]').forEach((anchor) => {
    const url = normaliseLink(anchor.getAttribute('href') ?? '');
    if (!url || seen.has(url)) return;
    seen.add(url);
    bookmarks.push({ url, title: anchor.textContent?.trim() || url, folder: folderOf(anchor) });
  });
  return bookmarks;
}

/** The folder path of a bookmark: each enclosing <DL>'s heading, outermost first. */
function folderOf(anchor: Element): string {
  const names: string[] = [];
  let list = anchor.closest('dl');
  while (list) {
    const heading = headingOfList(list);
    if (heading) names.unshift(heading);
    list = list.parentElement?.closest('dl') ?? null;
  }
  return names.join(' / ');
}

function headingOfList(list: Element): string | null {
  // Parsed HTML nests the <DL> inside the folder's <DT>, next to its <H3>.
  const holder = list.parentElement;
  const inHolder = holder?.tagName === 'DT' ? holder.querySelector(':scope > h3') : null;
  // Some exports keep <H3> and <DL> as siblings instead.
  const sibling = list.previousElementSibling?.tagName === 'H3' ? list.previousElementSibling : null;
  return (inHolder ?? sibling)?.textContent?.trim() || null;
}

// ── Saving a list of links ───────────────────────────────────────────────────

export type AddOutcome =
  | { kind: 'added'; saveId: string }
  | { kind: 'duplicate'; saveId: string }
  /** SAVE_LIMIT_REACHED or CATEGORY_LIMIT_REACHED: every later link would fail too */
  | { kind: 'limit'; code: string; message: string }
  | { kind: 'rate-limited' }
  | { kind: 'failed'; message: string };

export interface ImportProgress {
  done: number;
  total: number;
  /** Set while waiting out the server's request limit */
  isPaused: boolean;
}

export interface ImportSummary {
  added: number;
  duplicates: number;
  failedUrls: string[];
  /** Links not tried: a Free-plan limit was reached, or the person pressed Stop */
  notTried: number;
  /** The Free-plan limit that stopped the batch, if one did */
  limit: { code: string; message: string } | null;
  /** Stopped by the person before the end */
  wasStopped: boolean;
}

/** POST /saves allows 60 a minute per person; stay under it with room to spare for the phone. */
const MAX_PER_MINUTE = 50;
const MIN_GAP_MS = 300;
const RATE_LIMIT_PAUSE_MS = 20_000;
const MAX_RATE_LIMIT_RETRIES = 3;

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * Save each link in turn with `add`, pacing requests under the server's limit.
 * Stops at the first Free-plan limit (every later link would be refused too),
 * or when `signal` aborts after the link in flight.
 */
export async function saveLinks(
  urls: string[],
  add: (url: string) => Promise<AddOutcome>,
  onProgress: (progress: ImportProgress) => void,
  signal: AbortSignal,
): Promise<ImportSummary> {
  const summary: ImportSummary = {
    added: 0,
    duplicates: 0,
    failedUrls: [],
    notTried: 0,
    limit: null,
    wasStopped: false,
  };
  const sentAt: number[] = [];

  for (let i = 0; i < urls.length; i++) {
    if (signal.aborted) {
      summary.wasStopped = true;
      summary.notTried = urls.length - i;
      break;
    }
    const url = urls[i] as string;
    onProgress({ done: i, total: urls.length, isPaused: false });

    let outcome: AddOutcome = { kind: 'rate-limited' };
    for (let attempt = 0; attempt <= MAX_RATE_LIMIT_RETRIES && outcome.kind === 'rate-limited'; attempt++) {
      if (attempt > 0) {
        onProgress({ done: i, total: urls.length, isPaused: true });
        await wait(RATE_LIMIT_PAUSE_MS, signal);
        if (signal.aborted) break;
        onProgress({ done: i, total: urls.length, isPaused: false });
      }
      await paceRequest(sentAt, signal, () => onProgress({ done: i, total: urls.length, isPaused: true }));
      if (signal.aborted) break;
      sentAt.push(Date.now());
      outcome = await add(url);
    }

    if (signal.aborted && outcome.kind === 'rate-limited') {
      summary.wasStopped = true;
      summary.notTried = urls.length - i;
      break;
    }
    if (outcome.kind === 'added') summary.added += 1;
    else if (outcome.kind === 'duplicate') summary.duplicates += 1;
    else if (outcome.kind === 'limit') {
      summary.limit = { code: outcome.code, message: outcome.message };
      summary.notTried = urls.length - i;
      break;
    } else summary.failedUrls.push(url);
  }

  onProgress({ done: urls.length - summary.notTried, total: urls.length, isPaused: false });
  return summary;
}

/** Wait until one more request fits: a short gap after the last, and under the per-minute cap. */
async function paceRequest(sentAt: number[], signal: AbortSignal, onPause: () => void): Promise<void> {
  const last = sentAt[sentAt.length - 1];
  if (last !== undefined) {
    const gap = MIN_GAP_MS - (Date.now() - last);
    if (gap > 0) await wait(gap, signal);
  }
  while (sentAt.length > 0 && Date.now() - (sentAt[0] as number) > 60_000) sentAt.shift();
  if (sentAt.length >= MAX_PER_MINUTE) {
    onPause();
    await wait(60_000 - (Date.now() - (sentAt[0] as number)) + 50, signal);
  }
}
