import { z } from 'zod';
import { after } from 'next/server';
import { drainNotifications } from './push/drain';
import { protectedContext } from './context';
import { requireCsrf } from './auth/security';
import { readBody, route, json } from './http';
import { requireWrites } from './runtime';
import { taskOperation } from './task-store/operation';
import { mutate, validateMutation, type Action } from './services/mutations';
import { ownTask } from './services/reads';
import { requireTaskReady } from './operations/task-ready';
import { requireCaseComplete } from './services/case-workflow';
import { scheduleTaskMirror } from './task-store/background';
import { createCareTask } from './services/care-task';
import { forbidden } from './errors';

export function mutationRoute(
  request: Request,
  action: Action,
  parameters: Record<string, string> = {},
) {
  return route(async () => {
    const c = await protectedContext();
    requireCsrf(request, c.csrfToken, c.config);
    await requireWrites(c.db, c.config);
    const requestId = z.uuid().parse(request.headers.get('idempotency-key'));
    const body = z.record(z.string(), z.unknown()).parse(await readBody(request));
    const data = validateMutation(action, { ...body, ...parameters }, c.user);
    if (action !== 'create' && 'id' in data) {
      await ownTask(c.repo, c.user, data.id);
      await requireTaskReady(c.db, c.config, c.repo, data.id);
    }
    const resource =
      action === 'create' ? 'create:' + c.user.id + ':' + requestId : 'task:' + parameters.id;
    if ('careEventId' in data && data.careEventId && !c.config.workspace) throw forbidden();
    const outcome =
      action === 'create' && 'careEventId' in data && data.careEventId
        ? await createCareTask(c, { ...data, careEventId: data.careEventId }, requestId)
        : await taskOperation(
            c.db,
            c.config,
            c.repo,
            c.user.id,
            requestId,
            action,
            data,
            resource,
            async (steps, repo, db) => {
              if (action === 'status' && 'status' in data && data.status === 'Completed')
                await requireCaseComplete(db, c.config, repo, c.user, parameters.id);
              return mutate(repo, c.user, action, data, steps);
            },
          );
    if (outcome.result?.id) await ownTask(c.repo, c.user, outcome.result.id);
    if (outcome.state === 'completed') scheduleTaskMirror(c.db, c.rootDb, c.config, c.repo);
    if (
      ['create', 'status'].includes(action) &&
      outcome.state === 'completed' &&
      (c.config.ENABLE_LINE_NOTIFICATIONS || !!c.config.WEB_PUSH_SPACES)
    )
      after(() => drainNotifications(c.db, c.config, c.repo).then(() => undefined));
    return json(
      { operationId: outcome.operationId, state: outcome.state, ...(outcome.result || {}) },
      outcome.state === 'completed' ? 200 : 202,
    );
  });
}
