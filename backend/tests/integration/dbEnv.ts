/** Connection strings for the throwaway test database (docker-compose.test.yml). */
export const OWNER_DB_URL =
  process.env.TEST_OWNER_DATABASE_URL ??
  'postgresql://callsync_owner:test_owner_pw_not_secret@127.0.0.1:54329/callsync_test';

export const APP_DB_URL =
  process.env.TEST_APP_DATABASE_URL ??
  'postgresql://callsync_app:test_app_pw_not_secret@127.0.0.1:54329/callsync_test';
