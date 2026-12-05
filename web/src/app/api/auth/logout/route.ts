import { cookies } from 'next/headers';
import { services } from '@/server/context';
import { hash, safeEqual, cookieName, cookieOptions } from '@/server/auth/security';
import { revokeSession } from '@/server/auth/session';
import { AppError } from '@/server/errors';
import { route, json } from '@/server/http';
import { workspaceCookie, workspaceCsrf } from '@/server/workspaces/service';
export const runtime = 'nodejs';
export function POST(request: Request) {
  return route(async () => {
    const c = await services();
    if (request.headers.get('origin') !== c.config.APP_ORIGIN)
      throw new AppError(403, 'CSRF', 'คำขอไม่ถูกต้อง');
    const token = (await cookies()).get(cookieName(c.config, 'session'))?.value;
    // Logout remains possible when the user's Airtable access was revoked.
    if (token && /^[a-f0-9]{64}$/.test(token)) {
      const result = await c.db.query(
        'SELECT csrf_token FROM hvr_sessions WHERE environment=$1 AND token_hash=$2',
        [c.config.APP_ENV, hash(token)],
      );
      // A different tab may have changed the cookie; validate against this tab's Space ID.
      // This only revokes the caller's session, so it must also work after membership revocation.
      const selected =
        request.headers.get('x-workspace-id') ||
        (await cookies()).get(workspaceCookie(c.config))?.value;
      const scoped =
        selected && result.rows[0] ? workspaceCsrf(result.rows[0].csrf_token, selected) : '';
      if (
        result.rows[0] &&
        !safeEqual(request.headers.get('x-csrf-token') || '', result.rows[0].csrf_token) &&
        !(scoped && safeEqual(request.headers.get('x-csrf-token') || '', scoped))
      )
        throw new AppError(403, 'CSRF', 'คำขอไม่ถูกต้อง');
      await revokeSession(c.db, c.config, token);
    }
    const device = (await cookies()).get(cookieName(c.config, 'push'))?.value;
    if (device)
      await c.db.query(
        'DELETE FROM public.hvr_push_devices WHERE environment=$1 AND cookie_hash=$2',
        [c.config.APP_ENV, hash(device)],
      );
    const response = json({ ok: true });
    response.cookies.set(cookieName(c.config, 'push'), '', cookieOptions(c.config, 0));
    response.cookies.set(cookieName(c.config, 'session'), '', cookieOptions(c.config, 0));
    response.cookies.set(workspaceCookie(c.config), '', cookieOptions(c.config, 0));
    return response;
  });
}
