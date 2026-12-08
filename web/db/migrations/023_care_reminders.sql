CREATE TABLE hvr_care_reminders (
  environment text NOT NULL,
  agent_id text NOT NULL,
  at_time time NOT NULL,
  kinds text[] NOT NULL,
  revision uuid NOT NULL,
  PRIMARY KEY(environment,agent_id)
);
CREATE TABLE hvr_care_push_receipts (
  environment text NOT NULL,
  agent_id text NOT NULL,
  device_id uuid NOT NULL,
  sent_day date NOT NULL,
  PRIMARY KEY(environment,agent_id,device_id,sent_day),
  FOREIGN KEY(environment,device_id) REFERENCES hvr_push_subscriptions(environment,device_id) ON DELETE CASCADE
);
ALTER TABLE hvr_care_events ADD COLUMN remind_from date;
