/** Staff cards, faces, kiosk check-in/out, schedule, attendance log, timesheet. */
import { Router, type Request } from "express";
import { createHash } from "node:crypto";
import { q, one, tx, audit } from "./db";
import { need, h, HttpError } from "./auth";
import { bestMatch, isDescriptor, consistentSamples } from "./faceMath";
import { summarize, planWindow, addDays, isDate, isTime, type PlanRow, type PresenceRow } from "./timesheet";
import { localDateTime, toLocal } from "./time";
import { sendTelegram } from "./notify";

export const router = Router();
const EDIT = need("admin", "manager");
const KIOSK = need("admin", "manager", "kiosk");
export const DEPARTMENTS = ["kitchen", "bar", "pastry", "hall", "admin", "tech", "other"] as const;
const DEPT_RU: Record<string, string> = { kitchen: "Кухня", bar: "Бар", pastry: "Кондитерка", hall: "Зал", admin: "Администрация", tech: "Техперсонал", other: "Другое" };

// PINs are short, so hashing only keeps them out of plain sight; the real protection is the
// kiosk's rate limit and that the kiosk needs a login.
export const pinHash = (pin: string) => createHash("sha256").update(`lg-pin:${pin}`).digest("hex");
const intId = (v: unknown) => { const n = Number(v); if (!Number.isInteger(n) || n <= 0) throw new HttpError(404, "Не найдено"); return n; };
const num = (v: unknown) => (v === "" || v == null ? null : Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : (() => { throw new HttpError(400, "Неверная ставка"); })());

async function staffById(id: number) {
  const s = await one<{ id: number; name: string; is_active: boolean; photo_consent_at: Date | null }>(`SELECT id, name, is_active, photo_consent_at FROM staff WHERE id = $1`, [id]);
  if (!s) throw new HttpError(404, "Сотрудник не найден");
  return s;
}

async function savePhoto(dataUrl: unknown): Promise<number | null> {
  if (dataUrl == null || dataUrl === "") return null;
  const m = typeof dataUrl === "string" ? /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl) : null;
  if (!m) throw new HttpError(400, "Неверное фото");
  const buf = Buffer.from(m[2], "base64");
  if (buf.length > 1_000_000) throw new HttpError(400, "Фото слишком большое");
  const [r] = await q<{ id: number }>(`INSERT INTO photos(data, mime) VALUES ($1,$2) RETURNING id`, [buf, m[1]]);
  return r.id;
}
const photoUrl = (id: number | null) => (id ? `/api/photos/${id}` : null);

// ─── Staff cards ────────────────────────────────────────────────────────────

router.get("/staff", EDIT, h(async (_req, res) => {
  res.json(await q(`SELECT s.id, s.name, s.position, s.phone, s.department, s.is_active AS "isActive", s.hourly_rate AS "hourlyRate", s.shift_rate AS "shiftRate",
      s.pin_hash IS NOT NULL AS "hasPin", s.hire_date AS "hireDate", s.notes, s.photo_consent_at AS "photoConsentAt",
      (SELECT count(*)::int FROM staff_faces f WHERE f.staff_id = s.id) AS "faceSamples",
      (SELECT a.check_in_at FROM attendance a WHERE a.staff_id = s.id AND a.check_out_at IS NULL) AS "openSince"
    FROM staff s ORDER BY s.is_active DESC, s.name`));
}));

async function staffValues(body: Record<string, unknown>, id: number | null) {
  const v: Record<string, unknown> = {};
  if (body.name !== undefined) { const n = String(body.name ?? "").trim(); if (!n) throw new HttpError(400, "Укажите имя"); v.name = n; }
  for (const k of ["position", "phone", "notes"] as const) if (body[k] !== undefined) v[k] = body[k] ? String(body[k]).trim() : null;
  if (body.department !== undefined) {
    if (body.department && !DEPARTMENTS.includes(body.department as never)) throw new HttpError(400, "Неизвестный отдел");
    v.department = body.department || null;
  }
  if (body.isActive !== undefined) v.is_active = !!body.isActive;
  if (body.hourlyRate !== undefined) v.hourly_rate = num(body.hourlyRate);
  if (body.shiftRate !== undefined) v.shift_rate = num(body.shiftRate);
  if (body.hireDate !== undefined) { if (body.hireDate && !isDate(body.hireDate)) throw new HttpError(400, "Неверная дата"); v.hire_date = body.hireDate || null; }
  if (body.pin !== undefined) {
    if (body.pin === null || body.pin === "") v.pin_hash = null;
    else {
      if (!/^\d{4,6}$/.test(String(body.pin))) throw new HttpError(400, "PIN — от 4 до 6 цифр");
      const hsh = pinHash(String(body.pin));
      const other = await one<{ id: number }>(`SELECT id FROM staff WHERE pin_hash = $1`, [hsh]);
      if (other && other.id !== id) throw new HttpError(409, "Этот PIN уже у другого сотрудника — выберите другой");
      v.pin_hash = hsh;
    }
  }
  if (body.photoConsent !== undefined) v.photo_consent_at = body.photoConsent ? new Date() : null;
  return v;
}

router.post("/staff", EDIT, h(async (req, res) => {
  const v = await staffValues(req.body ?? {}, null);
  if (!v.name) throw new HttpError(400, "Укажите имя");
  const cols = Object.keys(v);
  const [row] = await q<{ id: number }>(`INSERT INTO staff(${cols.join(",")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`, Object.values(v));
  await audit(req.user!.id, "create", "staff", row.id);
  res.status(201).json(row);
}));

router.patch("/staff/:id", EDIT, h(async (req, res) => {
  const s = await staffById(intId(req.params.id));
  const body = { ...(req.body ?? {}) };
  if (body.photoConsent !== undefined && !!body.photoConsent === !!s.photo_consent_at) delete body.photoConsent;
  const v = await staffValues(body, s.id);
  const cols = Object.keys(v);
  if (cols.length) await q(`UPDATE staff SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")} WHERE id = $1`, [s.id, ...Object.values(v)]);
  // Without consent (or after dismissal) biometric data may not be kept.
  if (v.photo_consent_at === null || v.is_active === false) await q(`DELETE FROM staff_faces WHERE staff_id = $1`, [s.id]);
  await audit(req.user!.id, "update", "staff", s.id, { fields: cols.map((c) => (c === "pin_hash" ? "pin" : c)) });
  res.json({ ok: true });
}));

// ─── Face enrolment ─────────────────────────────────────────────────────────

router.put("/staff/:id/faces", EDIT, h(async (req, res) => {
  const s = await staffById(intId(req.params.id));
  if (!s.photo_consent_at) throw new HttpError(400, "Сначала отметьте письменное согласие сотрудника на фото и распознавание лица");
  if (!s.is_active) throw new HttpError(400, "Сотрудник уволен");
  const samples = req.body?.descriptors;
  if (!Array.isArray(samples) || samples.length < 3 || samples.length > 10 || !samples.every(isDescriptor)) throw new HttpError(400, "Нужно от 3 до 10 снимков лица");
  if (!consistentSamples(samples)) throw new HttpError(400, "Снимки похожи на разных людей — повторите, чтобы в кадре был только сотрудник");
  // Someone else's face must not end up on this card.
  const others = (await q<{ staffId: number; descriptor: number[] }>(`SELECT staff_id AS "staffId", descriptor FROM staff_faces WHERE staff_id <> $1`, [s.id]));
  const clash = bestMatch(samples[0], others);
  if (clash.staffId != null) {
    const o = await one<{ name: string }>(`SELECT name FROM staff WHERE id = $1`, [clash.staffId]);
    throw new HttpError(409, `Это лицо уже зарегистрировано у сотрудника «${o?.name ?? clash.staffId}»`);
  }
  await tx(async (c) => {
    await c.query(`DELETE FROM staff_faces WHERE staff_id = $1`, [s.id]);
    for (const d of samples as number[][]) await c.query(`INSERT INTO staff_faces(staff_id, descriptor, created_by) VALUES ($1,$2,$3)`, [s.id, d, req.user!.id]);
  });
  await audit(req.user!.id, "update", "staff", s.id, `Лицо зарегистрировано (${samples.length} снимков)`);
  res.json({ ok: true, samples: samples.length });
}));

router.delete("/staff/:id/faces", EDIT, h(async (req, res) => {
  const s = await staffById(intId(req.params.id));
  await q(`DELETE FROM staff_faces WHERE staff_id = $1`, [s.id]);
  await audit(req.user!.id, "update", "staff", s.id, "Лицо удалено");
  res.status(204).end();
}));

async function matchFace(descriptor: unknown) {
  if (!isDescriptor(descriptor)) throw new HttpError(400, "Неверные данные лица");
  const enrolled = await q<{ staffId: number; descriptor: number[] }>(`SELECT f.staff_id AS "staffId", f.descriptor FROM staff_faces f JOIN staff s ON s.id = f.staff_id
    WHERE s.is_active AND s.photo_consent_at IS NOT NULL`);
  return bestMatch(descriptor, enrolled);
}

// ─── Kiosk ──────────────────────────────────────────────────────────────────

router.get("/kiosk/faces-enabled", KIOSK, h(async (_req, res) => {
  const [{ n }] = await q<{ n: number }>(`SELECT count(DISTINCT staff_id)::int AS n FROM staff_faces`);
  res.json({ staff: n });
}));

/** Who is in front of the camera — no side effects; the kiosk then asks "is it you?". */
router.post("/kiosk/identify", KIOSK, h(async (req, res) => {
  const m = await matchFace(req.body?.descriptor);
  if (m.staffId == null) { res.json({ found: false, reason: m.reason }); return; }
  const s = await one<{ name: string }>(`SELECT name FROM staff WHERE id = $1`, [m.staffId]);
  const open = await one(`SELECT id FROM attendance WHERE staff_id = $1 AND check_out_at IS NULL`, [m.staffId]);
  // Shown as "similarity": distance 0 → 100 %, the 0.5 threshold → ~83 %.
  const percent = Math.max(0, Math.min(99, Math.round(100 * (1 - (m.distance / 1.2) ** 2))));
  res.json({ found: true, staffName: s!.name, action: open ? "out" : "in", percent });
}));

const pinFailures = new Map<string, { n: number; until: number }>();
type StaffRow = { id: number; name: string };

router.post("/kiosk", KIOSK, h(async (req, res) => {
  const key = String(req.user!.id);
  const f = pinFailures.get(key);
  if (f && f.until > Date.now()) throw new HttpError(429, "Слишком много неверных PIN. Подождите минуту.");
  let s: StaffRow | undefined;
  let method = "kiosk";
  if (req.body?.descriptor) {
    // The server matches again: the kiosk's "it's you" is never trusted on its own.
    const m = await matchFace(req.body.descriptor);
    if (m.staffId == null) throw new HttpError(404, "Лицо не узнано — введите PIN");
    s = await one<StaffRow>(`SELECT id, name FROM staff WHERE id = $1 AND is_active`, [m.staffId]);
    if (!s) throw new HttpError(404, "Лицо не узнано — введите PIN");
    method = "face";
  } else {
    const pin = String(req.body?.pin ?? "");
    s = /^\d{4,6}$/.test(pin) ? await one<StaffRow>(`SELECT id, name FROM staff WHERE pin_hash = $1 AND is_active`, [pinHash(pin)]) : undefined;
    if (!s) {
      const n = (f && f.until > Date.now() - 120_000 ? f.n : 0) + 1;
      pinFailures.set(key, { n, until: n >= 5 ? Date.now() + 60_000 : Date.now() });
      throw new HttpError(404, "Неверный PIN");
    }
    pinFailures.delete(key);
  }
  const now = new Date();
  const open = await one<{ id: number; check_in_at: Date }>(`SELECT id, check_in_at FROM attendance WHERE staff_id = $1 AND check_out_at IS NULL`, [s.id]);
  // A second tap within 2 minutes is almost always a mistake — ask before closing the shift.
  if (open && now.getTime() - open.check_in_at.getTime() < 120_000 && !req.body?.confirm) {
    res.json({ action: "confirm", staffName: s.name, message: `Вы отметили приход в ${toLocal(open.check_in_at).time}. Закрыть смену уже сейчас?` }); return;
  }
  const photo = await savePhoto(req.body?.photo);
  const today = toLocal(now).date;
  const plan = await one<{ date: string; start_time: string; end_time: string }>(`SELECT date, start_time, end_time FROM staff_schedules WHERE staff_id = $1 AND date = ANY($2::date[]) ORDER BY date DESC LIMIT 1`, [s.id, [addDays(today, -1), today]]);
  const w = plan ? planWindow(plan.date, plan.start_time, plan.end_time) : null;
  const relevant = w && w.end.getTime() + 4 * 3600_000 > now.getTime() ? w : null;

  if (open) {
    await q(`UPDATE attendance SET check_out_at = $2, check_out_photo_id = $3 WHERE id = $1`, [open.id, now, photo]);
    const workedMin = Math.round((now.getTime() - open.check_in_at.getTime()) / 60_000);
    const overtimeMin = relevant ? Math.max(0, Math.round((now.getTime() - relevant.end.getTime()) / 60_000)) : 0;
    res.json({ action: "out", staffName: s.name, at: now, since: open.check_in_at, workedMin, overtimeMin, earlyMin: relevant ? Math.max(0, Math.round((relevant.end.getTime() - now.getTime()) / 60_000)) : 0 });
  } else {
    const [row] = await q<{ id: number }>(`INSERT INTO attendance(staff_id, check_in_at, check_in_photo_id, method) VALUES ($1,$2,$3,$4) RETURNING id`, [s.id, now, photo, method]);
    const late = relevant ? Math.max(0, Math.round((now.getTime() - relevant.start.getTime()) / 60_000)) : 0;
    const lateMin = late > 5 ? late : 0;
    if (lateMin) void sendTelegram(`🕐 ${s.name} пришёл(ла) в ${toLocal(now).time}, смена с ${plan!.start_time} — опоздание ${lateMin} мин.`);
    res.json({ action: "in", id: row.id, staffName: s.name, at: now, plan: relevant && plan ? { startTime: plan.start_time, endTime: plan.end_time } : null, lateMin });
  }
}));

router.get("/photos/:id", EDIT, h(async (req, res) => {
  const p = await one<{ data: Buffer; mime: string }>(`SELECT data, mime FROM photos WHERE id = $1`, [intId(req.params.id)]);
  if (!p) throw new HttpError(404, "Нет фото");
  res.setHeader("Content-Type", p.mime); res.setHeader("Cache-Control", "private, max-age=86400"); res.end(p.data);
}));

// ─── Schedule ───────────────────────────────────────────────────────────────

function range(req: Request) {
  const from = req.query.from, to = req.query.to;
  if (!isDate(from) || !isDate(to) || from > to) throw new HttpError(400, "Укажите период");
  if (Date.parse(to) - Date.parse(from) > 92 * 86400_000) throw new HttpError(400, "Период не больше 3 месяцев");
  return { from, to };
}

type StaffFull = { id: number; name: string; position: string | null; department: string | null; isActive: boolean; hourlyRate: number | null; shiftRate: number | null };

async function loadPeriod(from: string, to: string, staffId?: number) {
  const staff = await q<StaffFull>(`SELECT id, name, position, department, is_active AS "isActive", hourly_rate AS "hourlyRate", shift_rate AS "shiftRate"
    FROM staff WHERE ($1::int IS NULL OR id = $1) ORDER BY name`, [staffId ?? null]);
  const plans = await q<PlanRow & { note: string | null }>(`SELECT id, staff_id AS "staffId", date, start_time AS "startTime", end_time AS "endTime", note
    FROM staff_schedules WHERE date BETWEEN $1 AND $2 AND ($3::int IS NULL OR staff_id = $3)`, [from, to, staffId ?? null]);
  // Presence a little wider than the period so overnight / early arrivals still match their plan.
  const start = new Date(localDateTime(from, "00:00")!.getTime() - 6 * 3600_000);
  const end = new Date(localDateTime(addDays(to, 1), "00:00")!.getTime() + 6 * 3600_000);
  const presence = await q<PresenceRow & { method: string; note: string | null; checkInPhotoId: number | null; checkOutPhotoId: number | null; editedBy: string | null }>(
    `SELECT a.id, a.staff_id AS "staffId", a.check_in_at AS "checkInAt", a.check_out_at AS "checkOutAt", a.method, a.note,
       a.check_in_photo_id AS "checkInPhotoId", a.check_out_photo_id AS "checkOutPhotoId", u.name AS "editedBy"
     FROM attendance a LEFT JOIN users u ON u.id = a.edited_by
     WHERE a.check_in_at >= $1 AND a.check_in_at < $2 AND ($3::int IS NULL OR a.staff_id = $3) ORDER BY a.check_in_at`, [start, end, staffId ?? null]);
  return { staff, plans, presence };
}

router.get("/schedule", EDIT, h(async (req, res) => {
  const { from, to } = range(req);
  const { staff, plans, presence } = await loadPeriod(from, to);
  const sum = summarize(staff.map((s) => s.id), plans, presence, new Map(), { now: new Date() });
  const status = new Map(sum.flatMap((s) => s.plans.map((p) => [p.planId, p] as const)));
  res.json({
    staff: staff.filter((s) => s.isActive || plans.some((p) => p.staffId === s.id)).map((s) => ({ id: s.id, name: s.name, position: s.position, department: s.department })),
    plans: plans.map((p) => { const st = status.get(p.id); return { ...p, status: st?.status ?? "upcoming", lateMin: st?.lateMin ?? 0, workedMin: st?.workedMin ?? 0 }; }),
  });
}));

router.put("/schedule", EDIT, h(async (req, res) => {
  const { staffId, date, startTime, endTime, note } = req.body ?? {};
  const s = await staffById(intId(staffId));
  if (!isDate(date)) throw new HttpError(400, "Неверная дата");
  if (startTime == null || startTime === "") {
    await q(`DELETE FROM staff_schedules WHERE staff_id = $1 AND date = $2`, [s.id, date]);
    res.json({ ok: true, deleted: true }); return;
  }
  if (!isTime(startTime) || !isTime(endTime)) throw new HttpError(400, "Время в формате ЧЧ:ММ");
  if (startTime === endTime) throw new HttpError(400, "Начало и конец смены совпадают");
  const [row] = await q(`INSERT INTO staff_schedules(staff_id, date, start_time, end_time, note, created_by) VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT (staff_id, date) DO UPDATE SET start_time = EXCLUDED.start_time, end_time = EXCLUDED.end_time, note = EXCLUDED.note, no_show_notified_at = NULL
    RETURNING id`, [s.id, date, startTime, endTime, note ? String(note) : null, req.user!.id]);
  res.json(row);
}));

router.post("/schedule/copy-week", EDIT, h(async (req, res) => {
  const { fromMonday, toMonday } = req.body ?? {};
  if (!isDate(fromMonday) || !isDate(toMonday) || fromMonday === toMonday) throw new HttpError(400, "Неверные недели");
  const shift = Math.round((Date.parse(toMonday) - Date.parse(fromMonday)) / 86400_000);
  const rows = await q(`INSERT INTO staff_schedules(staff_id, date, start_time, end_time, note, created_by)
    SELECT p.staff_id, p.date + $3::int, p.start_time, p.end_time, p.note, $4 FROM staff_schedules p JOIN staff s ON s.id = p.staff_id
    WHERE s.is_active AND p.date BETWEEN $1::date AND $2::date ON CONFLICT DO NOTHING RETURNING id`, [fromMonday, addDays(fromMonday, 6), shift, req.user!.id]);
  const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM staff_schedules p JOIN staff s ON s.id = p.staff_id WHERE s.is_active AND p.date BETWEEN $1::date AND $2::date`, [fromMonday, addDays(fromMonday, 6)]);
  res.json({ copied: rows.length, skipped: n - rows.length });
}));

// ─── Today board ────────────────────────────────────────────────────────────

router.get("/board", EDIT, h(async (_req, res) => {
  const now = new Date();
  const today = toLocal(now).date;
  const { staff, plans, presence } = await loadPeriod(addDays(today, -1), today);
  const sum = summarize(staff.map((s) => s.id), plans, presence, new Map(), { now });
  const name = new Map(staff.map((s) => [s.id, s]));
  const shifts = sum.flatMap((s) => s.plans.filter((p) => p.date === today || p.status === "in_progress" || p.status === "missing").map((p) => {
    const plan = plans.find((x) => x.id === p.planId)!;
    const first = presence.find((a) => p.attendanceIds.includes(a.id));
    return { staffId: s.staffId, name: name.get(s.staffId)!.name, position: name.get(s.staffId)!.position, startTime: plan.startTime, endTime: plan.endTime, status: p.status, lateMin: p.lateMin, checkInAt: first?.checkInAt ?? null };
  })).sort((a, b) => a.startTime.localeCompare(b.startTime));
  const onShift = presence.filter((a) => !a.checkOutAt && now.getTime() - a.checkInAt.getTime() < 16 * 3600_000)
    .map((a) => ({ staffId: a.staffId, name: name.get(a.staffId)?.name, position: name.get(a.staffId)?.position, since: a.checkInAt, method: a.method, photo: photoUrl(a.checkInPhotoId) }));
  res.json({ today, onShift, shifts, activeStaff: staff.filter((s) => s.isActive).length });
}));

// ─── Attendance log and corrections ─────────────────────────────────────────

router.get("/attendance", EDIT, h(async (req, res) => {
  const { from, to } = range(req);
  const staffId = req.query.staffId ? intId(req.query.staffId) : undefined;
  const { staff, presence } = await loadPeriod(from, to, staffId);
  const name = new Map(staff.map((s) => [s.id, s.name]));
  res.json(presence.filter((p) => { const d = toLocal(p.checkInAt).date; return d >= from && d <= to; }).reverse().map((p) => ({
    id: p.id, staffId: p.staffId, staffName: name.get(p.staffId), checkInAt: p.checkInAt, checkOutAt: p.checkOutAt, method: p.method, note: p.note,
    checkInPhoto: photoUrl(p.checkInPhotoId), checkOutPhoto: photoUrl(p.checkOutPhotoId), editedBy: p.editedBy,
    minutes: p.checkOutAt ? Math.round((p.checkOutAt.getTime() - p.checkInAt.getTime()) / 60_000) : null,
  })));
}));

function times(body: Record<string, unknown>) {
  const inAt = typeof body.checkInAt === "string" ? new Date(body.checkInAt) : null;
  const outAt = body.checkOutAt ? new Date(String(body.checkOutAt)) : null;
  if (!inAt || Number.isNaN(inAt.getTime()) || (outAt && Number.isNaN(outAt.getTime()))) throw new HttpError(400, "Неверное время");
  if (outAt && outAt <= inAt) throw new HttpError(400, "Уход должен быть позже прихода");
  if (outAt && outAt.getTime() - inAt.getTime() > 24 * 3600_000) throw new HttpError(400, "Смена не может быть длиннее суток");
  if (inAt.getTime() > Date.now() + 5 * 60_000 || (outAt && outAt.getTime() > Date.now() + 5 * 60_000)) throw new HttpError(400, "Время не может быть в будущем");
  return { inAt, outAt };
}
async function noOverlap(staffId: number, inAt: Date, outAt: Date | null, exceptId?: number) {
  const o = await one(`SELECT id FROM attendance WHERE staff_id = $1 AND ($2::int IS NULL OR id <> $2) AND check_in_at < $3 AND (check_out_at IS NULL OR check_out_at > $4)`,
    [staffId, exceptId ?? null, outAt ?? new Date(8.64e15), inAt]);
  if (o) throw new HttpError(409, "Пересекается с другой отметкой этого сотрудника");
}

router.post("/attendance", EDIT, h(async (req, res) => {
  const s = await staffById(intId(req.body?.staffId));
  const { inAt, outAt } = times(req.body ?? {});
  const note = String(req.body?.note ?? "").trim();
  if (!note) throw new HttpError(400, "Укажите причину ручной отметки");
  await noOverlap(s.id, inAt, outAt);
  const [row] = await q<{ id: number }>(`INSERT INTO attendance(staff_id, check_in_at, check_out_at, method, note, edited_by) VALUES ($1,$2,$3,'manual',$4,$5) RETURNING id`, [s.id, inAt, outAt, note, req.user!.id]);
  await audit(req.user!.id, "create", "attendance", row.id, { staffId: s.id, checkInAt: inAt, checkOutAt: outAt, note });
  res.status(201).json(row);
}));

router.patch("/attendance/:id", EDIT, h(async (req, res) => {
  const a = await one<{ id: number; staff_id: number; check_in_at: Date; check_out_at: Date | null }>(`SELECT id, staff_id, check_in_at, check_out_at FROM attendance WHERE id = $1`, [intId(req.params.id)]);
  if (!a) throw new HttpError(404, "Отметка не найдена");
  const { inAt, outAt } = times({ checkInAt: req.body?.checkInAt ?? a.check_in_at.toISOString(), checkOutAt: req.body?.checkOutAt === undefined ? a.check_out_at?.toISOString() : req.body.checkOutAt });
  const note = String(req.body?.note ?? "").trim();
  if (!note) throw new HttpError(400, "Укажите причину исправления");
  await noOverlap(a.staff_id, inAt, outAt, a.id);
  await q(`UPDATE attendance SET check_in_at = $2, check_out_at = $3, note = $4, edited_by = $5 WHERE id = $1`, [a.id, inAt, outAt, note, req.user!.id]);
  await audit(req.user!.id, "update", "attendance", a.id, { before: { checkInAt: a.check_in_at, checkOutAt: a.check_out_at }, after: { checkInAt: inAt, checkOutAt: outAt }, note });
  res.json({ ok: true });
}));

router.delete("/attendance/:id", EDIT, h(async (req, res) => {
  const a = await one<{ id: number; staff_id: number; check_in_at: Date; check_out_at: Date | null }>(`SELECT id, staff_id, check_in_at, check_out_at FROM attendance WHERE id = $1`, [intId(req.params.id)]);
  if (!a) throw new HttpError(404, "Отметка не найдена");
  await q(`DELETE FROM attendance WHERE id = $1`, [a.id]);
  await audit(req.user!.id, "delete", "attendance", a.id, { staffId: a.staff_id, checkInAt: a.check_in_at, checkOutAt: a.check_out_at });
  res.status(204).end();
}));

// ─── Timesheet ──────────────────────────────────────────────────────────────

async function timesheet(from: string, to: string) {
  const { staff, plans, presence } = await loadPeriod(from, to);
  const rates = new Map(staff.map((s) => [s.id, { hourlyRate: s.hourlyRate, shiftRate: s.shiftRate }]));
  const rows = summarize(staff.map((s) => s.id), plans, presence, rates, { now: new Date() });
  const byId = new Map(staff.map((s) => [s.id, s]));
  return rows.filter((r) => byId.get(r.staffId)!.isActive || r.plannedShifts || r.workedMin)
    .map(({ plans: _p, ...r }) => { const s = byId.get(r.staffId)!; return { ...r, name: s.name, position: s.position, department: s.department, hourlyRate: s.hourlyRate, shiftRate: s.shiftRate }; });
}

router.get("/timesheet", EDIT, h(async (req, res) => {
  const { from, to } = range(req);
  res.json(await timesheet(from, to));
}));

/** The same table for Excel: semicolon-separated, UTF-8 with BOM so Cyrillic opens correctly. */
router.get("/timesheet.csv", EDIT, h(async (req, res) => {
  const { from, to } = range(req);
  const rows = await timesheet(from, to);
  const hrs = (m: number) => (m / 60).toFixed(2).replace(".", ",");
  const cell = (v: unknown) => { const s = String(v ?? ""); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = ["Сотрудник", "Должность", "Отдел", "Смен по графику", "Часов по графику", "Дней отработано", "Часов отработано", "Опозданий", "Минут опозданий", "Ушёл раньше, мин", "Переработка, ч", "Прогулов", "Смен вне графика", "Не отметил уход", "Ставка в час", "Ставка за смену", "К оплате, сом"];
  const lines = rows.map((r) => [r.name, r.position, DEPT_RU[r.department ?? ""] ?? "", r.plannedShifts, hrs(r.plannedMin), r.workedDays, hrs(r.workedMin), r.lateCount, r.lateMin, r.earlyLeaveMin, hrs(r.overtimeMin), r.absences, r.unplannedShifts, r.forgottenCheckouts, r.hourlyRate ?? "", r.shiftRate ?? "", r.pay].map(cell).join(";"));
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="tabel-${from}-${to}.csv"`);
  res.end("﻿" + [head.join(";"), ...lines].join("\r\n"));
}));
