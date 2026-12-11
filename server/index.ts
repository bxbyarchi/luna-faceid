import { createApp } from "./app";
import { migrate, q } from "./db";
import { startAlerts } from "./notify";

if (!process.env.DATABASE_URL) { console.error("DATABASE_URL is not set"); process.exit(1); }

await migrate();
const port = Number(process.env.PORT ?? 3000);
createApp().listen(port, () => console.log(`luna-faceid listening on :${port}`));
startAlerts();

// Kiosk photos are kept for PHOTO_KEEP_DAYS (default 90); expired sessions are removed too.
const keep = Number(process.env.PHOTO_KEEP_DAYS ?? 90);
const cleanup = () => Promise.all([
  q(`DELETE FROM photos WHERE created_at < now() - make_interval(days => $1)`, [keep]),
  q(`DELETE FROM sessions WHERE expires_at < now()`),
]).catch((e) => console.error("cleanup failed", e));
setInterval(cleanup, 6 * 3600_000).unref();
setTimeout(cleanup, 60_000).unref();
