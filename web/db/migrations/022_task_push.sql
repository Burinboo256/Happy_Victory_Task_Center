CREATE TABLE hvr_push_preferences (
  environment text NOT NULL, user_id text NOT NULL,
  channel text CHECK(channel IN ('push','line')),
  secretary_enabled boolean,
  PRIMARY KEY(environment,user_id)
);
CREATE TABLE hvr_push_subscriptions (
  environment text NOT NULL, device_id uuid NOT NULL, user_id text NOT NULL,
  role text NOT NULL CHECK(role IN ('Secretary','Agent')),
  PRIMARY KEY(environment,device_id),
  FOREIGN KEY(environment,device_id) REFERENCES public.hvr_push_devices(environment,id) ON DELETE CASCADE
);
CREATE TABLE hvr_push_deliveries (
  environment text NOT NULL, operation_id uuid NOT NULL, device_id uuid NOT NULL,
  user_id text NOT NULL, task_id text NOT NULL, event_type text NOT NULL,
  completed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','sending','accepted','failed','cancelled')),
  attempts integer NOT NULL DEFAULT 0, claim uuid, next_attempt_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(environment,operation_id,device_id),
  FOREIGN KEY(environment,device_id) REFERENCES hvr_push_subscriptions(environment,device_id) ON DELETE CASCADE
);
CREATE INDEX hvr_push_due ON hvr_push_deliveries(environment,next_attempt_at) WHERE state IN ('pending','sending');

-- Legacy LINE recipients, including rows already queued, keep their existing path.
CREATE FUNCTION hvr_choose_line_channel() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM hvr_push_preferences WHERE environment=NEW.environment
            AND user_id=NEW.user_id AND channel='push') THEN RETURN NULL; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER hvr_choose_line BEFORE INSERT ON hvr_line_deliveries FOR EACH ROW EXECUTE FUNCTION hvr_choose_line_channel();

CREATE FUNCTION hvr_queue_task_push() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE snapshot jsonb; kind text;
BEGIN
  IF OLD.state='completed' OR NEW.state<>'completed' OR NEW.result->>'id' IS NULL THEN RETURN NEW; END IF;
  IF NEW.action='create' THEN kind:='new_task';
  ELSIF NEW.action='status' AND NEW.payload->>'status'='Completed' THEN
    snapshot:=NEW.steps->'snapshot'->'value';
    IF (snapshot->'task'->>'id'=NEW.result->>'id' AND snapshot->'task'->>'status'<>'Completed') IS NOT TRUE THEN RETURN NEW; END IF;
    kind:='task_completed';
  ELSE RETURN NEW; END IF;
  INSERT INTO hvr_push_deliveries(environment,operation_id,device_id,user_id,task_id,event_type,completed_at)
    SELECT s.environment,NEW.id,s.device_id,s.user_id,NEW.result->>'id',kind,(snapshot->>'completedAt')::timestamptz
    FROM hvr_push_subscriptions s JOIN hvr_push_preferences p USING(environment,user_id)
    LEFT JOIN hvr_line_accounts l USING(environment,user_id)
    WHERE s.environment=NEW.environment AND p.channel='push'
    AND ((kind='new_task' AND s.role='Secretary' AND coalesce(p.secretary_enabled,l.enabled AND l.recipient_role='Secretary',false))
      OR (kind='task_completed' AND s.role='Agent' AND s.user_id=snapshot->'task'->>'agentId'))
    ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;
CREATE TRIGGER hvr_new_task_push AFTER UPDATE OF state ON hvr_operations
  FOR EACH ROW EXECUTE FUNCTION hvr_queue_task_push();
