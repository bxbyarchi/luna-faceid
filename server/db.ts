import pg from "pg";

// Keep DATE columns as "yyyy-mm-dd" strings (pg would turn them into local-midnight Dates).
pg.types.setTypeParser(1082, (v) => v);
// NUMERIC → number (rates are small).
pg.types.setTypeParser(1700, (v) => (v == null ? null : Number(v)));

const url = process.env.DATABASE_URL;
const ssl = url && !/localhost|127\.0\.0\.1|@postgres[:/]|sslmode=disable/.test(url) ? { rejectUnauthorized: false } : undefined;
export const pool = new pg.Pool({ connectionString: url, ssl, max: 5 });

export async function q<T extends pg.QueryResultRow = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  return (await pool.query<T>(text, params)).rows;
}
export async function one<T extends pg.QueryResultRow = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T | undefined> {
  return (await pool.query<T>(text, params)).rows[0];
}
export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try { await c.query("BEGIN"); const r = await fn(c); await c.query("COMMIT"); return r; }
  catch (e) { await c.query("ROLLBACK"); throw e; }
  finally { c.release(); }
}

/**
 * Schema changes, applied once each in order. Table and column names match the Luna Garden CRM
 * (staff, staff_schedules, attendance, staff_faces) so the data can be moved into it later.
 */
const MIGRATIONS: string[] = [
  `CREATE TABLE users (
     id serial PRIMARY KEY, login text NOT NULL UNIQUE, password_hash text NOT NULL, name text NOT NULL,
     role text NOT NULL, is_active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now());
   CREATE TABLE sessions (
     token_hash text PRIMARY KEY, user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
   CREATE TABLE staff (
     id serial PRIMARY KEY, name text NOT NULL, position text, phone text, department text,
     is_active boolean NOT NULL DEFAULT true, hourly_rate numeric(12,2), shift_rate numeric(12,2),
     pin_hash text, hire_date date, notes text, photo_consent_at timestamptz,
     created_at timestamptz NOT NULL DEFAULT now());
   CREATE UNIQUE INDEX staff_pin_hash_uq ON staff(pin_hash) WHERE pin_hash IS NOT NULL;
   CREATE TABLE staff_schedules (
     id serial PRIMARY KEY, staff_id integer NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
     date date NOT NULL, start_time text NOT NULL, end_time text NOT NULL, note text,
     no_show_notified_at timestamptz, created_by integer, created_at timestamptz NOT NULL DEFAULT now());
   CREATE UNIQUE INDEX staff_schedules_staff_date_uq ON staff_schedules(staff_id, date);
   CREATE TABLE photos (id serial PRIMARY KEY, data bytea NOT NULL, mime text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
   CREATE TABLE attendance (
     id serial PRIMARY KEY, staff_id integer NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
     check_in_at timestamptz NOT NULL, check_out_at timestamptz,
     check_in_photo_id integer REFERENCES photos(id) ON DELETE SET NULL,
     check_out_photo_id integer REFERENCES photos(id) ON DELETE SET NULL,
     method text NOT NULL DEFAULT 'kiosk', checkout_reminded_at timestamptz, note text, edited_by integer,
     created_at timestamptz NOT NULL DEFAULT now());
   CREATE UNIQUE INDEX attendance_one_open_uq ON attendance(staff_id) WHERE check_out_at IS NULL;
   CREATE INDEX attendance_check_in_idx ON attendance(check_in_at);
   CREATE TABLE staff_faces (
     id serial PRIMARY KEY, staff_id integer NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
     descriptor real[] NOT NULL, created_by integer, created_at timestamptz NOT NULL DEFAULT now());
   CREATE TABLE audit_log (
     id serial PRIMARY KEY, user_id integer, action text NOT NULL, entity text NOT NULL, entity_id integer,
     details text, created_at timestamptz NOT NULL DEFAULT now());`,
];

export async function migrate() {
  await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
  const done = new Set((await q<{ version: number }>(`SELECT version FROM schema_migrations`)).map((r) => r.version));
  for (let i = 0; i < MIGRATIONS.length; i++) {
    if (done.has(i + 1)) continue;
    await tx(async (c) => {
      await c.query(`SELECT pg_advisory_xact_lock(7314)`);
      const again = await c.query(`SELECT 1 FROM schema_migrations WHERE version = $1`, [i + 1]);
      if (again.rowCount) return;
      await c.query(MIGRATIONS[i]);
      await c.query(`INSERT INTO schema_migrations(version) VALUES ($1)`, [i + 1]);
    });
  }
}

export async function audit(userId: number | null, action: string, entity: string, entityId: number | null, details?: unknown) {
  await pool.query(`INSERT INTO audit_log(user_id, action, entity, entity_id, details) VALUES ($1,$2,$3,$4,$5)`,
    [userId, action, entity, entityId, details == null ? null : typeof details === "string" ? details : JSON.stringify(details)]);
}
