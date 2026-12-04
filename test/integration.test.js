import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { pool } from "../scripts/db.js";
import { createApp } from "../server.js";

const suffix = randomUUID();
const auditId = `audit-${suffix}`;
const photoId = `photo-${suffix}`;
const plantId = `plant-${suffix}`;
const legacyOwnerId = randomUUID();
const legacyAuditId = `legacy-audit-${suffix}`;
const legacyPlantId = `legacy-plant-${suffix}`;
let server;
let baseUrl;

const audit = {
  id: auditId,
  plant: `Planta ${suffix}`,
  auditor: "Teste automatizado",
  date: "2026-01-15",
  status: "andamento",
  created: Date.now(),
  updated: Date.now(),
  items: {
    tom: {
      note: "",
      r: [
        {
          id: `question-${suffix}`,
          q: "Verificação",
          res: "C",
          obs: "",
          ph: [photoId],
        },
      ],
    },
  },
};

async function request(path, { method = "GET", body } = {}) {
  const headers = { origin: baseUrl };
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {
    response,
    body: response.status === 204 ? null : await response.json(),
  };
}

before(async () => {
  const legacyAudit = {
    id: legacyAuditId,
    plant: `Planta legada ${suffix}`,
    auditor: "Teste automatizado",
    date: "2025-01-15",
    status: "concluida",
    items: {},
  };
  await pool.query(
    "INSERT INTO app_users (id, email, password_hash) VALUES ($1, $2, $3)",
    [legacyOwnerId, `legacy-${suffix}@example.test`, "!disabled!"],
  );
  await pool.query(
    `INSERT INTO plants (id, owner_id, name, name_key)
     VALUES ($1, $2, $3, $4)`,
    [legacyPlantId, legacyOwnerId, legacyAudit.plant, legacyAudit.plant.toLowerCase()],
  );
  await pool.query(
    `INSERT INTO audits
       (id, owner_id, plant_id, plant_name, auditor, audit_date, status, audit_data, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, now(), now())`,
    [
      legacyAuditId,
      legacyOwnerId,
      legacyPlantId,
      legacyAudit.plant,
      legacyAudit.auditor,
      legacyAudit.date,
      legacyAudit.status,
      JSON.stringify(legacyAudit),
    ],
  );
  const app = createApp();
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await pool.query("DELETE FROM audits WHERE id = $1 OR id LIKE $2", [
    auditId,
    `concurrent-${suffix}-%`,
  ]);
  await pool.query(
    "DELETE FROM plants WHERE id = $1 OR name_key = $2 OR name_key = $3",
    [plantId, `planta ${suffix}`, `planta concorrente ${suffix}`],
  );
  await pool.query("DELETE FROM app_users WHERE id = $1", [legacyOwnerId]);
  await pool.end();
});

test("allows anonymous access and persists shared audit data", async () => {
  const anonymous = await request("/api/audits");
  assert.equal(anonymous.response.status, 200);
  const health = await request("/api/health");
  assert.deepEqual(health.body, { status: "ok", database: "connected" });

  const invalid = await request(`/api/audits/${auditId}`, {
    method: "PUT",
    body: { ...audit, date: "2026-02-31" },
  });
  assert.equal(invalid.response.status, 400);

  const saved = await request(`/api/audits/${auditId}`, {
    method: "PUT",
    body: audit,
  });
  assert.equal(saved.response.status, 204);

  const savedPhoto = await request(`/api/audits/${auditId}/photos/${photoId}`, {
    method: "PUT",
    body: {
      id: photoId,
      auditId,
      data: `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0x00]).toString("base64")}`,
      w: 1,
      h: 1,
    },
  });
  assert.equal(savedPhoto.response.status, 204);

  const plants = await request("/api/plants");
  assert.ok(plants.body.some((plant) => plant.name === audit.plant));

  const page = await request("/api/audits?limit=1&offset=0");
  assert.ok(page.body.total >= 1);
  const findAudit = async (id) => {
    let offset = 0;
    while (true) {
      const { body } = await request(`/api/audits?limit=250&offset=${offset}`);
      const found = body.items.find((item) => item.id === id);
      if (found) return found;
      if (body.items.length < 250) return undefined;
      offset += body.items.length;
    }
  };
  assert.ok(await findAudit(auditId));
  assert.ok(await findAudit(legacyAuditId));

  const update = await request(`/api/audits/${auditId}`, {
    method: "PUT",
    body: { ...audit, status: "concluida", updated: Date.now() + 1 },
  });
  assert.equal(update.response.status, 204);
  assert.equal((await findAudit(auditId)).status, "concluida");

  const photos = await request("/api/photos");
  assert.ok(photos.body.some((photo) => photo.id === photoId));

  const deletion = await request(`/api/audits/${auditId}`, { method: "DELETE" });
  assert.equal(deletion.response.status, 204);
  const remainingPhotos = await request("/api/photos");
  assert.equal(remainingPhotos.body.some((photo) => photo.id === photoId), false);

  const rollback = await request("/api/import", {
    method: "POST",
    body: {
      audits: [{ ...audit, id: "broken-import", status: "invalid" }],
      photos: [],
      plants: [{ id: plantId, name: "Rollback test", ref: null }],
    },
  });
  assert.equal(rollback.response.status, 400);
  const afterRollback = await request("/api/plants");
  assert.equal(afterRollback.body.some((plant) => plant.name === "Rollback test"), false);

  const concurrentAudits = Array.from({ length: 8 }, (_, index) => ({
    ...audit,
    id: `concurrent-${suffix}-${index}`,
    plant: `Planta concorrente ${suffix}`,
    items: {},
  }));
  const concurrentWrites = await Promise.all(
    concurrentAudits.map((record) =>
      request(`/api/audits/${record.id}`, { method: "PUT", body: record }),
    ),
  );
  assert.ok(concurrentWrites.every(({ response }) => response.status === 204));
  for (const record of concurrentAudits) {
    assert.ok(await findAudit(record.id));
  }
});
