CREATE TABLE app_users (
  id uuid PRIMARY KEY,
  email text NOT NULL,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_users_email_lowercase CHECK (email = lower(email)),
  CONSTRAINT app_users_email_length CHECK (length(email) BETWEEN 3 AND 254)
);
CREATE UNIQUE INDEX app_users_email_unique ON app_users (email);

CREATE TABLE plants (
  id text NOT NULL,
  owner_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  name text NOT NULL,
  name_key text NOT NULL,
  reference_score double precision,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plants_name_length CHECK (length(name) BETWEEN 1 AND 160),
  CONSTRAINT plants_name_key_length CHECK (length(name_key) BETWEEN 1 AND 160),
  CONSTRAINT plants_reference_score_range CHECK (
    reference_score IS NULL OR reference_score BETWEEN 0 AND 1
  ),
  CONSTRAINT plants_owner_id_unique UNIQUE (owner_id, id),
  CONSTRAINT plants_owner_name_unique UNIQUE (owner_id, name_key)
);

CREATE TABLE audits (
  id text NOT NULL,
  owner_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  plant_id text NOT NULL,
  plant_name text NOT NULL,
  auditor text NOT NULL,
  audit_date date NOT NULL,
  status text NOT NULL CHECK (status IN ('andamento', 'concluida')),
  audit_data jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT audits_plant_name_length CHECK (length(plant_name) BETWEEN 1 AND 160),
  CONSTRAINT audits_auditor_length CHECK (length(auditor) BETWEEN 1 AND 160),
  CONSTRAINT audits_data_object CHECK (jsonb_typeof(audit_data) = 'object'),
  CONSTRAINT audits_owner_id_unique PRIMARY KEY (owner_id, id),
  CONSTRAINT audits_plant_owner_fk
    FOREIGN KEY (owner_id, plant_id) REFERENCES plants(owner_id, id) ON DELETE CASCADE
);
CREATE INDEX audits_owner_date_idx ON audits (owner_id, audit_date DESC, updated_at DESC);
CREATE INDEX audits_owner_plant_date_idx ON audits (owner_id, plant_id, audit_date DESC);
CREATE INDEX audits_owner_status_idx ON audits (owner_id, status, audit_date DESC);

CREATE TABLE photos (
  id text NOT NULL,
  owner_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  audit_id text NOT NULL,
  image_data bytea NOT NULL,
  width integer NOT NULL CHECK (width BETWEEN 1 AND 1280),
  height integer NOT NULL CHECK (height BETWEEN 1 AND 1280),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT photos_owner_id_unique PRIMARY KEY (owner_id, id),
  CONSTRAINT photos_audit_owner_fk
    FOREIGN KEY (owner_id, audit_id) REFERENCES audits(owner_id, id) ON DELETE CASCADE
);
CREATE INDEX photos_owner_audit_idx ON photos (owner_id, audit_id);

CREATE TABLE user_sessions (
  sid varchar NOT NULL PRIMARY KEY,
  sess json NOT NULL,
  expire timestamp(6) NOT NULL
);
CREATE INDEX user_sessions_expire_idx ON user_sessions (expire);
