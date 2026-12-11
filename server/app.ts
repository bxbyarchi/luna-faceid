import express from "express";
import path from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { authRouter, loadUser } from "./auth";
import { router } from "./routes";
import { telegramConfigured } from "./notify";
import { need, h } from "./auth";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  // Behind Render's / Caddy's HTTPS proxy: trust one hop so req.secure and req.ip are right.
  app.set("trust proxy", Number(process.env.TRUST_PROXY ?? 1));
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("X-Frame-Options", "DENY");
    // Camera only for this site (the kiosk and face enrolment).
    res.setHeader("Permissions-Policy", "camera=(self), microphone=()");
    next();
  });
  app.get("/api/healthz", (_req, res) => { res.json({ status: "ok" }); });
  app.use("/api", express.json({ limit: "2mb" }), loadUser, authRouter, router);
  app.get("/api/settings/status", need("admin"), h(async (_req, res) => { res.json({ telegram: telegramConfigured() }); }));
  app.use("/api", (_req, res) => { res.status(404).json({ error: "Не найдено" }); });

  const here = path.dirname(fileURLToPath(import.meta.url));
  const web = [path.join(here, "public"), path.join(here, "../dist/public")].find((p) => existsSync(path.join(p, "index.html")));
  if (web) {
    app.use(express.static(web, { index: false, maxAge: "1h", setHeaders: (res, p) => { if (p.includes(`${path.sep}assets${path.sep}`)) res.setHeader("Cache-Control", "public, max-age=31536000, immutable"); } }));
    app.get("/{*path}", (_req, res) => { res.setHeader("Cache-Control", "no-cache"); res.sendFile(path.join(web, "index.html")); });
  }
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = (err as { status?: number })?.status;
    if (status && status < 500) { res.status(status).json({ error: status === 413 ? "Слишком большой запрос" : "Неверный запрос" }); return; }
    console.error(err);
    res.status(500).json({ error: "Ошибка сервера" });
  });
  return app;
}
