import { cookies } from 'next/headers';
import { cookieName, hash } from '@/server/auth/security';
import { services } from '@/server/context';
import { json, route } from '@/server/http';

// A queued notification must not appear after logout or an account switch.
export function GET() {
  return route(async () => {
    const c = await services(),
      cookie = (await cookies()).get(cookieName(c.config, 'push'))?.value;
    const device = cookie
      ? (
          await c.db.query(
            'SELECT id FROM public.hvr_push_devices WHERE environment=$1 AND cookie_hash=$2',
            [c.config.APP_ENV, hash(cookie)],
          )
        ).rows[0]
      : undefined;
    return json({ id: device?.id ?? null });
  });
}
