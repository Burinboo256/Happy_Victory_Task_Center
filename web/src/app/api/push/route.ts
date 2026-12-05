import { cookies } from 'next/headers';
import { z } from 'zod';
import { protectedContext } from '@/server/context';
import { cookieName, cookieOptions, hash, randomToken, requireCsrf } from '@/server/auth/security';
import { pushEnabled, sendPush, subscribe, subscriptionInput } from '@/server/push/service';
import { json, readBody, route } from '@/server/http';
import { requireWrites } from '@/server/runtime';
import { AppError, forbidden } from '@/server/errors';
import { atomic } from '@/server/db';
import { userDto } from '@/server/airtable/dto';
import { lineConfigured } from '@/server/line/client';
import { spacePath } from '@/domain/space-link';

const action = z.discriminatedUnion('action', [
  z.object({ action: z.literal('subscribe'), subscription: subscriptionInput }),
  z.object({ action: z.literal('disableDevice') }),
  z.object({ action: z.literal('test') }),
  z.object({ action: z.literal('line') }),
  z.object({ action: z.literal('recipient'), id: z.string().max(80), enabled: z.boolean() }),
]);
export function GET() {
  return route(async () => {
    const c = await protectedContext();
    if (!pushEnabled(c.config)) return json({ available: false });
    const cookie = (await cookies()).get(cookieName(c.config, 'push'))?.value;
    const env = c.config.APP_ENV;
    const pref = (
      await c.db.query(
        `SELECT p.channel,p.secretary_enabled,l.enabled AS line_enabled,l.recipient_role
      FROM (SELECT $1::text AS environment,$2::text AS user_id) u LEFT JOIN hvr_push_preferences p USING(environment,user_id)
      LEFT JOIN hvr_line_accounts l USING(environment,user_id)`,
        [env, c.user.id],
      )
    ).rows[0];
    const registered = !!(
      cookie &&
      (
        await c.db.query(
          `SELECT 1 FROM public.hvr_push_devices d JOIN hvr_push_subscriptions s
      ON s.environment=d.environment AND s.device_id=d.id WHERE d.environment=$1 AND d.cookie_hash=$2 AND d.owner_id=$3 AND s.user_id=$4 AND s.role=$5`,
          [env, hash(cookie), c.globalUser.id, c.user.id, c.user.role],
        )
      ).rowCount
    );
    const recipients =
      c.user.role === 'Admin'
        ? (
            await c.db.query(
              `SELECT coalesce(p.user_id,l.user_id) AS id FROM hvr_push_preferences p
      FULL JOIN hvr_line_accounts l USING(environment,user_id) WHERE coalesce(p.environment,l.environment)=$1
      AND coalesce(p.secretary_enabled,l.enabled AND l.recipient_role='Secretary',false)`,
              [env],
            )
          ).rows.map((r) => r.id)
        : [];
    return json({
      available: true,
      publicKey: c.config.WEB_PUSH_PUBLIC_KEY,
      channel: pref.channel ?? (pref.line_enabled ? 'line' : 'push'),
      registered,
      approved:
        pref.secretary_enabled ?? (pref.line_enabled && pref.recipient_role === 'Secretary'),
      recipients,
    });
  });
}
export function POST(request: Request) {
  return route(async () => {
    const c = await protectedContext(),
      env = c.config.APP_ENV;
    requireCsrf(request, c.csrfToken, c.config);
    if (!pushEnabled(c.config)) throw forbidden();
    await requireWrites(c.db, c.config);
    const input = action.parse(await readBody(request));
    const cookie = (await cookies()).get(cookieName(c.config, 'push'))?.value;
    if (input.action === 'recipient') {
      if (c.user.role !== 'Admin') throw forbidden();
      const member = userDto(await c.repo.get('users', input.id));
      if (!member.active || member.role !== 'Secretary') throw forbidden();
      await c.db.query(
        `INSERT INTO hvr_push_preferences(environment,user_id,secretary_enabled) VALUES ($1,$2,$3)
        ON CONFLICT(environment,user_id) DO UPDATE SET secretary_enabled=EXCLUDED.secretary_enabled`,
        [env, input.id, input.enabled],
      );
      return json({ ok: true });
    }
    if (!['Secretary', 'Agent'].includes(c.user.role)) throw forbidden();
    if (input.action === 'subscribe') {
      const token = cookie || randomToken();
      await subscribe(c.db, c.config, c.user, c.globalUser.id, hash(token), input.subscription);
      const res = json({ ok: true });
      res.cookies.set(cookieName(c.config, 'push'), token, cookieOptions(c.config, 31536000));
      return res;
    }
    if (input.action === 'line') {
      if (!lineConfigured(c.config) || !c.config.ENABLE_LINE_NOTIFICATIONS)
        throw new AppError(409, 'LINE_SETUP', 'ช่องทาง LINE ยังไม่พร้อมส่งใน Space นี้');
      await atomic(c.db, async (db) => {
        const account = (
          await db.query(
            `SELECT a.binding FROM hvr_line_accounts a JOIN hvr_line_settings s USING(environment)
          WHERE a.environment=$1 AND a.user_id=$2 AND a.recipient_role=$3 AND a.enabled AND s.enabled FOR UPDATE OF a,s`,
            [env, c.user.id, c.user.role],
          )
        ).rows[0];
        if (!account)
          throw new AppError(409, 'LINE_SETUP', 'กรุณาเชื่อม LINE และเปิดรับผ่าน OA ก่อนเปลี่ยนช่องทาง');
        await db.query(
          `INSERT INTO hvr_push_preferences(environment,user_id,channel) VALUES ($1,$2,'line')
          ON CONFLICT(environment,user_id) DO UPDATE SET channel='line'`,
          [env, c.user.id],
        );
        await db.query(
          `UPDATE hvr_push_deliveries SET state='cancelled' WHERE environment=$1 AND user_id=$2 AND state='pending'`,
          [env, c.user.id],
        );
      });
    } else if (input.action === 'disableDevice') {
      await c.db.query(
        `DELETE FROM hvr_push_subscriptions s USING public.hvr_push_devices d
        WHERE s.environment=$1 AND s.user_id=$2 AND s.device_id=d.id AND d.environment=s.environment AND d.owner_id=$3 AND d.cookie_hash=$4`,
        [env, c.user.id, c.globalUser.id, hash(cookie || '')],
      );
    } else {
      const device = (
        await c.db.query(
          `UPDATE public.hvr_push_devices d SET last_test_at=now() FROM hvr_push_subscriptions s
        WHERE d.environment=$1 AND s.environment=d.environment AND s.device_id=d.id AND s.user_id=$2 AND d.owner_id=$3 AND d.cookie_hash=$4
        AND (last_test_at IS NULL OR last_test_at<now()-interval '30 seconds') RETURNING d.id,d.endpoint,d.keys`,
          [env, c.user.id, c.globalUser.id, hash(cookie || '')],
        )
      ).rows[0];
      if (!device)
        throw new AppError(409, 'PUSH_TEST', 'เปิดรับบนเครื่องนี้ก่อน หรือรอ 30 วินาทีแล้วทดสอบอีกครั้ง');
      await sendPush(
        c.config,
        { id: device.id, endpoint: device.endpoint, keys: device.keys },
        {
          title: 'ทดสอบแจ้งเตือน RINLYN Secretary',
          path: spacePath(c.config.workspace?.slug, '/notifications'),
          tag: 'test',
        },
      );
    }
    return json({ ok: true });
  });
}
