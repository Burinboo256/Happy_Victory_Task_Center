import { protectedContext } from '@/server/context';
import { requireCsrf } from '@/server/auth/security';
import { json, route, readBody } from '@/server/http';
import { careSettings, saveCareSettings } from '@/server/push/care';
import { enqueueCare } from '@/server/push/care-queue';
export function GET() {
  return route(async () => json(await careSettings(await protectedContext())));
}
export function POST(request: Request) {
  return route(async () => {
    const c = await protectedContext();
    requireCsrf(request, c.csrfToken, c.config);
    await saveCareSettings(c, await readBody(request), enqueueCare);
    return json({ saved: true });
  });
}
