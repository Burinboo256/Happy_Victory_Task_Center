import { randomUUID } from 'node:crypto';
import { sendNotification } from 'web-push';
import { z } from 'zod';
import type { Config } from '../config';
import { atomic, type Sql } from '../db';
import type { AirtableRepository } from '../airtable/client';
import { userDto, taskDto } from '../airtable/dto';
import { AppError } from '../errors';
import { verifyInstance } from '../runtime';
import { spacePath } from '../../domain/space-link';

export const pushEnabled = (c: Config) =>
  !!(
    c.WEB_PUSH_PUBLIC_KEY &&
    c.WEB_PUSH_PRIVATE_KEY &&
    c.workspace?.slug &&
    c.WEB_PUSH_SPACES?.split(',')
      .map((s) => s.trim())
      .includes(c.workspace.slug)
  );

export const subscriptionInput = z.object({
  endpoint: z
    .url()
    .max(2048)
    .refine((value) => {
      if (!URL.canParse(value)) return false;
      const u = new URL(value);
      return (
        u.protocol === 'https:' &&
        !u.port &&
        !u.username &&
        !u.password &&
        !u.hash &&
        (u.hostname === 'fcm.googleapis.com' ||
          u.hostname.endsWith('.push.apple.com') ||
          u.hostname === 'push.services.mozilla.com' ||
          u.hostname.endsWith('.push.services.mozilla.com') ||
          u.hostname.endsWith('.notify.windows.com'))
      );
    }),
  keys: z.object({
    p256dh: z.string().regex(/^B[\w-]{86}$/),
    auth: z.string().regex(/^[\w-]{22}$/),
  }),
});

export async function subscribe(
  db: Sql,
  c: Config,
  user: { id: string; role: string },
  owner: string,
  cookieHash: string,
  sub: z.infer<typeof subscriptionInput>,
) {
  const input = subscriptionInput.parse(sub);
  await atomic(db, async (tx) => {
    // Replace an expired browser subscription only for this cookie and authenticated owner.
    const device = (
      await tx.query(
        `INSERT INTO public.hvr_push_devices(environment,owner_id,cookie_hash,endpoint,keys)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT(environment,cookie_hash) DO UPDATE SET endpoint=EXCLUDED.endpoint,
      keys=EXCLUDED.keys WHERE hvr_push_devices.owner_id=EXCLUDED.owner_id RETURNING id`,
        [c.APP_ENV, owner, cookieHash, input.endpoint, input.keys],
      )
    ).rows[0];
    if (!device) throw new AppError(409, 'DEVICE_CHANGED', 'กรุณาออกจากระบบแล้วเข้าสู่ระบบใหม่');
    await tx.query(
      `INSERT INTO hvr_push_subscriptions(environment,device_id,user_id,role) VALUES ($1,$2,$3,$4)
      ON CONFLICT(environment,device_id) DO UPDATE SET role=EXCLUDED.role WHERE hvr_push_subscriptions.user_id=EXCLUDED.user_id`,
      [c.APP_ENV, device.id, user.id, user.role],
    );
    await tx.query(
      `INSERT INTO hvr_push_preferences(environment,user_id,channel) VALUES ($1,$2,'push')
      ON CONFLICT(environment,user_id) DO UPDATE SET channel='push'`,
      [c.APP_ENV, user.id],
    );
    await tx.query(
      `UPDATE hvr_line_deliveries SET state='cancelled' WHERE environment=$1 AND user_id=$2 AND state='pending'`,
      [c.APP_ENV, user.id],
    );
  });
}

type Device = { id: string; endpoint: string; keys: { p256dh: string; auth: string } };
type Payload = { title: string; path: string; tag: string };
export async function sendPush(c: Config, device: Device, payload: Payload) {
  if (!c.WEB_PUSH_PUBLIC_KEY || !c.WEB_PUSH_PRIVATE_KEY)
    throw new AppError(503, 'PUSH_SETUP', 'ยังไม่ได้ตั้งค่าบริการ Web Push');
  await sendNotification(
    subscriptionInput.parse(device),
    JSON.stringify({ ...payload, device: device.id }),
    {
      TTL: 3600,
      timeout: 5000,
      vapidDetails: {
        subject: c.APP_ORIGIN,
        publicKey: c.WEB_PUSH_PUBLIC_KEY,
        privateKey: c.WEB_PUSH_PRIVATE_KEY,
      },
    },
  );
}

export async function drainPushQueue(
  db: Sql,
  c: Config,
  repo: AirtableRepository,
  send = sendPush,
) {
  if (!pushEnabled(c)) return 0;
  await verifyInstance(db, c);
  let processed = 0;
  for (; processed < 3; processed++) {
    const claim = randomUUID();
    const row = (
      await db.query(
        `WITH q AS (
      SELECT operation_id,device_id FROM hvr_push_deliveries WHERE environment=$1 AND state IN ('pending','sending')
      AND next_attempt_at<=now() ORDER BY next_attempt_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      UPDATE hvr_push_deliveries d SET state='sending',claim=$2,attempts=attempts+1,next_attempt_at=now()+interval '90 seconds'
      FROM q WHERE d.environment=$1 AND d.operation_id=q.operation_id AND d.device_id=q.device_id RETURNING d.*`,
        [c.APP_ENV, claim],
      )
    ).rows[0];
    if (!row) break;
    let state = 'cancelled';
    try {
      const completed = row.event_type === 'task_completed';
      const role = completed ? 'Agent' : 'Secretary';
      const device = (
        await db.query<Device>(
          `SELECT d.id,d.endpoint,d.keys FROM hvr_push_subscriptions s
        JOIN public.hvr_push_devices d ON d.environment=s.environment AND d.id=s.device_id
        JOIN hvr_push_preferences p ON p.environment=s.environment AND p.user_id=s.user_id
        LEFT JOIN hvr_line_accounts l ON l.environment=s.environment AND l.user_id=s.user_id
        WHERE s.environment=$1 AND s.device_id=$2 AND s.user_id=$3 AND s.role=$4 AND p.channel='push'
        AND ($4='Agent' OR coalesce(p.secretary_enabled,l.enabled AND l.recipient_role='Secretary',false))`,
          [c.APP_ENV, row.device_id, row.user_id, role],
        )
      ).rows[0];
      if (device && Date.now() - new Date(row.created_at).valueOf() < 86400000) {
        const user = userDto(await repo.get('users', row.user_id));
        if (user.active && user.role === role) {
          const task = completed ? taskDto(await repo.get('tasks', row.task_id)) : null;
          if (
            !task ||
            (task.agentId === user.id &&
              task.status === 'Completed' &&
              Date.parse(task.completedAt) === new Date(row.completed_at).valueOf())
          ) {
            await send(c, device, {
              title: completed ? 'งานของคุณเสร็จแล้ว' : 'มีงานใหม่ให้เลขาดำเนินการ',
              path: spacePath(c.workspace?.slug, '/tasks/' + row.task_id),
              tag: row.operation_id,
            });
            state = 'accepted';
          }
        }
      }
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        await db.query('DELETE FROM public.hvr_push_devices WHERE environment=$1 AND id=$2', [
          c.APP_ENV,
          row.device_id,
        ]);
      } else if (!(error instanceof AppError && [403, 404].includes(error.status))) {
        state = row.attempts >= 6 ? 'failed' : 'pending';
      }
    }
    await db.query(
      `UPDATE hvr_push_deliveries SET state=$3,claim=NULL,next_attempt_at=now()+($4*interval '1 second')
      WHERE environment=$1 AND claim=$2`,
      [c.APP_ENV, claim, state, Math.min(3600, 30 * 2 ** row.attempts)],
    );
  }
  return processed;
}
