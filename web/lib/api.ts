export class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }

/** fetch wrapper: JSON in/out, cookie session, Russian error text from the server. */
export async function api<T = unknown>(url: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  let r: Response;
  try {
    r = await fetch(url, {
      method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
      headers: opts.body === undefined ? undefined : { "content-type": "application/json" },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      credentials: "same-origin",
    });
  } catch { throw new ApiError(0, "Нет связи с сервером"); }
  if (r.status === 204) return undefined as T;
  const data = await r.json().catch(() => null);
  if (!r.ok) {
    if (r.status === 401 && !url.startsWith("/api/auth/")) window.dispatchEvent(new Event("lg:unauthorized"));
    throw new ApiError(r.status, data?.error ?? `Ошибка ${r.status}`);
  }
  return data as T;
}
export const errText = (e: unknown) => (e instanceof Error ? e.message : "Ошибка");
