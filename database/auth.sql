BEGIN;
CREATE TABLE IF NOT EXISTS cb_users (id uuid PRIMARY KEY, email text UNIQUE NOT NULL, name text NOT NULL, password_hash text NOT NULL);
CREATE TABLE IF NOT EXISTS cb_sessions (token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES cb_users(id) ON DELETE CASCADE, expires_at timestamptz NOT NULL);
CREATE INDEX IF NOT EXISTS cb_sessions_expiry ON cb_sessions(expires_at);
CREATE TABLE IF NOT EXISTS cb_saved_boards (user_id uuid NOT NULL REFERENCES cb_users(id) ON DELETE CASCADE, room_id text NOT NULL, label text NOT NULL, saved_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(user_id, room_id));
COMMIT;
