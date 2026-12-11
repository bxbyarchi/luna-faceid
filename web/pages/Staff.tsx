import { useMemo, useState } from "react";
import { Plus, Pencil, KeyRound, Search, CircleDot, ScanFace, ShieldCheck } from "lucide-react";
import { api, errText } from "../lib/api";
import { DEPARTMENTS, fmtMoney, fmtTime } from "../lib/fmt";
import { Badge, Button, Card, Empty, Field, Input, Modal, Select, Spinner, Textarea, useLoad, useToast } from "../components/ui";
import FaceEnroll from "../components/FaceEnroll";

export interface StaffRow {
  id: number; name: string; position: string | null; phone: string | null; department: string | null; isActive: boolean;
  hourlyRate: number | null; shiftRate: number | null; hasPin: boolean; faceSamples: number; hireDate: string | null; notes: string | null;
  photoConsentAt: string | null; openSince: string | null;
}
type Form = { name: string; position: string; department: string; phone: string; hourlyRate: string; shiftRate: string; pin: string; hireDate: string; notes: string; isActive: boolean; photoConsent: boolean };
const empty: Form = { name: "", position: "", department: "", phone: "", hourlyRate: "", shiftRate: "", pin: "", hireDate: "", notes: "", isActive: true, photoConsent: false };

export default function Staff() {
  const toast = useToast();
  const { data: staff, error, reload } = useLoad(() => api<StaffRow[]>("/api/staff"), []);
  const [q, setQ] = useState("");
  const [dept, setDept] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<StaffRow | "new" | null>(null);
  const [f, setF] = useState<Form>(empty);
  const [saving, setSaving] = useState(false);
  const [faceFor, setFaceFor] = useState<StaffRow | null>(null);

  const rows = useMemo(() => (staff ?? []).filter((s) => (showInactive || s.isActive) && (!dept || s.department === dept)
    && (!q || `${s.name} ${s.position ?? ""} ${s.phone ?? ""}`.toLowerCase().includes(q.toLowerCase()))), [staff, q, dept, showInactive]);

  function open(s: StaffRow | "new") {
    setEditing(s);
    setF(s === "new" ? empty : { name: s.name, position: s.position ?? "", department: s.department ?? "", phone: s.phone ?? "", hourlyRate: s.hourlyRate == null ? "" : String(s.hourlyRate),
      shiftRate: s.shiftRate == null ? "" : String(s.shiftRate), pin: "", hireDate: s.hireDate ?? "", notes: s.notes ?? "", isActive: s.isActive, photoConsent: !!s.photoConsentAt });
  }
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));

  async function save() {
    setSaving(true);
    const body: Record<string, unknown> = { ...f, department: f.department || null, hireDate: f.hireDate || null };
    if (!f.pin) delete body.pin;
    try {
      if (editing === "new") await api("/api/staff", { body });
      else if (editing) await api(`/api/staff/${editing.id}`, { method: "PATCH", body });
      toast(editing === "new" ? "Сотрудник добавлен" : "Сохранено"); setEditing(null); reload();
    } catch (e) { toast(errText(e), "error"); } finally { setSaving(false); }
  }
  async function removePin() {
    if (!editing || editing === "new" || !confirm("Удалить PIN? Сотрудник не сможет отмечаться по PIN.")) return;
    try { await api(`/api/staff/${editing.id}`, { method: "PATCH", body: { pin: null } }); setEditing({ ...editing, hasPin: false }); reload(); } catch (e) { toast(errText(e), "error"); }
  }
  async function removeFace() {
    if (!editing || editing === "new" || !confirm("Удалить данные лица? Киоск перестанет узнавать сотрудника.")) return;
    try { await api(`/api/staff/${editing.id}/faces`, { method: "DELETE" }); setEditing({ ...editing, faceSamples: 0 }); reload(); toast("Данные лица удалены"); } catch (e) { toast(errText(e), "error"); }
  }

  if (error) return <Empty>{error}</Empty>;
  if (!staff) return <Spinner />;
  const onShift = staff.filter((s) => s.openSince).length;
  const withFace = staff.filter((s) => s.isActive && s.faceSamples > 0).length;
  const active = staff.filter((s) => s.isActive).length;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="text-2xl font-semibold">Сотрудники</h1><p className="text-stone-500">{active} работают · {onShift} на смене · Face ID у {withFace} из {active}</p></div>
        <Button onClick={() => open("new")}><Plus className="h-4 w-4" />Добавить</Button>
      </div>
      <div className="flex flex-wrap gap-2">
        <div className="relative min-w-52 flex-1"><Search className="absolute left-3 top-3 h-4 w-4 text-stone-400" /><Input placeholder="Поиск по имени, должности, телефону" value={q} onChange={(e) => setQ(e.target.value)} className="pl-9" /></div>
        <Select value={dept} onChange={(e) => setDept(e.target.value)} className="w-44"><option value="">Все отделы</option>{Object.entries(DEPARTMENTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>
        <label className="flex items-center gap-2 px-1 text-sm"><input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} className="h-4 w-4 accent-brand" />Уволенные</label>
      </div>
      {rows.length === 0 ? <Empty>{staff.length ? "Никого не нашли" : "Добавьте первого сотрудника: имя, PIN для киоска и согласие на Face ID."}</Empty> : (
        <Card className="divide-y divide-stone-100">
          {rows.map((s) => (
            <div key={s.id} className={`flex flex-wrap items-center gap-3 px-4 py-3 ${s.isActive ? "" : "opacity-60"}`}>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 font-medium">{s.name}{s.openSince && <span title={`На смене с ${fmtTime(s.openSince)}`}><CircleDot className="h-4 w-4 text-emerald-600" /></span>}</div>
                <div className="text-sm text-stone-500">{[s.position, s.department ? DEPARTMENTS[s.department] : null, s.phone].filter(Boolean).join(" · ") || "—"}</div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {!s.isActive && <Badge tone="gray">уволен</Badge>}
                {s.hasPin ? <Badge tone="green"><KeyRound className="h-3 w-3" />PIN</Badge> : <Badge tone="amber">нет PIN</Badge>}
                {s.faceSamples > 0 ? <Badge tone="brand"><ScanFace className="h-3 w-3" />Face ID</Badge> : s.photoConsentAt ? <Badge tone="gray">лицо не записано</Badge> : <Badge tone="gray">нет согласия</Badge>}
                {(s.hourlyRate || s.shiftRate) ? <span className="text-xs text-stone-500">{[s.hourlyRate ? `${fmtMoney(s.hourlyRate)}/ч` : null, s.shiftRate ? `${fmtMoney(s.shiftRate)}/смена` : null].filter(Boolean).join(" + ")}</span> : null}
              </div>
              <div className="flex gap-1.5">
                {s.isActive && s.photoConsentAt && <Button size="sm" variant="outline" onClick={() => setFaceFor(s)}><ScanFace className="h-4 w-4" />{s.faceSamples ? "Перезаписать лицо" : "Записать лицо"}</Button>}
                <Button size="sm" variant="ghost" onClick={() => open(s)} aria-label="Изменить"><Pencil className="h-4 w-4" /></Button>
              </div>
            </div>
          ))}
        </Card>
      )}

      <Modal open={!!editing} onClose={() => setEditing(null)} title={editing === "new" ? "Новый сотрудник" : "Карточка сотрудника"} wide>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Имя и фамилия" className="sm:col-span-2"><Input value={f.name} onChange={(e) => set("name", e.target.value)} autoFocus /></Field>
          <Field label="Должность"><Input value={f.position} onChange={(e) => set("position", e.target.value)} placeholder="Официант, повар…" /></Field>
          <Field label="Отдел"><Select value={f.department} onChange={(e) => set("department", e.target.value)}><option value="">—</option>{Object.entries(DEPARTMENTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          <Field label="Телефон"><Input value={f.phone} onChange={(e) => set("phone", e.target.value)} inputMode="tel" /></Field>
          <Field label="Дата приёма"><Input type="date" value={f.hireDate} onChange={(e) => set("hireDate", e.target.value)} /></Field>
          <Field label="Ставка в час, сом"><Input value={f.hourlyRate} onChange={(e) => set("hourlyRate", e.target.value)} inputMode="decimal" /></Field>
          <Field label="Ставка за смену, сом"><Input value={f.shiftRate} onChange={(e) => set("shiftRate", e.target.value)} inputMode="decimal" /></Field>
          <Field label={editing !== "new" && editing?.hasPin ? "Новый PIN (оставьте пустым — не менять)" : "PIN для киоска"} hint="4–6 цифр, у каждого свой. Запасной вход, если лицо не узнано." className="sm:col-span-2">
            <div className="flex gap-2"><Input value={f.pin} onChange={(e) => set("pin", e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" autoComplete="off" />
              {editing !== "new" && editing?.hasPin && <Button variant="danger" onClick={removePin}>Удалить PIN</Button>}</div>
          </Field>
          <div className="space-y-2 rounded-xl bg-stone-50 p-3 sm:col-span-2">
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={f.photoConsent} onChange={(e) => set("photoConsent", e.target.checked)} className="mt-0.5 h-4 w-4 accent-brand" />
              <span><b>Есть письменное согласие</b> сотрудника на фото при отметке и распознавание лица. Без согласия работает только PIN; снятие галочки удаляет данные лица.</span></label>
            {editing !== "new" && editing && editing.faceSamples > 0 && <div className="flex items-center justify-between gap-2 text-sm"><span className="flex items-center gap-1.5 text-brand"><ShieldCheck className="h-4 w-4" />Лицо записано ({editing.faceSamples} снимков)</span><Button size="sm" variant="danger" onClick={removeFace}>Удалить лицо</Button></div>}
          </div>
          <Field label="Заметки" className="sm:col-span-2"><Textarea rows={2} value={f.notes} onChange={(e) => set("notes", e.target.value)} /></Field>
          {editing !== "new" && <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={!f.isActive} onChange={(e) => set("isActive", !e.target.checked)} className="h-4 w-4 accent-brand" />Уволен (данные лица будут удалены)</label>}
        </div>
        <div className="mt-5 flex justify-end gap-2"><Button variant="outline" onClick={() => setEditing(null)}>Отмена</Button><Button busy={saving} onClick={save}>Сохранить</Button></div>
      </Modal>

      <Modal open={!!faceFor} onClose={() => setFaceFor(null)} title="Запись лица для Face ID">
        {faceFor && <FaceEnroll staffId={faceFor.id} name={faceFor.name} onDone={(ok) => { setFaceFor(null); if (ok) { toast("Лицо записано"); reload(); } }} />}
      </Modal>
    </div>
  );
}
