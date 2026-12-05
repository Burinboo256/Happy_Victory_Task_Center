import type { Sql } from '../db';
import type { Config } from '../config';
import type { AirtableRepository } from '../airtable/client';
import { drainLineQueue } from '../line/queue';
import { drainPushQueue } from './service';

export async function drainNotifications(db: Sql, c: Config, repo: AirtableRepository) {
  const [line, push] = await Promise.allSettled([
    drainLineQueue(db, c, repo),
    drainPushQueue(db, c, repo),
  ]);
  if (line.status === 'rejected') console.error('line_queue_unavailable');
  if (push.status === 'rejected') console.error('push_queue_unavailable');
  return {
    processed:
      (line.status === 'fulfilled' ? line.value.processed : 0) +
      (push.status === 'fulfilled' ? push.value : 0),
  };
}
