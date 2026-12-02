/**
 * Platform badges, copied from the phone app's platform constants (ADR-0016)
 * so a Save looks the same in both apps. Always render through
 * getPlatformMeta(): an unknown platform from the server degrades to the
 * generic link badge instead of crashing.
 */

export type Platform =
  | 'instagram'
  | 'youtube'
  | 'tiktok'
  | 'web'
  | 'twitter'
  | 'linkedin'
  | 'facebook'
  | 'spotify'
  | 'other';

export interface PlatformMeta {
  label: string;
  icon: string;
  gradient: [string, string];
}

export const PLATFORM_META: Record<Platform, PlatformMeta> = {
  instagram: { label: 'Instagram', icon: '📷', gradient: ['#833AB4', '#FD1D1D'] },
  youtube: { label: 'YouTube', icon: '▶️', gradient: ['#FF0000', '#CC0000'] },
  tiktok: { label: 'TikTok', icon: '🎵', gradient: ['#010101', '#69C9D0'] },
  web: { label: 'Web', icon: '🌐', gradient: ['#1A1A2E', '#16213E'] },
  twitter: { label: 'X', icon: '𝕏', gradient: ['#14171A', '#657786'] },
  linkedin: { label: 'LinkedIn', icon: '💼', gradient: ['#0077B5', '#005885'] },
  facebook: { label: 'Facebook', icon: '📘', gradient: ['#1877F2', '#0E5FC1'] },
  spotify: { label: 'Spotify', icon: '🎧', gradient: ['#1DB954', '#191414'] },
  other: { label: 'Link', icon: '🔗', gradient: ['#1A1A2E', '#666666'] },
};

export function getPlatformMeta(platform: string | null | undefined): PlatformMeta {
  const key = (platform ?? 'other') as Platform;
  return PLATFORM_META[key] ?? PLATFORM_META.other;
}
