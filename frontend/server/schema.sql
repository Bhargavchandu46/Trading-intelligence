BEGIN;
CREATE TABLE IF NOT EXISTS ni_users (
  id uuid PRIMARY KEY,
  email text UNIQUE NOT NULL CHECK (email = lower(email) AND length(email)<=254),
  salt text NOT NULL,
  digest bytea NOT NULL CHECK (octet_length(digest)=64),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ni_sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL UNIQUE REFERENCES ni_users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS ni_sessions_expiry_idx ON ni_sessions(expires_at);
CREATE TABLE IF NOT EXISTS ni_paper_accounts (
  user_id uuid PRIMARY KEY REFERENCES ni_users(id) ON DELETE CASCADE,
  starting_paise bigint NOT NULL DEFAULT 5000000 CHECK (starting_paise>=0),
  equity_paise bigint NOT NULL DEFAULT 5000000,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMIT;
