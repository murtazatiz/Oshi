/**
 * Where to go after sign-in. Only same-site paths are accepted, so a crafted
 * link like `/sign-in?next=https://evil.example` can't bounce a person
 * off-site after they enter their password.
 */
export function safeNextPath(next: string | null | undefined): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) {
    return '/';
  }
  if (next === '/sign-in' || next.startsWith('/sign-in?') || next.startsWith('/sign-in/')) {
    return '/';
  }
  return next;
}
