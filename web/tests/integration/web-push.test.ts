import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { generateVAPIDKeys } from 'web-push';
import { database, repository, config } from '../fixtures';
import { mutate } from '../../src/server/services/mutations';
import { taskOperation } from '../../src/server/task-store/operation';
import { drainPushQueue, subscribe, subscriptionInput } from '../../src/server/push/service';
import { NeonTaskRepository } from '../../src/server/task-store/repository';
import { taskDto } from '../../src/server/airtable/dto';

for (const mode of ['Neon', 'Airtable']) {
  test(
    'preserve existing LINE and route opted-in care task and completion notifications independently in ' +
      mode,
    async () => {
      const { db, engine } = await database(),
        h = repository(),
        key = generateVAPIDKeys();
      const c = {
        ...config,
        workspace: { id: randomUUID(), slug: 'rinlyn', name: 'RINLYN' },
        WEB_PUSH_SPACES: 'rinlyn',
        WEB_PUSH_PUBLIC_KEY: key.publicKey,
        WEB_PUSH_PRIVATE_KEY: key.privateKey,
      };
      const repo = mode === 'Neon' ? new NeonTaskRepository(db, c, h.repo) : h.repo;
      const sub = (i: number) => ({
        endpoint: 'https://fcm.googleapis.com/fcm/send/' + i,
        keys: { p256dh: key.publicKey, auth: Buffer.alloc(16, i).toString('base64url') },
      });
      const create = async () => {
        const k = randomUUID();
        const p = {
          title: 'Synthetic',
          description: 'Synthetic',
          category: 'ลูกค้าเก่า',
          caseName: 'Person',
          agentId: h.agent.id,
          priority: 'Normal',
          dueDate: '2026-12-10',
          referenceUrl: '',
        };
        const run = () =>
          taskOperation(db, c, repo, h.secretary.id, k, 'create', p, 'create:' + k, (s, r) =>
            mutate(r, h.secretary, 'create', p, s),
          );
        const receipt = await run();
        await run();
        assert.ok(receipt.result);
        return receipt.result.id;
      };
      try {
        await db.query('INSERT INTO hvr_line_settings(environment,enabled) VALUES($1,true)', [
          c.APP_ENV,
        ]);
        await db.query(
          "INSERT INTO hvr_line_accounts(environment,user_id,line_id,display_name,enabled,recipient_role) VALUES($1,$2,$3,'Secretary',true,'Secretary')",
          [c.APP_ENV, h.secretary.id, 'U' + '1'.repeat(32)],
        );
        await create();
        assert.equal((await db.query('SELECT * FROM hvr_line_deliveries')).rows.length, 1);
        await assert.rejects(
          subscribe(db, c, h.secretary, 'global1', 'cookie1', {
            ...sub(1),
            endpoint: 'https://example.org/private',
          }),
        );
        await create();
        assert.equal((await db.query('SELECT * FROM hvr_line_deliveries')).rows.length, 2);
        await subscribe(db, c, h.secretary, 'global1', 'cookie1', sub(1));
        const task = await create();
        assert.equal((await db.query('SELECT * FROM hvr_line_deliveries')).rows.length, 2);
        const pushed: string[] = [];
        const send: Parameters<typeof drainPushQueue>[3] = async (_c, _d, p) => {
          pushed.push(p.path);
        };
        await drainPushQueue(db, c, repo, send);
        assert.deepEqual(pushed, ['/rinlyn/tasks/' + task]);
        await db.query('UPDATE hvr_line_settings SET enabled=false');
        await subscribe(db, c, h.agent, 'global2', 'cookie2', sub(2));
        await subscribe(db, c, h.other, 'global3', 'cookie3', sub(3));
        // Airtable supplies its computed last-modified field after a real create.
        if (mode === 'Airtable') await repo.patch('tasks', task, {});
        const status = async () => {
          const k = randomUUID(),
            t = taskDto(await repo.get('tasks', task));
          const v = { id: task, status: 'Completed', version: t.version, message: 'finished' };
          await taskOperation(db, c, repo, h.secretary.id, k, 'status', v, 'task:' + task, (s, r) =>
            mutate(r, h.secretary, 'status', v, s),
          );
        };
        await status();
        await status();
        const rows = (
          await db.query(
            "SELECT user_id FROM hvr_push_deliveries WHERE event_type='task_completed'",
          )
        ).rows;
        assert.deepEqual(rows, [{ user_id: h.agent.id }]);
        await drainPushQueue(db, c, repo, send);
        assert.equal(pushed.length, 2);
        await db.query('UPDATE hvr_push_preferences SET secretary_enabled=false WHERE user_id=$1', [
          h.secretary.id,
        ]);
        const ignored = await create();
        assert.equal(
          (await db.query('SELECT * FROM hvr_push_deliveries WHERE task_id=$1', [ignored])).rows
            .length,
          0,
        );
        await db.query("DELETE FROM public.hvr_push_devices WHERE owner_id='global2'");
        assert.equal(
          (await db.query('SELECT * FROM hvr_push_subscriptions WHERE user_id=$1', [h.agent.id]))
            .rows.length,
          0,
        );
        assert.throws(() => subscriptionInput.parse({ ...sub(1), endpoint: 'https://127.0.0.1/' }));
      } finally {
        await engine.close();
      }
    },
  );
}
