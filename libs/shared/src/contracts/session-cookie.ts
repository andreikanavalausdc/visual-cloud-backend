export function sessionCookieName(origin: string): string {
  return new URL(origin).protocol === 'https:' ? '__Host-vcp_session' : 'vcp_session';
}
