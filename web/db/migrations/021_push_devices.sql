-- One browser installation can subscribe to several Spaces of the same login.
CREATE TABLE public.hvr_push_devices (
  environment text NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  owner_id text NOT NULL,
  cookie_hash text NOT NULL,
  endpoint text NOT NULL,
  keys jsonb NOT NULL,
  last_test_at timestamptz,
  PRIMARY KEY(environment,id),
  UNIQUE(environment,endpoint),
  UNIQUE(environment,cookie_hash)
);
