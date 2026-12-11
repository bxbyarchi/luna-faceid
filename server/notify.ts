/**
 * Telegram alerts to the managers' chat (optional: TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID).
 * Late arrival, no-show for a started shift, forgotten check-out. Each alert is sent once.
 */
import { q } from "./db";
import { planWindow, addDays } from "./timesheet";
import { toLocal } from "./time";

export const NO_SHOW_GRACE_MIN = 15;
export const CHECKOUT_REMIND_AFTER_MIN = 120;

export const telegramConfigured = () => !!(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);

export async function sendTelegram(text: string): Promise<boolean> {
  if (!telegramConfigured()) return false;
  const base = process.env.TELEGRAM_API_ROOT ?? "https://api.telegram.org";
  try {
    const r = await fetch(`${base}/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) console.warn("telegram send failed", r.status, (await r.text()).slice(0, 200));
    return r.ok;
  } catch (e) { console.warn("telegram send failed", (e as Error).message); return false; }
}

type Plan = { id: number; staffId: number; date: string; startTime: string; endTime: string; noShowNotifiedAt: Date | null };
type Presence = { staffId: number; checkInAt: Date; checkOutAt: Date | null };

/** Shifts that started more than `grace` minutes ago, are still running, have no check-in and no alert yet. */
export function findNoShows(plans: Plan[], presence: Presence[], now: Date, graceMin = NO_SHOW_GRACE_MIN) {
  const out: { plan: Plan; lateMin: number }[] = [];
  for (const p of plans) {
    if (p.noShowNotifiedAt) continue;
    const w = planWindow(p.date, p.startTime, p.endTime);
    if (!w) continue;
    const late = (now.getTime() - w.start.getTime()) / 60_000;
    if (late < graceMin || now >= w.end) continue;
    const came = presence.some((a) => a.staffId === p.staffId && a.checkInAt.getTime() >= w.start.getTime() - 4 * 3600_000 && a.checkInAt <= now && (!a.checkOutAt || a.checkOutAt > w.start));
    if (!came) out.push({ plan: p, lateMin: Math.floor(late) });
  }
  return out;
}

/** Open check-ins whose shift (or, without a shift, 14 h) ended more than `afterMin` ago. */
export function findForgottenCheckouts(open: (Presence & { id: number; checkoutRemindedAt: Date | null })[], plans: Plan[], now: Date, afterMin = CHECKOUT_REMIND_AFTER_MIN) {
  return open.filter((a) => {
    if (a.checkOutAt || a.checkoutRemindedAt) return false;
    const plan = plans.map((p) => ({ p, w: planWindow(p.date, p.startTime, p.endTime) }))
      .find(({ p, w }) => p.staffId === a.staffId && w && a.checkInAt.getTime() >= w.start.getTime() - 4 * 3600_000 && a.checkInAt < w.end);
    const end = plan?.w ? plan.w.end : new Date(a.checkInAt.getTime() + 14 * 3600_000);
    return now.getTime() - end.getTime() >= afterMin * 60_000;
  });
}

export async function checkAttendance(now = new Date()) {
  const today = toLocal(now).date;
  const plans = await q<Plan>(`SELECT p.id, p.staff_id AS "staffId", p.date, p.start_time AS "startTime", p.end_time AS "endTime", p.no_show_notified_at AS "noShowNotifiedAt"
    FROM staff_schedules p JOIN staff s ON s.id = p.staff_id WHERE s.is_active AND p.date = ANY($1::date[])`, [[addDays(today, -1), today]]);
  const names = new Map((await q<{ id: number; name: string }>(`SELECT id, name FROM staff`)).map((s) => [s.id, s.name]));
  const recent = await q<Presence & { id: number; checkoutRemindedAt: Date | null }>(`SELECT id, staff_id AS "staffId", check_in_at AS "checkInAt", check_out_at AS "checkOutAt", checkout_reminded_at AS "checkoutRemindedAt"
    FROM attendance WHERE check_in_at >= $1 OR check_out_at IS NULL`, [new Date(now.getTime() - 3 * 86400_000)]);

  for (const n of findNoShows(plans, recent, now)) {
    // Mark first: a failed send must not turn into an alert every 5 minutes.
    const claimed = await q(`UPDATE staff_schedules SET no_show_notified_at = $2 WHERE id = $1 AND no_show_notified_at IS NULL RETURNING id`, [n.plan.id, now]);
    if (claimed.length) await sendTelegram(`⏰ ${names.get(n.plan.staffId)} не отметился(ась) на смену ${n.plan.startTime}–${n.plan.endTime} (прошло ${n.lateMin} мин).`);
  }
  for (const a of findForgottenCheckouts(recent.filter((r) => !r.checkOutAt), plans, now)) {
    const claimed = await q(`UPDATE attendance SET checkout_reminded_at = $2 WHERE id = $1 AND checkout_reminded_at IS NULL RETURNING id`, [a.id, now]);
    if (claimed.length) await sendTelegram(`🕘 ${names.get(a.staffId)} не отметил(а) уход (приход в ${toLocal(a.checkInAt).time}). Проверьте отметку в «Журнале».`);
  }
}

let timer: NodeJS.Timeout | null = null;
export function startAlerts() {
  if (timer) return;
  const run = () => checkAttendance().catch((e) => console.error("attendance alerts failed", e));
  timer = setInterval(run, 5 * 60_000);
  timer.unref();
  setTimeout(run, 20_000).unref();
}
