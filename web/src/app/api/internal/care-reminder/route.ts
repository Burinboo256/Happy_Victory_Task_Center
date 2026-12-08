import { timingSafeEqual } from 'node:crypto';
import { services } from '@/server/context';
import { readConfig } from '@/server/config';
import { AppError } from '@/server/errors';
import { route, json, readBody } from '@/server/http';
import { spaceServices } from '@/server/workspaces/service';
import { careTick, runCareTick } from '@/server/push/care';
import { enqueueCare } from '@/server/push/care-queue';
export const maxDuration = 60;
export function POST(req: Request) {
  return route(async () => {
    const config = readConfig(),
      expected = Buffer.from('Bearer ' + config.TASK_SYNC_SECRET),
      given = Buffer.from(req.headers.get('authorization') ?? '');
    if (
      !config.TASK_SYNC_SECRET ||
      given.length !== expected.length ||
      !timingSafeEqual(given, expected)
    )
      throw new AppError(401, 'TIMER_AUTH', 'ไม่ได้รับอนุญาต');
    const msg = careTick.parse(await readBody(req));
    const c = await services();
    if (!c.control) throw new AppError(409, 'SPACE_REQUIRED', 'ต้องระบุ Space');
    try {
      const space = await spaceServices(c.db, c.config, c.control, msg.spaceId);
      await runCareTick(space, msg, enqueueCare);
    } catch (err) {
      if (!(err instanceof AppError && [403, 404].includes(err.status))) throw err;
    }
    return json({ ok: true });
  });
}
