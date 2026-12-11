import { useMemo, useState } from "react";
import { Download } from "lucide-react";
import { api } from "../lib/api";
import { DEPARTMENTS, addDays, fmtMin, fmtMoney, todayLocal } from "../lib/fmt";
import { Badge, Card, Empty, Field, Input, Spinner, useLoad } from "../components/ui";

interface Row {
  staffId: number; name: string; position: string | null; department: string | null; hourlyRate: number | null; shiftRate: number | null;
  plannedShifts: number; plannedMin: number; workedDays: number; workedMin: number; lateCount: number; lateMin: number; earlyLeaveMin: number;
  overtimeMin: number; absences: number; unplannedShifts: number; forgottenCheckouts: number; pay: number;
}
const monthStart = (d: string) => `${d.slice(0, 8)}01`;
function monthEnd(d: string) { const x = new Date(`${d.slice(0, 8)}01T00:00:00Z`); x.setUTCMonth(x.getUTCMonth() + 1); x.setUTCDate(0); return x.toISOString().slice(0, 10); }

export default function Timesheet() {
  const [from, setFrom] = useState(() => monthStart(todayLocal()));
  const [to, setTo] = useState(() => todayLocal());
  const ok = !!from && !!to && from <= to;
  const { data: rows, error } = useLoad(() => (ok ? api<Row[]>(`/api/timesheet?from=${from}&to=${to}`) : Promise.resolve([])), [from, to]);
  const total = useMemo(() => (rows ?? []).reduce((a, r) => ({ worked: a.worked + r.workedMin, pay: a.pay + r.pay, late: a.late + r.lateCount, abs: a.abs + r.absences, ot: a.ot + r.overtimeMin }), { worked: 0, pay: 0, late: 0, abs: 0, ot: 0 }), [rows]);
  const btn = "h-10 rounded-lg px-3 text-sm font-medium hover:bg-stone-100";

  return (
    <div className="space-y-5">
      <div><h1 className="text-2xl font-semibold">Табель</h1><p className="text-stone-500">Часы, опоздания, переработки и прогулы — по графику и отметкам в киоске.</p></div>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="С"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-40" /></Field>
        <Field label="По"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-40" /></Field>
        <button type="button" className={btn} onClick={() => { const t = todayLocal(); setFrom(monthStart(t)); setTo(t); }}>Этот месяц</button>
        <button type="button" className={btn} onClick={() => { const p = addDays(monthStart(todayLocal()), -1); setFrom(monthStart(p)); setTo(monthEnd(p)); }}>Прошлый месяц</button>
        <a href={ok ? `/api/timesheet.csv?from=${from}&to=${to}` : undefined} className="ml-auto inline-flex h-10 items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-4 font-medium hover:bg-stone-50"><Download className="h-4 w-4" />Скачать для Excel</a>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {[["Отработано", `${Math.round(total.worked / 60)} ч`, ""], ["Начислено по ставкам", fmtMoney(total.pay), ""], ["Переработки", `${Math.round(total.ot / 60)} ч`, ""],
          ["Опозданий", String(total.late), total.late ? "border-amber-300 bg-amber-50" : ""], ["Прогулов", String(total.abs), total.abs ? "border-red-200 bg-red-50" : ""]].map(([l, v, c]) => (
          <div key={l} className={`rounded-xl border border-stone-200 bg-white p-3 ${c}`}><div className="text-xs text-stone-500">{l}</div><div className="mt-0.5 whitespace-nowrap text-lg font-semibold">{v}</div></div>
        ))}
      </div>
      {error ? <Empty>{error}</Empty> : !rows ? <Spinner /> : rows.length === 0 ? <Empty>Нет данных за период</Empty> : (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-sm">
            <thead><tr className="border-b border-stone-200 bg-stone-50 text-left text-stone-600">
              {["Сотрудник", "По графику", "Отработано", "Опоздания", "Ранний уход", "Переработка", "Прогулы", "Начислено"].map((h, i) => <th key={h} className={`px-3 py-2 font-medium ${i ? "text-right" : ""}`}>{h}</th>)}
            </tr></thead>
            <tbody className="divide-y divide-stone-100">
              {rows.map((r) => (
                <tr key={r.staffId}>
                  <td className="px-3 py-2"><div className="font-medium">{r.name}</div><div className="text-xs text-stone-500">{[r.position, r.department && DEPARTMENTS[r.department]].filter(Boolean).join(" · ")}</div>
                    {r.forgottenCheckouts > 0 && <div className="mt-1"><Badge tone="amber">не отметил уход: {r.forgottenCheckouts}</Badge></div>}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{r.plannedShifts} см.<div className="text-xs text-stone-500">{fmtMin(r.plannedMin)}</div></td>
                  <td className="px-3 py-2 text-right tabular-nums">{r.workedDays} дн.<div className="text-xs text-stone-500">{fmtMin(r.workedMin)}</div>{r.unplannedShifts > 0 && <div className="text-xs text-sky-700">вне графика: {r.unplannedShifts}</div>}</td>
                  <td className={`px-3 py-2 text-right tabular-nums ${r.lateCount ? "text-amber-700" : "text-stone-400"}`}>{r.lateCount ? <>{r.lateCount} раз<div className="text-xs">{fmtMin(r.lateMin)}</div></> : "—"}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-stone-500">{fmtMin(r.earlyLeaveMin)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{fmtMin(r.overtimeMin)}</td>
                  <td className={`px-3 py-2 text-right tabular-nums ${r.absences ? "font-semibold text-red-700" : "text-stone-400"}`}>{r.absences || "—"}</td>
                  <td className="px-3 py-2 text-right font-medium tabular-nums">{r.hourlyRate == null && r.shiftRate == null ? <span className="text-xs font-normal text-stone-400">ставка не задана</span> : fmtMoney(r.pay)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
