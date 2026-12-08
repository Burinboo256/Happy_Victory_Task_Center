import { handleCallback } from '@vercel/queue';
import { readConfig } from '@/server/config';
import { careTick } from '@/server/push/care';
export const maxDuration = 60;
// Forward to the stable branch origin so tomorrow's timer uses the latest deployment.
export const POST = handleCallback(async (raw: unknown) => {
  const input = careTick.parse(raw),
    config = readConfig();
  if (!config.TASK_SYNC_SECRET) throw new Error('Care timer configuration missing');
  const res = await fetch(new URL('/api/internal/care-reminder', config.APP_ORIGIN), {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + config.TASK_SYNC_SECRET,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(50000),
  });
  if (!res.ok) throw new Error('Care timer failed: ' + res.status);
});
