/** Small display helpers shared by the Library's cards and the reading panel. */

/** "youtube.com" for a Save the AI hasn't titled yet. */
export function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** "2 Dec" on a card. */
export function formatShortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** "2 December 2026" in the reading panel. */
export function formatLongDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
}

/** "4 min watch" / "6 min read", worded as on the phone; '' when unknown. */
export function formatEstimatedTime(seconds: number | null | undefined, contentType: string | null | undefined): string {
  if (!seconds || seconds <= 0) return '';
  const minutes = Math.max(1, Math.round(seconds / 60));
  const isVideo = contentType === 'short_video' || contentType === 'long_video';
  return `${minutes} min ${isVideo ? 'watch' : 'read'}`;
}
