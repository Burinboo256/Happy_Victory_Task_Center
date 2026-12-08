import { send } from '@vercel/queue';
import type { CareTick } from './care';
export async function enqueueCare(message: CareTick, at: Date) {
  await send('care-reminders', message, {
    delaySeconds: Math.max(1, Math.ceil((at.valueOf() - Date.now()) / 1000)),
    retentionSeconds: 3 * 86400,
    idempotencyKey: [message.spaceId, message.agentId, message.revision, message.day].join('-'),
  });
}
