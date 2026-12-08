import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  careLabels,
  eventKinds,
  leadDays,
  shiftDate,
  type EventKind,
} from '../../domain/customer-care';
import { carePaths, spacePath } from '../../domain/space-link';
import { todayBangkok, type User } from '../../domain/model';
import { atomic, type Sql } from '../db';
import type { Config } from '../config';
import type { AirtableRepository } from '../airtable/client';
import { userDto } from '../airtable/dto';
import { AppError, forbidden } from '../errors';
import { requireWrites } from '../runtime';
import { pushEnabled, sendPush } from './service';

export const careTick = z
  .object({
    spaceId: z.uuid(),
    agentId: z.string().regex(/^rec[A-Za-z0-9]{14}$/),
    revision: z.uuid(),
    day: z.iso.date(),
  })
  .strict();
export type CareTick = z.infer<typeof careTick>;
type Enqueue = (message: CareTick, at: Date) => Promise<void>;
type Context = { db: Sql; config: Config; repo: AirtableRepository };
type Settings = { time: string; kinds: EventKind[]; revision: string };
const setting = z
  .object({
    enabled: z.boolean(),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    kinds: z.array(z.enum(eventKinds)).max(eventKinds.length),
  })
  .strict();
const deviceSource = ` FROM hvr_push_subscriptions s JOIN hvr_push_preferences p USING(environment,user_id)
  JOIN public.hvr_push_devices d ON d.environment=s.environment AND d.id=s.device_id
  WHERE s.environment=$1 AND s.user_id=$2 AND s.role='Agent' AND p.channel='push'`;
function forAgent(c: Context & { user: User }) {
  if (!pushEnabled(c.config) || c.user.role !== 'Agent' || !c.user.active) throw forbidden();
}
async function scheduleRow(db: Sql, env: string, agent: string) {
  return (
    await db.query<Settings>(
      "SELECT to_char(at_time,'HH24:MI') AS time,kinds,revision FROM hvr_care_reminders WHERE environment=$1 AND agent_id=$2",
      [env, agent],
    )
  ).rows[0];
}
export async function careSettings(c: Context & { user: User }) {
  forAgent(c);
  const row = await scheduleRow(c.db, c.config.APP_ENV, c.user.id);
  const device = await c.db.query('SELECT 1' + deviceSource + ' LIMIT 1', [
    c.config.APP_ENV,
    c.user.id,
  ]);
  return {
    enabled: !!row,
    time: row?.time ?? '09:00',
    kinds: row?.kinds ?? ['birthday', 'premium'],
    ready: device.rows.length > 0,
  };
}
export function nextCareTime(time: string, now: Date) {
  let day = todayBangkok(now);
  const instant = (d: string) => new Date(d + 'T' + time + ':00+07:00');
  if (instant(day) <= now) day = shiftDate(day, 1);
  return { day, at: instant(day) };
}
export async function saveCareSettings(
  c: Context & { user: User },
  raw: unknown,
  enqueue: Enqueue,
  now = new Date(),
) {
  forAgent(c);
  const input = setting.parse(raw),
    env = c.config.APP_ENV,
    agent = c.user.id;
  await requireWrites(c.db, c.config);
  if (!input.enabled) {
    await c.db.query('DELETE FROM hvr_care_reminders WHERE environment=$1 AND agent_id=$2', [
      env,
      agent,
    ]);
    return;
  }
  if (!input.kinds.length) throw new AppError(422, 'CARE_GROUP', 'กรุณาเลือกอย่างน้อยหนึ่งกลุ่ม');
  if (!(await c.db.query('SELECT 1' + deviceSource + ' LIMIT 1', [env, agent])).rows.length)
    throw new AppError(409, 'CARE_DEVICE', 'กรุณาเปิด Web Push บนอุปกรณ์ก่อนตั้งเวลา');
  const spaceId = c.config.workspace?.id;
  if (!spaceId) throw forbidden();
  await atomic(c.db, async (db) => {
    const revision = randomUUID(),
      next = nextCareTime(input.time, now);
    await db.query(
      `INSERT INTO hvr_care_reminders(environment,agent_id,at_time,kinds,revision) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(environment,agent_id) DO UPDATE SET at_time=excluded.at_time,kinds=excluded.kinds,revision=excluded.revision`,
      [env, agent, input.time, [...new Set(input.kinds)], revision],
    );
    await enqueue({ spaceId, agentId: agent, revision, day: next.day }, next.at);
  });
}
export async function runCareTick(
  c: Context,
  msg: CareTick,
  enqueue: Enqueue,
  send = sendPush,
  now = new Date(),
) {
  const env = c.config.APP_ENV,
    agent = msg.agentId;
  if (!pushEnabled(c.config) || c.config.workspace?.id !== msg.spaceId) return;
  const row = await scheduleRow(c.db, env, agent);
  if (!row || row.revision !== msg.revision) return;
  const today = todayBangkok(now),
    due = new Date(msg.day + 'T' + row.time + ':00+07:00');
  if (now < due) throw new Error('Care timer is early');
  // Arm the following day before sending; retries share the same broker key and device receipts.
  const next = nextCareTime(row.time, now);
  await enqueue({ ...msg, day: next.day }, next.at);
  if (today !== msg.day) return;
  const devices = await c.db.query<{
    id: string;
    endpoint: string;
    keys: { p256dh: string; auth: string };
  }>('SELECT d.id,d.endpoint,d.keys' + deviceSource, [env, agent]);
  if (!devices.rows.length) return;
  const user = userDto(await c.repo.get('users', agent));
  if (!user.active || user.role !== 'Agent') return;
  for (const device of devices.rows) {
    await atomic(c.db, async (db) => {
      const groups = await db.query<{ kind: EventKind; n: number }>(
        `SELECT e.kind,count(*)::int AS n
        FROM hvr_care_reminders r JOIN hvr_care_policies p ON p.environment=r.environment AND p.agent_id=r.agent_id
        JOIN hvr_care_events e ON e.policy_id=p.id
        WHERE r.environment=$1 AND r.agent_id=$2 AND r.revision=$3 AND NOT p.closed AND e.outcome IS NULL AND e.kind=ANY(r.kinds)
        AND e.due <= $4::date + (($5::jsonb->>e.kind)::int)
        AND coalesce(e.remind_from, CASE WHEN e.cycle_due<>e.due THEN e.due END, $4::date) <= $4::date
        AND EXISTS(SELECT 1 ` +
          deviceSource +
          ' AND d.id=$6) GROUP BY e.kind ORDER BY e.kind',
        [env, agent, msg.revision, today, JSON.stringify(leadDays), device.id],
      );
      if (!groups.rows.length) return;
      const receipt = await db.query(
        'INSERT INTO hvr_care_push_receipts(environment,agent_id,device_id,sent_day) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING 1',
        [env, agent, device.id, today],
      );
      if (!receipt.rows.length) return;
      const single = groups.rows.length === 1 ? groups.rows[0] : null;
      const title = single
        ? careLabels[single.kind] + ' ' + single.n + ' รายการ'
        : 'คิวดูแลลูกค้าวันนี้ ' + groups.rows.reduce((n, g) => n + g.n, 0) + ' รายการ';
      const path =
        spacePath(c.config.workspace?.slug, carePaths.queue) +
        (single ? '?group=' + single.kind : '');
      try {
        await send(c.config, device, { title, path, tag: 'care-' + msg.spaceId + '-' + today });
      } catch (error) {
        if (![404, 410].includes((error as { statusCode?: number }).statusCode ?? 0)) throw error;
        await db.query(
          'DELETE FROM public.hvr_push_devices WHERE environment=$1 AND id=$2 AND endpoint=$3',
          [env, device.id, device.endpoint],
        );
      }
    });
  }
}
