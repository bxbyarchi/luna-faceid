import { useState } from "react";
import { Plus, Pencil, Trash2, Camera, ScanFace, KeyRound, Hand } from "lucide-react";
import { api, errText } from "../lib/api";
import { addDays, fmtDayTime, fmtMin, fmtTime, fromInput, toInput, todayLocal } from "../lib/fmt";
import { Badge, Button, Card, Empty, Field, Input, Modal, Select, Spinner, useLoad, useToast } from "../components/ui";
import type { StaffRow } from "./Staff";

interface Att { id: number; staffId: number; staffName: string; checkInAt: string; checkOutAt: string | null; method: string; note: string | null; checkInPhoto: string | null; checkOutPhoto: string | null; editedBy: string | null; minutes: number | null }

function Photo({ src, label }: { src: string | null; label: string }) {
  const [open, setOpen] = useState(false);
  if (!src) return <span className="inline-flex h-12 w-12 items-center justify-center rounded-lg bg-stone-100 text-stone-400" title="Без фото"><Camera className="h-4 w-4" /></span>;
  return <>
    <button type="button" onClick={() => setOpen(true)} title={label}><img src={src} alt={label} className="h-12 w-12 rounded-lg object-cover" loading="lazy" /></button>
    <Modal open={open} onClose={() => setOpen(false)} title={label}><img src={src} alt={label} className="w-full rounded-xl" /></Modal>
  </>;
}

const METHOD = { face: { icon: ScanFace, text: "Face ID", tone: "brand" as const }, kiosk: { icon: KeyRound, text: "PIN", tone: "gray" as const }, manual: { icon: Hand, text: "вручную", tone: "amber" as const } };

/** Every check-in / check-out with its photo; managers can add or correct entries (with a reason). */
export default function Journal() {
  const toast = useToast();
  const [from, setFrom] = useState(() => addDays(todayLocal(), -6));
  const [to, setTo] = useState(() => todayLocal());
  const [staffId, setStaffId] = useState("");
  const ok = !!from && !!to && from <= to;
  const { data: log, error, reload } = useLoad(() => (ok ? api<Att[]>(`/api/attendance?from=${from}&to=${to}${staffId ? `&staffId=${staffId}` : ""}`) : Promise.resolve([])), [from, to, staffId]);
  const { data: staff } = useLoad(() => api<StaffRow[]>("/api/staff"), []);
  const [edit, setEdit] = useState<{ id?: number; staffId: string; inAt: string; outAt: string; note: string } | null>(null);
  const [saving, setSaving] = useState(false);

  async function save() {
    if (!edit) return;
    setSaving(true);
    const body = { staffId: Number(edit.staffId), checkInAt: fromInput(edit.inAt), checkOutAt: fromInput(edit.outAt), note: edit.note };
    try {
      if (edit.id) await api(`/api/attendance/${edit.id}`, { method: "PATCH", body });
      else await api("/api/attendance", { body });
      reload(); setEdit(null); toast("Отметка сохранена");
    } catch (e) { toast(errText(e), "error"); } finally { setSaving(false); }
  }
  async function remove(a: Att) {
    if (!confirm(`Удалить отметку ${a.staffName} от ${fmtDayTime(a.checkInAt)}?`)) return;
    try { await api(`/api/attendance/${a.id}`, { method: "DELETE" }); reload(); } catch (e) { toast(errText(e), "error"); }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="text-2xl font-semibold">Журнал отметок</h1><p className="text-stone-500">Приход и уход с фото из киоска. Исправления сохраняются с причиной и автором.</p></div>
        <Button onClick={() => setEdit({ staffId, inAt: "", outAt: "", note: "" })}><Plus className="h-4 w-4" />Отметка вручную</Button>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="С"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-40" /></Field>
        <Field label="По"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-40" /></Field>
        <Field label="Сотрудник"><Select value={staffId} onChange={(e) => setStaffId(e.target.value)} className="w-56"><option value="">Все</option>{(staff ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
      </div>
      {error ? <Empty>{error}</Empty> : !log ? <Spinner /> : log.length === 0 ? <Empty>За этот период отметок нет</Empty> : (
        <Card className="divide-y divide-stone-100">
          {log.map((a) => {
            const m = METHOD[a.method as keyof typeof METHOD] ?? METHOD.kiosk;
            return (
              <div key={a.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="flex gap-1.5"><Photo src={a.checkInPhoto} label={`${a.staffName} — приход ${fmtDayTime(a.checkInAt)}`} /><Photo src={a.checkOutPhoto} label={`${a.staffName} — уход${a.checkOutAt ? ` ${fmtDayTime(a.checkOutAt)}` : ""}`} /></div>
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{a.staffName}</div>
                  <div className="text-sm tabular-nums">{fmtDayTime(a.checkInAt)} → {a.checkOutAt ? fmtTime(a.checkOutAt) : <span className="text-emerald-700">на смене</span>}{a.minutes != null && <span className="text-stone-500"> · {fmtMin(a.minutes)}</span>}</div>
                  {a.note && <div className="text-xs text-stone-500">{a.note}{a.editedBy ? ` — ${a.editedBy}` : ""}</div>}
                </div>
                <Badge tone={m.tone}><m.icon className="h-3 w-3" />{m.text}</Badge>
                <div className="flex gap-1">
                  <Button size="sm" variant="ghost" aria-label="Исправить" onClick={() => setEdit({ id: a.id, staffId: String(a.staffId), inAt: toInput(a.checkInAt), outAt: toInput(a.checkOutAt), note: "" })}><Pencil className="h-4 w-4" /></Button>
                  <Button size="sm" variant="ghost" aria-label="Удалить" onClick={() => remove(a)}><Trash2 className="h-4 w-4 text-red-600" /></Button>
                </div>
              </div>
            );
          })}
        </Card>
      )}

      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? "Исправить отметку" : "Отметка вручную"}>
        {edit && <div className="space-y-3">
          <Field label="Сотрудник"><Select value={edit.staffId} disabled={!!edit.id} onChange={(e) => setEdit({ ...edit, staffId: e.target.value })}><option value="">Выберите</option>{(staff ?? []).filter((s) => s.isActive || String(s.id) === edit.staffId).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Приход"><Input type="datetime-local" value={edit.inAt} onChange={(e) => setEdit({ ...edit, inAt: e.target.value })} /></Field>
            <Field label="Уход" hint="Пусто — ещё на смене"><Input type="datetime-local" value={edit.outAt} onChange={(e) => setEdit({ ...edit, outAt: e.target.value })} /></Field>
          </div>
          <Field label="Причина"><Input value={edit.note} onChange={(e) => setEdit({ ...edit, note: e.target.value })} placeholder="Например: забыл отметить уход, подтвердил управляющий" /></Field>
          <div className="flex justify-end gap-2 pt-1"><Button variant="outline" onClick={() => setEdit(null)}>Отмена</Button><Button busy={saving} disabled={!edit.staffId || !edit.inAt || !edit.note.trim()} onClick={save}>Сохранить</Button></div>
        </div>}
      </Modal>
    </div>
  );
}
