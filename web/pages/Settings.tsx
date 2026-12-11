import { useState } from "react";
import { Plus, Tablet, Send, CheckCircle2, Circle } from "lucide-react";
import { api, errText } from "../lib/api";
import { ROLE_RU } from "../lib/fmt";
import { Badge, Button, Card, Field, Input, Modal, Select, Spinner, useLoad, useToast } from "../components/ui";
import type { Me } from "../App";

interface User { id: number; login: string; name: string; role: "admin" | "manager" | "kiosk"; isActive: boolean }

export default function Settings({ me }: { me: Me }) {
  const toast = useToast();
  const { data: users, reload } = useLoad(() => api<User[]>("/api/users"), []);
  const { data: status } = useLoad(() => api<{ telegram: boolean }>("/api/settings/status"), []);
  const [form, setForm] = useState<{ id?: number; name: string; login: string; password: string; role: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    if (!form) return;
    setBusy(true);
    try {
      if (form.id) await api(`/api/users/${form.id}`, { method: "PATCH", body: { name: form.name, role: form.role, ...(form.password ? { password: form.password } : {}) } });
      else await api("/api/users", { body: form });
      toast("Сохранено"); setForm(null); reload();
    } catch (e) { toast(errText(e), "error"); } finally { setBusy(false); }
  }
  async function toggle(u: User) {
    if (u.isActive && !confirm(`Отключить «${u.name}»? Вход будет закрыт на всех устройствах.`)) return;
    try { await api(`/api/users/${u.id}`, { method: "PATCH", body: { isActive: !u.isActive } }); reload(); } catch (e) { toast(errText(e), "error"); }
  }

  return (
    <div className="space-y-6">
      <div><h1 className="text-2xl font-semibold">Настройки</h1><p className="text-stone-500">Кто может входить в систему и куда приходят уведомления.</p></div>

      <Card className="p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Аккаунты</h2>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setForm({ name: "Киоск у входа", login: "kiosk", password: "", role: "kiosk" })}><Tablet className="h-4 w-4" />Планшет-киоск</Button>
            <Button onClick={() => setForm({ name: "", login: "", password: "", role: "manager" })}><Plus className="h-4 w-4" />Добавить</Button>
          </div>
        </div>
        {!users ? <Spinner /> : (
          <div className="divide-y divide-stone-100">
            {users.map((u) => (
              <div key={u.id} className={`flex flex-wrap items-center gap-3 py-2.5 ${u.isActive ? "" : "opacity-50"}`}>
                <div className="min-w-0 flex-1"><div className="font-medium">{u.name}{u.id === me.id && <span className="text-stone-400"> (вы)</span>}</div><div className="text-sm text-stone-500">{u.login}</div></div>
                <Badge tone={u.role === "admin" ? "brand" : u.role === "kiosk" ? "blue" : "gray"}>{ROLE_RU[u.role]}</Badge>
                {!u.isActive && <Badge tone="red">отключён</Badge>}
                <Button size="sm" variant="ghost" onClick={() => setForm({ id: u.id, name: u.name, login: u.login, password: "", role: u.role })}>Изменить</Button>
                {u.id !== me.id && <Button size="sm" variant={u.isActive ? "danger" : "outline"} onClick={() => toggle(u)}>{u.isActive ? "Отключить" : "Включить"}</Button>}
              </div>
            ))}
          </div>
        )}
        <div className="mt-3 rounded-xl bg-stone-50 p-3 text-sm text-stone-600">
          <b>Как поставить киоск:</b> создайте аккаунт с ролью «Киоск (планшет)», откройте этот сайт на планшете у входа и войдите под ним — планшет сразу откроет экран отметок и будет помнить вход год.
          Управляющий видит всё, кроме этих настроек; администратор — всё.
        </div>
      </Card>

      <Card className="p-4 sm:p-5">
        <h2 className="mb-2 flex items-center gap-2 font-semibold"><Send className="h-4 w-4" />Уведомления в Telegram</h2>
        {!status ? <Spinner /> : (
          <div className="space-y-2 text-sm">
            <div className="flex items-center gap-2">{status.telegram ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : <Circle className="h-4 w-4 text-stone-400" />}{status.telegram ? "Подключены: опоздания, неявки и незакрытые смены приходят в чат управляющих" : "Не подключены"}</div>
            {!status.telegram && <p className="text-stone-500">Чтобы получать сообщения об опозданиях и неявках, на сервере задаются TELEGRAM_BOT_TOKEN (бот от @BotFather) и TELEGRAM_CHAT_ID (чат управляющих). Инструкция — в README репозитория.</p>}
          </div>
        )}
      </Card>

      <Modal open={!!form} onClose={() => setForm(null)} title={form?.id ? "Изменить аккаунт" : form?.role === "kiosk" ? "Новый планшет-киоск" : "Новый аккаунт"}>
        {form && <div className="space-y-3">
          <Field label="Название / имя"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Логин"><Input value={form.login} disabled={!!form.id} onChange={(e) => setForm({ ...form, login: e.target.value })} autoCapitalize="none" /></Field>
          <Field label={form.id ? "Новый пароль (пусто — не менять)" : "Пароль"} hint="Не короче 8 символов"><Input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="new-password" /></Field>
          <Field label="Роль"><Select value={form.role} disabled={form.id === me.id} onChange={(e) => setForm({ ...form, role: e.target.value })}>{Object.entries(ROLE_RU).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          <div className="flex justify-end gap-2 pt-1"><Button variant="outline" onClick={() => setForm(null)}>Отмена</Button><Button busy={busy} onClick={save}>Сохранить</Button></div>
        </div>}
      </Modal>
    </div>
  );
}
