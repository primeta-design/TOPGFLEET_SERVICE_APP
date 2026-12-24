CREATE TABLE IF NOT EXISTS users (
  id          TEXT PRIMARY KEY,
  email       TEXT NOT NULL UNIQUE,
  username    TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  role        TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin','member','driver','viewer')),
  is_owner    BOOLEAN NOT NULL DEFAULT FALSE,
  pass_hash   TEXT NOT NULL,
  totp_secret TEXT,
  totp_on     BOOLEAN NOT NULL DEFAULT FALSE,
  totp_last   BIGINT NOT NULL DEFAULT 0,
  must_change BOOLEAN NOT NULL DEFAULT FALSE,
  disabled    BOOLEAN NOT NULL DEFAULT FALSE,
  failed      INT NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash  TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  stage       TEXT NOT NULL DEFAULT 'full' CHECK (stage IN ('pw','full')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL,
  ip          TEXT,
  ua          TEXT
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
-- every fleet record (truck, trailer, driver, issue...) lives here as JSON
CREATE TABLE IF NOT EXISTS records (
  coll        TEXT NOT NULL,
  id          TEXT NOT NULL,
  data        JSONB NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by  TEXT,
  PRIMARY KEY (coll, id)
);
-- settings and other single documents (priorities, statuses, checklists, PTI...)
CREATE TABLE IF NOT EXISTS kv (
  key         TEXT PRIMARY KEY,
  value       JSONB NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by  TEXT
);
CREATE TABLE IF NOT EXISTS audit (
  id          BIGSERIAL PRIMARY KEY,
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  user_id     TEXT,
  action      TEXT NOT NULL,
  target      TEXT,
  detail      JSONB,
  ip          TEXT
);
CREATE INDEX IF NOT EXISTS audit_at ON audit(at DESC);
CREATE TABLE IF NOT EXISTS files (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  mime        TEXT NOT NULL,
  size        INT NOT NULL,
  path        TEXT NOT NULL,
  uploaded_by TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- v2: company access per user, own colour, test accounts
ALTER TABLE users ADD COLUMN IF NOT EXISTS companies JSONB;
ALTER TABLE users ADD COLUMN IF NOT EXISTS color TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS prefs JSONB NOT NULL DEFAULT '{}';
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS av_lock BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_test BOOLEAN NOT NULL DEFAULT FALSE;

-- v3: Telegram bot (private chats linked to users; one-time link codes)
CREATE TABLE IF NOT EXISTS tg_chats (
  chat_id   TEXT PRIMARY KEY,
  user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  digest    BOOLEAN NOT NULL DEFAULT TRUE,
  linked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS tg_codes (
  code    TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires TIMESTAMPTZ NOT NULL
);

-- v4: Telegram username, admin may edit members (owner grants), verified e-mail, invites
ALTER TABLE users ADD COLUMN IF NOT EXISTS tg_user TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS perm_edit BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_ok BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pend_email TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pend_tok TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pend_exp TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS invites (
  id         TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  email      TEXT NOT NULL,
  role       TEXT NOT NULL CHECK (role IN ('admin','member','viewer')),
  companies  JSONB,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ
);

-- AI assistant usage log (one row per chat message that reached the AI)
CREATE TABLE IF NOT EXISTS ai_log (
  id        BIGSERIAL PRIMARY KEY,
  at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  user_id   TEXT,
  chat_id   TEXT,
  level     TEXT,
  question  TEXT,
  answer    TEXT,
  model     TEXT,
  steps     INT NOT NULL DEFAULT 1,
  in_tok    INT NOT NULL DEFAULT 0,
  out_tok   INT NOT NULL DEFAULT 0,
  cost_in   NUMERIC(12,6) NOT NULL DEFAULT 0,
  cost_out  NUMERIC(12,6) NOT NULL DEFAULT 0,
  cost      NUMERIC(12,6) NOT NULL DEFAULT 0,
  tools     JSONB,
  comp      JSONB,
  ok        BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE INDEX IF NOT EXISTS ai_log_at ON ai_log(at DESC);
CREATE INDEX IF NOT EXISTS ai_log_user ON ai_log(user_id, at DESC);

-- v5: workspaces (multi-tenant). All existing rows stay in the 'main' workspace; 'main' belongs to the platform super-owner.
CREATE TABLE IF NOT EXISTS workspaces (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  disabled   BOOLEAN NOT NULL DEFAULT FALSE,
  lock_set   BOOLEAN NOT NULL DEFAULT TRUE,   -- settings changes wait for the super-owner's approval
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO workspaces(id,name,lock_set) VALUES('main','Main',FALSE) ON CONFLICT (id) DO NOTHING;

ALTER TABLE users    ADD COLUMN IF NOT EXISTS ws TEXT NOT NULL DEFAULT 'main';
ALTER TABLE users    ADD COLUMN IF NOT EXISTS super BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE records  ADD COLUMN IF NOT EXISTS ws TEXT NOT NULL DEFAULT 'main';
ALTER TABLE kv       ADD COLUMN IF NOT EXISTS ws TEXT NOT NULL DEFAULT 'main';
ALTER TABLE files    ADD COLUMN IF NOT EXISTS ws TEXT NOT NULL DEFAULT 'main';
ALTER TABLE invites  ADD COLUMN IF NOT EXISTS ws TEXT NOT NULL DEFAULT 'main';
ALTER TABLE audit    ADD COLUMN IF NOT EXISTS ws TEXT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS act_ws TEXT;

-- repoint primary keys so the same key / record id can exist in more than one workspace
DO $$ BEGIN
  IF (SELECT array_length(conkey,1) FROM pg_constraint WHERE conname='records_pkey' AND conrelid='records'::regclass) = 2 THEN
    ALTER TABLE records DROP CONSTRAINT records_pkey;
    ALTER TABLE records ADD CONSTRAINT records_pkey PRIMARY KEY (ws,coll,id);
  END IF;
  IF (SELECT array_length(conkey,1) FROM pg_constraint WHERE conname='kv_pkey' AND conrelid='kv'::regclass) = 1 THEN
    ALTER TABLE kv DROP CONSTRAINT kv_pkey;
    ALTER TABLE kv ADD CONSTRAINT kv_pkey PRIMARY KEY (ws,key);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS records_ws_coll ON records(ws,coll);
-- the public roadside page (/api/roadside/:tok) finds a truck by its secret token: an index instead of reading every record each time
CREATE INDEX IF NOT EXISTS records_rstok ON records ((data->>'rsTok')) WHERE coll='trucks';

-- settings changes awaiting the super-owner's approval (one row per workspace+key, newest wins)
CREATE TABLE IF NOT EXISTS pending_settings (
  ws       TEXT NOT NULL,
  key      TEXT NOT NULL,
  value    JSONB NOT NULL,
  by_user  TEXT,
  at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (ws,key)
);

-- the platform super-owner is the owner of the main workspace
UPDATE users SET super=TRUE WHERE is_owner=TRUE AND ws='main' AND super=FALSE;

-- ===== v6: safety net =====
-- Deleted records are kept 30 days so they can be put back (Settings -> Trash); a daily job removes the old ones.
CREATE TABLE IF NOT EXISTS trash (
  id          BIGSERIAL PRIMARY KEY,
  ws          TEXT NOT NULL DEFAULT 'main',
  coll        TEXT NOT NULL,
  rid         TEXT NOT NULL,
  data        JSONB NOT NULL,
  deleted_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_by  TEXT,
  via         TEXT
);
CREATE INDEX IF NOT EXISTS trash_ws_at ON trash(ws, deleted_at DESC);
-- the history of one record is read from the audit rows that name it
CREATE INDEX IF NOT EXISTS audit_up_gin ON audit USING gin ((detail->'up'));
CREATE INDEX IF NOT EXISTS audit_del_gin ON audit USING gin ((detail->'del'));
CREATE INDEX IF NOT EXISTS audit_ws_target ON audit(ws, target);
-- anonymous usage counters: how often each page / button is used (no names, no content)
CREATE TABLE IF NOT EXISTS usage_stats (
  ws   TEXT NOT NULL,
  day  DATE NOT NULL,
  key  TEXT NOT NULL,
  n    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ws, day, key)
);
-- errors the web page itself reports (a script error, a failed save), newest first
CREATE TABLE IF NOT EXISTS client_errors (
  id       BIGSERIAL PRIMARY KEY,
  ws       TEXT NOT NULL DEFAULT 'main',
  at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  user_id  TEXT,
  msg      TEXT NOT NULL,
  src      TEXT,
  page     TEXT,
  ua       TEXT,
  n        INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS client_errors_at ON client_errors(ws, at DESC);
-- the browsers an account has signed in from (a random id kept in a cookie on that browser; only its hash is stored): a sign-in from one not in this list is told to the person on Telegram
CREATE TABLE IF NOT EXISTS login_devices (
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dev_hash TEXT NOT NULL,
  dev      TEXT,
  ip       TEXT,
  first_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, dev_hash)
);
-- one-time recovery codes for 2-step sign-in (only a hash is kept)
CREATE TABLE IF NOT EXISTS recovery_codes (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash  TEXT NOT NULL,
  used_at    TIMESTAMPTZ,
  PRIMARY KEY (user_id, code_hash)
);
-- fuel-card statements (EFS, Comdata, WEX …): one row per purchase; the same purchase imported twice is kept once
CREATE TABLE IF NOT EXISTS fuel_tx (
  ws        TEXT NOT NULL DEFAULT 'main',
  id        TEXT NOT NULL,
  batch     TEXT NOT NULL,
  d         TEXT NOT NULL,                 -- the day on the statement (YYYY-MM-DD)
  tm        TEXT NOT NULL DEFAULT '',      -- the time on the statement (HH:MM), when it has one
  tid       TEXT NOT NULL DEFAULT '',      -- the site's truck ('' = the unit on the card matches no truck)
  unit      TEXT NOT NULL DEFAULT '',
  driver    TEXT NOT NULL DEFAULT '',
  card      TEXT NOT NULL DEFAULT '',
  merchant  TEXT NOT NULL DEFAULT '',
  city      TEXT NOT NULL DEFAULT '',
  st        TEXT NOT NULL DEFAULT '',
  product   TEXT NOT NULL DEFAULT '',
  kind      TEXT NOT NULL DEFAULT 'fuel',  -- fuel | reefer | def | other
  gal       DOUBLE PRECISION,
  ppg       DOUBLE PRECISION,
  amt       DOUBLE PRECISION NOT NULL DEFAULT 0,
  odo       DOUBLE PRECISION,
  far       DOUBLE PRECISION,              -- miles between the merchant's city and the truck's GPS around that time (null = not checked)
  PRIMARY KEY (ws, id)
);
CREATE INDEX IF NOT EXISTS fuel_tx_d ON fuel_tx(ws, d);
CREATE INDEX IF NOT EXISTS fuel_tx_batch ON fuel_tx(ws, batch);

-- The "Management" role (sees what the owner allows, changes nothing; only the owner adds it): a database made before it existed has the old role checks, replaced once
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN SELECT conrelid::regclass::text AS t, conname FROM pg_constraint
           WHERE contype = 'c' AND conrelid IN ('users'::regclass, 'invites'::regclass)
             AND pg_get_constraintdef(oid) LIKE '%role%' AND pg_get_constraintdef(oid) NOT LIKE '%viewer%'
  LOOP EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', c.t, c.conname); END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE contype = 'c' AND conrelid = 'users'::regclass AND pg_get_constraintdef(oid) LIKE '%viewer%') THEN
    ALTER TABLE users ADD CONSTRAINT users_role_v2 CHECK (role IN ('admin','member','driver','viewer'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE contype = 'c' AND conrelid = 'invites'::regclass AND pg_get_constraintdef(oid) LIKE '%viewer%') THEN
    ALTER TABLE invites ADD CONSTRAINT invites_role_v2 CHECK (role IN ('admin','member','viewer'));
  END IF;
END $$;

-- What the bot reads in the Telegram groups it is in (text and captions only), kept for 90 days so the AI assistant's "unit check" can search it.
-- Saved only while the owner has it switched on (Settings -> AI assistant); switching it off deletes what was saved.
CREATE TABLE IF NOT EXISTS tg_msgs (
  ws          TEXT NOT NULL DEFAULT 'main',
  chat_id     TEXT NOT NULL,
  msg_id      BIGINT NOT NULL,
  thread      TEXT,
  chat_title  TEXT,
  from_id     TEXT,
  from_name   TEXT,
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  kind        TEXT NOT NULL DEFAULT 'text',   -- text | photo | video | document | voice
  text        TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (ws, chat_id, msg_id)
);
CREATE INDEX IF NOT EXISTS tg_msgs_at ON tg_msgs(ws, at DESC);
