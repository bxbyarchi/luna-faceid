import { useState } from "react";
import { api, errText } from "../lib/api";
import { Button, Field, Input } from "../components/ui";

/** Sign in, or on the very first run create the owner account. */
export default function Login({ setup, onDone }: { setup: boolean; onDone: () => void }) {
  const [f, setF] = useState({ name: "", login: "", password: "", password2: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((x) => ({ ...x, [k]: e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (setup && f.password !== f.password2) { setError("Пароли не совпадают"); return; }
    setBusy(true); setError(null);
    try {
      await api(setup ? "/api/auth/setup" : "/api/auth/login", { body: setup ? { name: f.name, login: f.login, password: f.password } : { login: f.login, password: f.password } });
      onDone();
    } catch (err) { setError(errText(err)); } finally { setBusy(false); }
  }

  return (
    <div className="flex min-h-dvh items-center justify-center bg-[radial-gradient(120%_90%_at_50%_35%,#9a2a2c_0%,#831F21_45%,#4e1012_100%)] px-4 py-10">
      <form onSubmit={submit} className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-2xl sm:p-8">
        <img src="/logo-horizontal.svg" alt="Luna Garden" className="mx-auto mb-2 h-11" />
        <p className="mb-6 text-center text-xs font-semibold uppercase tracking-[0.2em] text-brand/80">Учёт смен · Face ID</p>
        {setup && <p className="mb-4 rounded-xl bg-brand-light p-3 text-sm text-brand">Первый запуск. Создайте главного администратора — он сможет добавлять управляющих и планшеты-киоски.</p>}
        <div className="space-y-3">
          {setup && <Field label="Ваше имя"><Input value={f.name} onChange={set("name")} autoComplete="name" required /></Field>}
          <Field label="Логин"><Input value={f.login} onChange={set("login")} autoComplete="username" autoCapitalize="none" required /></Field>
          <Field label="Пароль" hint={setup ? "Не короче 8 символов" : undefined}><Input type="password" value={f.password} onChange={set("password")} autoComplete={setup ? "new-password" : "current-password"} required /></Field>
          {setup && <Field label="Пароль ещё раз"><Input type="password" value={f.password2} onChange={set("password2")} autoComplete="new-password" required /></Field>}
        </div>
        {error && <div role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}
        <Button type="submit" busy={busy} className="mt-5 w-full">{setup ? "Создать и войти" : "Войти"}</Button>
      </form>
    </div>
  );
}
