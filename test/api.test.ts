/**
 * End-to-end API checks against a real PostgreSQL. Runs only with TEST_DATABASE_URL set
 * (an empty database you do not mind wiping), e.g.:
 *   TEST_DATABASE_URL=postgresql://postgres:pg@127.0.0.1:5432/faceid_test npm test
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import type { Express } from "express";

const url = process.env.TEST_DATABASE_URL;
const d = url ? describe : describe.skip;

d("API", () => {
  let app: Express;
  let admin: ReturnType<typeof request.agent>, kiosk: ReturnType<typeof request.agent>;
  const face = Array.from({ length: 128 }, (_, i) => Math.sin(i) / 10);
  const near = face.map((x) => x + 0.004);
  const other = Array.from({ length: 128 }, (_, i) => Math.cos(i * 3) / 10);

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const db = await import("../server/db");
    await db.pool.query(`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`);
    await db.migrate();
    await db.migrate(); // idempotent
    app = (await import("../server/app")).createApp();
    admin = request.agent(app); kiosk = request.agent(app);
  });
  afterAll(async () => { (await import("../server/db")).pool.end(); });

  it("first run creates the owner once; everything else needs a login", async () => {
    expect((await request(app).get("/api/staff")).status).toBe(401);
    expect((await admin.post("/api/auth/setup").send({ login: "owner", password: "Long-pass-1", name: "Владелец" })).status).toBe(201);
    expect((await request(app).post("/api/auth/setup").send({ login: "evil", password: "Long-pass-1" })).status).toBe(409);
    expect((await admin.get("/api/auth/status")).body.user.role).toBe("admin");
  });

  it("wrong passwords are throttled", async () => {
    const a = request.agent(app);
    for (let i = 0; i < 5; i++) expect((await a.post("/api/auth/login").send({ login: "owner", password: "nope" })).status).toBe(401);
    expect((await a.post("/api/auth/login").send({ login: "owner", password: "Long-pass-1" })).status).toBe(429);
  });

  it("kiosk account can only use the kiosk", async () => {
    expect((await admin.post("/api/users").send({ login: "kiosk", password: "Kiosk-pass-1", name: "Киоск", role: "kiosk" })).status).toBe(201);
    expect((await kiosk.post("/api/auth/login").send({ login: "kiosk", password: "Kiosk-pass-1" })).status).toBe(200);
    expect((await kiosk.get("/api/staff")).status).toBe(403);
    expect((await kiosk.get("/api/users")).status).toBe(403);
    expect((await kiosk.get("/api/kiosk/faces-enabled")).body).toEqual({ staff: 0 });
  });

  it("staff, unique PINs, face only with consent, no face shared between people", async () => {
    expect((await admin.post("/api/staff").send({ name: "Айгуль", pin: "1234", photoConsent: true, hourlyRate: 150 })).status).toBe(201);
    expect((await admin.post("/api/staff").send({ name: "Бакыт", pin: "1234" })).status).toBe(409);
    expect((await admin.post("/api/staff").send({ name: "Бакыт", pin: "5678" })).status).toBe(201);
    const five = (b: number[]) => Array.from({ length: 5 }, (_, i) => b.map((x) => x + i * 0.001));
    expect((await admin.put("/api/staff/2/faces").send({ descriptors: five(other) })).status).toBe(400); // no consent
    expect((await admin.put("/api/staff/1/faces").send({ descriptors: five(face) })).status).toBe(200);
    await admin.patch("/api/staff/2").send({ photoConsent: true });
    expect((await admin.put("/api/staff/2/faces").send({ descriptors: five(face) })).status).toBe(409); // Айгуль's face
  });

  it("face check-in: identify, then the server matches again; strangers are refused", async () => {
    const id = await kiosk.post("/api/kiosk/identify").send({ descriptor: near });
    expect(id.body).toMatchObject({ found: true, staffName: "Айгуль", action: "in" });
    expect((await kiosk.post("/api/kiosk/identify").send({ descriptor: other })).body.found).toBe(false);
    expect((await kiosk.post("/api/kiosk").send({ descriptor: other })).status).toBe(404);
    const photo = "data:image/jpeg;base64," + Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");
    const r = await kiosk.post("/api/kiosk").send({ descriptor: near, photo });
    expect(r.body).toMatchObject({ action: "in", staffName: "Айгуль" });
    // Second tap right away asks before closing the shift.
    expect((await kiosk.post("/api/kiosk").send({ descriptor: near })).body.action).toBe("confirm");
    expect((await kiosk.post("/api/kiosk").send({ descriptor: near, confirm: true })).body.action).toBe("out");
    const today = new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 10);
    const log = (await admin.get(`/api/attendance?from=${today}&to=${today}`)).body;
    expect(log[0]).toMatchObject({ method: "face", staffName: "Айгуль" });
    expect((await admin.get(log[0].checkInPhoto)).headers["content-type"]).toBe("image/jpeg");
    expect((await kiosk.get(log[0].checkInPhoto)).status).toBe(403);
  });

  it("PIN check-in, wrong PINs locked after 5 tries", async () => {
    expect((await kiosk.post("/api/kiosk").send({ pin: "5678" })).body.action).toBe("in");
    for (let i = 0; i < 5; i++) expect((await kiosk.post("/api/kiosk").send({ pin: "0000" })).status).toBe(404);
    expect((await kiosk.post("/api/kiosk").send({ pin: "5678" })).status).toBe(429);
  });

  it("revoking consent or dismissal deletes the face", async () => {
    await admin.patch("/api/staff/1").send({ photoConsent: false });
    expect((await kiosk.post("/api/kiosk/identify").send({ descriptor: near })).body.found).toBe(false);
    const rows = (await admin.get("/api/staff")).body;
    expect(rows.find((s: { id: number }) => s.id === 1).faceSamples).toBe(0);
  });

  it("schedule, manual corrections need a reason, timesheet and CSV", async () => {
    expect((await admin.put("/api/schedule").send({ staffId: 1, date: "2026-01-05", startTime: "10:00", endTime: "22:00" })).status).toBe(200);
    expect((await admin.post("/api/attendance").send({ staffId: 1, checkInAt: "2026-01-05T10:20:00+06:00", checkOutAt: "2026-01-05T22:00:00+06:00" })).status).toBe(400);
    expect((await admin.post("/api/attendance").send({ staffId: 1, checkInAt: "2026-01-05T10:20:00+06:00", checkOutAt: "2026-01-05T22:00:00+06:00", note: "забыл телефон" })).status).toBe(201);
    expect((await admin.post("/api/attendance").send({ staffId: 1, checkInAt: "2026-01-05T12:00:00+06:00", checkOutAt: "2026-01-05T13:00:00+06:00", note: "дубль" })).status).toBe(409);
    const t = (await admin.get("/api/timesheet?from=2026-01-05&to=2026-01-05")).body.find((r: { staffId: number }) => r.staffId === 1);
    expect(t).toMatchObject({ plannedShifts: 1, workedMin: 700, lateCount: 1, lateMin: 20, pay: 1750 });
    const csv = await admin.get("/api/timesheet.csv?from=2026-01-05&to=2026-01-05");
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.text).toContain("Айгуль;");
    expect((await admin.post("/api/schedule/copy-week").send({ fromMonday: "2026-01-05", toMonday: "2026-01-12" })).body).toEqual({ copied: 1, skipped: 0 });
  });

  it("an admin cannot lock themselves out; disabling a user ends their sessions", async () => {
    expect((await admin.patch("/api/users/1").send({ isActive: false })).status).toBe(400);
    expect((await admin.patch("/api/users/2").send({ isActive: false })).status).toBe(200);
    expect((await kiosk.get("/api/kiosk/faces-enabled")).status).toBe(401);
  });
});
