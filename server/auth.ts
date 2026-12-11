/** Own logins: admin / manager accounts and kiosk tablets. Sessions are random tokens stored hashed. */
import { Router, type Request, type Response, type NextFunction } from "express";
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { q, one, audit } from "./db";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
export const COOKIE = "lg_faceid";
export const ROLES = ["admin", "manager", "kiosk"] as const;
export type Role = (typeof ROLES)[number];
export interface AuthUser { id: number; login: string; name: string; role: Role }

declare module "express-serve-static-core" { interface Request { user?: AuthUser } }

export class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }

export async function hashPassword(pw: string) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("hex")}$${(await scrypt(pw, salt, 32)).toString("hex")}`;
}
export async function checkPassword(pw: string, stored: string) {
  const [kind, salt, hash] = stored.split("$");
  if (kind !== "scrypt" || !salt || !hash) return false;
  const got = await scrypt(pw, Buffer.from(salt, "hex"), 32);
  const want = Buffer.from(hash, "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function cookieOf(req: Request): string | null {
  const raw = req.headers.cookie ?? "";
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE) return decodeURIComponent(v.join("="));
  }
  return null;
}

async function startSession(req: Request, res: Response, user: { id: number; role: string }) {
  const token = randomBytes(32).toString("base64url");
  // A kiosk tablet stays signed in for a year; people for 30 days.
  const days = user.role === "kiosk" ? 365 : 30;
  await q(`INSERT INTO sessions(token_hash, user_id, expires_at) VALUES ($1,$2, now() + make_interval(days => $3))`, [sha(token), user.id, days]);
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: "lax", secure: req.secure, maxAge: days * 86400_000, path: "/" });
}

/** Loads req.user from the session cookie (if any). */
export async function loadUser(req: Request, _res: Response, next: NextFunction) {
  try {
    const token = cookieOf(req);
    if (token) {
      const u = await one<AuthUser>(`SELECT u.id, u.login, u.name, u.role FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.expires_at > now() AND u.is_active`, [sha(token)]);
      if (u) req.user = u;
    }
    next();
  } catch (e) { next(e); }
}

export function need(...roles: Role[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) { res.status(401).json({ error: "Войдите в систему" }); return; }
    if (!roles.includes(req.user.role)) { res.status(403).json({ error: "Нет доступа" }); return; }
    next();
  };
}

/** Wraps an async handler: HttpError → its status; unique violation → 409. */
export function h(fn: (req: Request, res: Response) => Promise<unknown>) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try { await fn(req, res); }
    catch (e) {
      if (e instanceof HttpError) { res.status(e.status).json({ error: e.message }); return; }
      if ((e as { code?: string })?.code === "23505") { res.status(409).json({ error: "Такая запись уже есть" }); return; }
      next(e);
    }
  };
}

function validLogin(v: unknown) {
  const s = String(v ?? "").trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,40}$/.test(s)) throw new HttpError(400, "Логин: 3–40 латинских букв, цифр, точек, дефисов");
  return s;
}
function validPassword(v: unknown) {
  const s = String(v ?? "");
  if (s.length < 8) throw new HttpError(400, "Пароль — не короче 8 символов");
  return s;
}

const failures = new Map<string, { n: number; until: number }>();

export const authRouter = Router();

authRouter.get("/auth/status", h(async (req, res) => {
  const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM users`);
  res.json({ needsSetup: n === 0, user: req.user ?? null });
}));

/** First run: create the owner account. Works only while there are no users at all. */
authRouter.post("/auth/setup", h(async (req, res) => {
  const login = validLogin(req.body?.login), password = validPassword(req.body?.password);
  const name = String(req.body?.name ?? "").trim() || "Администратор";
  const hash = await hashPassword(password);
  const [u] = await q<{ id: number; role: string }>(
    `INSERT INTO users(login, password_hash, name, role) SELECT $1,$2,$3,'admin' WHERE NOT EXISTS (SELECT 1 FROM users) RETURNING id, role`, [login, hash, name]);
  if (!u) throw new HttpError(409, "Администратор уже создан — войдите");
  await startSession(req, res, u);
  await audit(u.id, "setup", "user", u.id);
  res.status(201).json({ ok: true });
}));

authRouter.post("/auth/login", h(async (req, res) => {
  const login = String(req.body?.login ?? "").trim().toLowerCase();
  const key = `${req.ip}|${login}`;
  const f = failures.get(key);
  if (f && f.until > Date.now()) throw new HttpError(429, "Слишком много попыток. Подождите минуту.");
  const u = await one<{ id: number; role: string; password_hash: string; is_active: boolean }>(`SELECT id, role, password_hash, is_active FROM users WHERE login = $1`, [login]);
  if (!u || !u.is_active || !(await checkPassword(String(req.body?.password ?? ""), u.password_hash))) {
    const n = (f && f.until > Date.now() - 10 * 60_000 ? f.n : 0) + 1;
    failures.set(key, { n, until: n >= 5 ? Date.now() + 60_000 : Date.now() });
    throw new HttpError(401, "Неверный логин или пароль");
  }
  failures.delete(key);
  await startSession(req, res, u);
  res.json({ ok: true });
}));

authRouter.post("/auth/logout", h(async (req, res) => {
  const token = cookieOf(req);
  if (token) await q(`DELETE FROM sessions WHERE token_hash = $1`, [sha(token)]);
  res.clearCookie(COOKIE, { path: "/" });
  res.json({ ok: true });
}));

// ─── Accounts (admin only) ──────────────────────────────────────────────────

authRouter.get("/users", need("admin"), h(async (_req, res) => {
  res.json(await q(`SELECT id, login, name, role, is_active AS "isActive", created_at AS "createdAt" FROM users ORDER BY is_active DESC, role, name`));
}));

authRouter.post("/users", need("admin"), h(async (req, res) => {
  const login = validLogin(req.body?.login), password = validPassword(req.body?.password);
  const role = String(req.body?.role ?? "");
  if (!ROLES.includes(role as Role)) throw new HttpError(400, "Неизвестная роль");
  const name = String(req.body?.name ?? "").trim();
  if (!name) throw new HttpError(400, "Укажите имя");
  const [u] = await q<{ id: number }>(`INSERT INTO users(login, password_hash, name, role) VALUES ($1,$2,$3,$4) RETURNING id`, [login, await hashPassword(password), name, role]);
  await audit(req.user!.id, "create", "user", u.id, { login, role });
  res.status(201).json(u);
}));

authRouter.patch("/users/:id", need("admin"), h(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) throw new HttpError(404, "Нет такого пользователя");
  const u = await one<{ id: number }>(`SELECT id FROM users WHERE id = $1`, [id]);
  if (!u) throw new HttpError(404, "Нет такого пользователя");
  const b = req.body ?? {};
  if (id === req.user!.id && (b.isActive === false || (b.role && b.role !== "admin"))) throw new HttpError(400, "Нельзя отключить или понизить самого себя");
  if (b.role !== undefined && !ROLES.includes(b.role)) throw new HttpError(400, "Неизвестная роль");
  if (b.name !== undefined && !String(b.name).trim()) throw new HttpError(400, "Укажите имя");
  const hash = b.password ? await hashPassword(validPassword(b.password)) : null;
  await q(`UPDATE users SET name = COALESCE($2, name), role = COALESCE($3, role), is_active = COALESCE($4, is_active), password_hash = COALESCE($5, password_hash) WHERE id = $1`,
    [id, b.name === undefined ? null : String(b.name).trim(), b.role ?? null, typeof b.isActive === "boolean" ? b.isActive : null, hash]);
  // Disabled account or new password: sign out everywhere.
  if (b.isActive === false || hash) await q(`DELETE FROM sessions WHERE user_id = $1`, [id]);
  await audit(req.user!.id, "update", "user", id, { fields: Object.keys(b).filter((k) => k !== "password").concat(hash ? ["password"] : []) });
  res.json({ ok: true });
}));
