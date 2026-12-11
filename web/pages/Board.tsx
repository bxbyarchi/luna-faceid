import { useEffect } from "react";
import { Link } from "wouter";
import { Clock, ScanFace, UserCheck, AlertTriangle } from "lucide-react";
import { api } from "../lib/api";
import { fmtMin, fmtTime } from "../lib/fmt";
import { Badge, Card, Empty, Spinner, useLoad } from "../components/ui";

interface BoardData {
  today: string; activeStaff: number;
  onShift: { staffId: number; name: string; position: string | null; since: string; method: string; photo: string | null }[];
  shifts: { staffId: number; name: string; position: string | null; startTime: string; endTime: string; status: string; lateMin: number; checkInAt: string | null }[];
}

const STATUS: Record<string, { text: string; tone: "gray" | "green" | "amber" | "red" | "blue" }> = {
  upcoming: { text: "Ещё не началась", tone: "gray" }, missing: { text: "Не пришёл", tone: "red" }, in_progress: { text: "На смене", tone: "green" },
  done: { text: "Отработал", tone: "blue" }, absent: { text: "Прогул", tone: "red" },
};

export default function Board() {
  const { data, error, reload } = useLoad(() => api<BoardData>("/api/board"), []);
  useEffect(() => { const t = setInterval(reload, 60_000); return () => clearInterval(t); }, [reload]);
  if (error) return <Empty>{error}</Empty>;
  if (!data) return <Spinner />;
  const late = data.shifts.filter((s) => s.lateMin > 0).length;
  const missing = data.shifts.filter((s) => s.status === "missing").length;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="text-2xl font-semibold">Сейчас</h1><p className="text-stone-500">{new Date().toLocaleDateString("ru-RU", { timeZone: "Asia/Bishkek", weekday: "long", day: "numeric", month: "long" })}</p></div>
        <Link href="/kiosk" className="inline-flex h-10 items-center gap-2 rounded-lg bg-brand px-4 font-medium text-white hover:bg-brand-dark"><ScanFace className="h-4.5 w-4.5" />Открыть киоск</Link>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          { label: "На смене", value: data.onShift.length, icon: UserCheck, tone: "text-emerald-700" },
          { label: "Смен сегодня", value: data.shifts.length, icon: Clock, tone: "text-stone-800" },
          { label: "Опоздали", value: late, icon: AlertTriangle, tone: late ? "text-amber-700" : "text-stone-800" },
          { label: "Не пришли", value: missing, icon: AlertTriangle, tone: missing ? "text-red-700" : "text-stone-800" },
        ].map(({ label, value, icon: Icon, tone }) => (
          <Card key={label} className="p-4"><div className="flex items-center gap-2 text-sm text-stone-500"><Icon className="h-4 w-4" />{label}</div><div className={`mt-1 text-3xl font-semibold ${tone}`}>{value}</div></Card>
        ))}
      </div>

      <section>
        <h2 className="mb-2 font-semibold">На смене сейчас</h2>
        {data.onShift.length === 0 ? <Empty>Пока никто не отметился. Сотрудники отмечаются в киоске у входа — лицом или PIN.</Empty> : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {data.onShift.map((s) => (
              <Card key={s.staffId} className="flex items-center gap-3 p-3">
                {s.photo ? <img src={s.photo} alt="" className="h-14 w-14 rounded-xl object-cover" /> : <div className="flex h-14 w-14 items-center justify-center rounded-xl bg-brand-light text-xl font-semibold text-brand">{s.name[0]}</div>}
                <div className="min-w-0"><div className="truncate font-medium">{s.name}</div><div className="truncate text-sm text-stone-500">{s.position ?? "—"}</div>
                  <div className="text-sm">с {fmtTime(s.since)} {s.method === "face" && <Badge tone="brand"><ScanFace className="h-3 w-3" />Face ID</Badge>}</div></div>
              </Card>
            ))}
          </div>
        )}
      </section>

      <section>
        <h2 className="mb-2 font-semibold">График на сегодня</h2>
        {data.shifts.length === 0 ? <Empty>На сегодня смен нет. Заполните <Link href="/schedule" className="text-brand underline">график</Link>, чтобы видеть опоздания и прогулы.</Empty> : (
          <Card className="divide-y divide-stone-100">
            {data.shifts.map((s) => (
              <div key={`${s.staffId}-${s.startTime}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
                <div className="w-24 font-medium tabular-nums">{s.startTime}–{s.endTime}</div>
                <div className="min-w-0 flex-1"><div className="truncate">{s.name}</div><div className="truncate text-xs text-stone-500">{s.position}</div></div>
                <div className="flex items-center gap-2 text-sm">{s.checkInAt && <span className="text-stone-500">пришёл {fmtTime(s.checkInAt)}</span>}
                  {s.lateMin > 0 && <Badge tone="amber">опоздание {fmtMin(s.lateMin)}</Badge>}<Badge tone={STATUS[s.status]?.tone ?? "gray"}>{STATUS[s.status]?.text ?? s.status}</Badge></div>
              </div>
            ))}
          </Card>
        )}
      </section>
    </div>
  );
}
