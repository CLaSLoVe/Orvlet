import { createHash } from 'node:crypto';

export const siteStatus = Object.freeze({
  loginRequired: 'Sign-in was required on the last visit',
  unsupportedBrowser: 'The sign-in provider rejected this browser',
  userReported: 'You reported a sign-in problem',
  apiUnauthorized: 'The API required authentication',
  apiForbidden: 'The API denied access',
});
const day = 86400000;

export function siteProfile(profile = {}) {
  return {
    client: profile.client || 'Chromium-' + (process.versions.chrome || 'test'),
    session: profile.session || 'orvlet-web',
    persistent: profile.persistent !== false,
  };
}

export function siteRoute(raw, client) {
  if (typeof raw !== 'string' || raw.length > 4096) return null;
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
  const parts = url.pathname.toLowerCase().split('/').filter(Boolean);
  if (parts.some(p => !/^(?:[a-z_-]{1,40}|v[0-9]{1,2})$/.test(p)) || url.hash) return null;
  if ([...url.searchParams.keys()].some(k => !/^(?:utm_.*|fbclid|gclid)$/i.test(k))) return null;
  const known = ['favorites', 'favourites', 'bookmarks', 'saved', 'collections', 'library', 'account', 'profile'];
  const op = parts.at(-1);
  const operation = client === 'api' ? 'Public API' : known.includes(op) ? op[0].toUpperCase() + op.slice(1) : 'Page';
  const routeKey = createHash('sha256').update([url.origin, client, url.pathname].join('\n')).digest('hex');
  return { routeKey, origin: url.origin, operation };
}

export function siteLifetime(status) { return status === 'unsupportedBrowser' ? 7 * day : day; }
