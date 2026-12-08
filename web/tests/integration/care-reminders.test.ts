import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { database, repository, config } from '../fixtures';
import {
  careSettings,
  saveCareSettings,
  runCareTick,
  nextCareTime,
  type CareTick,
} from '../../src/server/push/care';

test('care digest follows Bangkok time, ownership, snooze, daily deduplication and opt-out', async () => {
  const { db, engine } = await database(),
    h = repository(),
    spaceId = randomUUID();
  const c = {
    db,
    repo: h.repo,
    user: h.agent,
    config: {
      ...config,
      workspace: { id: spaceId, slug: 'rinlyn', name: 'RINLYN' },
      WEB_PUSH_PUBLIC_KEY: 'test',
      WEB_PUSH_PRIVATE_KEY: 'test',
      WEB_PUSH_SPACES: 'rinlyn',
    },
  };
  const now = new Date('2026-12-09T01:00:00Z'),
    env = c.config.APP_ENV,
    device = randomUUID();
  const ticks: CareTick[] = [],
    messages: string[] = [];
  const enqueue = async (m: CareTick) => {
    ticks.push(m);
  };
  const send: NonNullable<Parameters<typeof runCareTick>[3]> = async (_c, d, p) => {
    assert.equal(d.id, device);
    messages.push(p.title + ' ' + p.path);
  };
  const pref = { enabled: true, time: '09:00', kinds: ['birthday', 'premium'] };
  try {
    assert.equal(
      nextCareTime('00:00', new Date('2026-12-09T16:59:59Z')).at.toISOString(),
      '2026-12-09T17:00:00.000Z',
    );
    assert.equal(nextCareTime('09:00', new Date('2026-12-09T02:00:01Z')).day, '2026-12-10');
    assert.equal((await careSettings(c)).enabled, false);
    await assert.rejects(saveCareSettings({ ...c, user: h.secretary }, pref, enqueue), {
      code: 'FORBIDDEN',
    });
    await assert.rejects(saveCareSettings(c, pref, enqueue), { code: 'CARE_DEVICE' });
    await db.query(
      'INSERT INTO public.hvr_push_devices(environment,id,owner_id,cookie_hash,endpoint,keys) VALUES($1,$2,$3,$4,$5,$6)',
      [env, device, h.agent.id, 'test', 'https://example.test', {}],
    );
    await db.query(
      "INSERT INTO hvr_push_subscriptions(environment,device_id,user_id,role) VALUES($1,$2,$3,'Agent')",
      [env, device, h.agent.id],
    );
    await db.query(
      "INSERT INTO hvr_push_preferences(environment,user_id,channel) VALUES($1,$2,'push')",
      [env, h.agent.id],
    );
    await assert.rejects(
      saveCareSettings(
        c,
        pref,
        async () => {
          throw Error('Queue unavailable');
        },
        now,
      ),
    );
    assert.equal((await careSettings(c)).enabled, false);
    await saveCareSettings(c, pref, enqueue, now);
    const run = (day: string) =>
      runCareTick(c, { ...ticks[0], day }, enqueue, send, new Date(day + 'T09:00:00+07:00'));
    const insert = async (owner: string, kind: string, due: string, closed = false) => {
      const id = randomUUID();
      await db.query(
        "INSERT INTO hvr_care_policies(id,environment,customer,reference,agent_id,kind,started,closed) VALUES($1,$2,'test',$3,$4,'life','2020-01-01',$5)",
        [id, env, id, owner, closed],
      );
      await db.query(
        "INSERT INTO hvr_care_events(policy_id,kind,due,recipient) VALUES($1,$2,$3,'team')",
        [id, kind, due],
      );
      return id;
    };
    const birthday = await insert(h.agent.id, 'birthday', '2026-12-16'),
      premium = await insert(h.agent.id, 'premium', '2027-01-08');
    await insert(h.agent.id, 'review', '2026-12-09');
    await insert(h.other.id, 'birthday', '2026-12-09');
    await insert(h.agent.id, 'birthday', '2026-12-09', true);
    await insert(h.agent.id, 'birthday', '2027-03-01');
    await run('2026-12-09');
    await run('2026-12-09');
    await run('2026-12-10');
    assert.deepEqual(messages, Array(2).fill('คิวดูแลลูกค้าวันนี้ 2 รายการ /rinlyn/customer-care/queue'));
    await db.query("UPDATE hvr_care_events SET outcome='done' WHERE policy_id=$1", [birthday]);
    await db.query("UPDATE hvr_care_events SET outcome='retry' WHERE policy_id=$1", [premium]);
    await db.query(
      "INSERT INTO hvr_care_events(policy_id,kind,due,recipient,remind_from) VALUES($1,'premium','2026-12-12','agent','2026-12-12')",
      [premium],
    );
    await run('2026-12-11');
    assert.equal(messages.length, 2);
    await run('2026-12-12');
    assert.match(messages[2], /1 รายการ .*group=premium/);
    h.tables.users[1].fields.Active = false;
    await run('2026-12-13');
    assert.equal(messages.length, 3);
    h.tables.users[1].fields.Active = true;
    await saveCareSettings(c, { ...pref, time: '11:30' }, enqueue, now);
    await run('2026-12-14');
    assert.equal(messages.length, 3);
    await saveCareSettings(c, { ...pref, enabled: false }, enqueue);
    const latest = ticks.at(-1);
    assert.ok(latest);
    await runCareTick(c, latest, enqueue, send, new Date('2026-12-15T11:30:00+07:00'));
    assert.equal(messages.length, 3);
    assert.equal((await careSettings(c)).enabled, false);
  } finally {
    await engine.close();
  }
});
