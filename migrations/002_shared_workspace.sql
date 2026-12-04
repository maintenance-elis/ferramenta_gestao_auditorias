INSERT INTO app_users (id, email, password_hash)
VALUES (
  '00000000-0000-0000-0000-000000000001',
  'workspace@local.invalid',
  '!disabled!'
)
ON CONFLICT (id) DO NOTHING;

DROP TABLE IF EXISTS user_sessions;
