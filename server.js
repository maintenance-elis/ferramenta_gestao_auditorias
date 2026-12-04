import { randomUUID } from "node:crypto";
import express from "express";
import helmet from "helmet";
import { fileURLToPath } from "node:url";
import { pool } from "./scripts/db.js";

const root = fileURLToPath(new URL(".", import.meta.url));
const workspaceOwnerId = "00000000-0000-0000-0000-000000000001";
const allowedResponses = new Set(["", "C", "P", "N", "NA"]);
const idPattern = /^[\p{L}\p{N}_.:-]{1,160}$/u;
const isText = (value, max = 160) =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max;

function apiError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

async function rollback(client) {
  try {
    await client.query("ROLLBACK");
  } catch (error) {
    console.error("Falha ao reverter transação PostgreSQL:", error);
  }
}

function validId(value) {
  return typeof value === "string" && idPattern.test(value);
}

function validatePlant(plant) {
  if (
    !plant ||
    !isText(plant.id, 160) ||
    !isText(plant.name, 160) ||
    (plant.ref != null &&
      (typeof plant.ref !== "number" ||
        !Number.isFinite(plant.ref) ||
        plant.ref < 0 ||
        plant.ref > 1))
  ) {
    throw apiError(400, "Dados da planta inválidos.");
  }
  return {
    id: plant.id,
    name: plant.name.trim(),
    nameKey: plant.name.trim().toLocaleLowerCase("pt-BR"),
    referenceScore: plant.ref ?? null,
  };
}

function validateAudit(audit) {
  if (
    !audit ||
    !validId(audit.id) ||
    !isText(audit.plant, 160) ||
    !isText(audit.auditor, 160) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(audit.date || "") ||
    Number.isNaN(Date.parse(`${audit.date}T00:00:00Z`)) ||
    new Date(`${audit.date}T00:00:00Z`).toISOString().slice(0, 10) !== audit.date ||
    !["andamento", "concluida"].includes(audit.status) ||
    !audit.items ||
    typeof audit.items !== "object" ||
    Array.isArray(audit.items) ||
    Object.keys(audit.items).length > 20
  ) {
    throw apiError(400, "Dados da auditoria inválidos.");
  }

  const items = {};
  for (const [areaId, area] of Object.entries(audit.items)) {
    if (
      !validId(areaId) ||
      !area ||
      typeof area !== "object" ||
      !Array.isArray(area.r) ||
      area.r.length > 500 ||
      (area.note != null && typeof area.note !== "string")
    ) {
      throw apiError(400, "Itens da auditoria inválidos.");
    }

    items[areaId] = {
      note: (area.note || "").slice(0, 10_000),
      r: area.r.map((question) => {
        if (
          !question ||
          !validId(question.id) ||
          !isText(question.q, 1000) ||
          !allowedResponses.has(question.res ?? "") ||
          (question.obs != null && typeof question.obs !== "string") ||
          !Array.isArray(question.ph) ||
          question.ph.length > 100 ||
          question.ph.some((photoId) => !validId(photoId)) ||
          (question.links != null && !Array.isArray(question.links)) ||
          (question.links || []).length > 50
        ) {
          throw apiError(400, "Resposta de auditoria inválida.");
        }
        const links = (question.links || []).map((link) => {
          let url;
          try {
            url = new URL(link.url);
          } catch {
            throw apiError(400, "Link da auditoria inválido.");
          }
          if (url.protocol !== "https:" || !validId(link.id)) {
            throw apiError(400, "Link da auditoria inválido.");
          }
          return {
            id: link.id,
            url: url.toString(),
            label: typeof link.label === "string" ? link.label.slice(0, 200) : "",
          };
        });
        return {
          id: question.id,
          q: question.q,
          res: question.res || "",
          obs: (question.obs || "").slice(0, 10_000),
          ph: question.ph,
          ...(question.custom ? { custom: 1 } : {}),
          ...(links.length ? { links } : {}),
        };
      }),
    };
  }

  const created = Number(audit.created);
  const updated = Number(audit.updated);
  return {
    id: audit.id,
    plant: audit.plant.trim(),
    auditor: audit.auditor.trim(),
    date: audit.date,
    status: audit.status,
    items,
    created: Number.isFinite(created) ? created : Date.now(),
    updated: Number.isFinite(updated) ? updated : Date.now(),
  };
}

function validatePhoto(photo) {
  if (
    !photo ||
    !validId(photo.id) ||
    !validId(photo.auditId) ||
    typeof photo.data !== "string" ||
    !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(photo.data) ||
    photo.data.length > 5_600_000 ||
    !Number.isInteger(photo.w) ||
    !Number.isInteger(photo.h) ||
    photo.w < 1 ||
    photo.w > 1280 ||
    photo.h < 1 ||
    photo.h > 1280
  ) {
    throw apiError(400, "Dados da imagem inválidos.");
  }
  const bytes = Buffer.from(photo.data.slice(photo.data.indexOf(",") + 1), "base64");
  if (
    bytes.length < 3 ||
    bytes.length > 4_000_000 ||
    bytes[0] !== 0xff ||
    bytes[1] !== 0xd8 ||
    bytes[2] !== 0xff
  ) {
    throw apiError(400, "A imagem JPEG é inválida ou excede o limite de 4 MB.");
  }
  return { id: photo.id, auditId: photo.auditId, bytes, width: photo.w, height: photo.h };
}

async function savePlant(client, plant) {
  const record = validatePlant(plant);
  const existingPlant = await client.query(
    `SELECT owner_id FROM plants
     WHERE id = $1 OR name_key = $2
     ORDER BY (id = $1) DESC
     LIMIT 1`,
    [record.id, record.nameKey],
  );
  const ownerId = existingPlant.rows[0]?.owner_id || workspaceOwnerId;
  const result = await client.query(
    `INSERT INTO plants (id, owner_id, name, name_key, reference_score)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (owner_id, name_key)
     DO UPDATE SET name = EXCLUDED.name,
                   reference_score = COALESCE(EXCLUDED.reference_score, plants.reference_score)
     RETURNING id, name, reference_score`,
    [record.id, ownerId, record.name, record.nameKey, record.referenceScore],
  );
  return result.rows[0];
}

async function saveAudit(client, input) {
  const audit = validateAudit(input);
  const nameKey = audit.plant.toLocaleLowerCase("pt-BR");
  const existingAudit = await client.query(
    "SELECT owner_id FROM audits WHERE id = $1 LIMIT 1",
    [audit.id],
  );
  let ownerId = existingAudit.rows[0]?.owner_id || workspaceOwnerId;
  if (!existingAudit.rowCount) {
    const existingPlant = await client.query(
      "SELECT owner_id FROM plants WHERE name_key = $1 LIMIT 1",
      [nameKey],
    );
    if (existingPlant.rowCount) ownerId = existingPlant.rows[0].owner_id;
  }
  const plantResult = await client.query(
    `INSERT INTO plants (id, owner_id, name, name_key)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (owner_id, name_key) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [randomUUID(), ownerId, audit.plant, nameKey],
  );
  const result = await client.query(
    `INSERT INTO audits
       (id, owner_id, plant_id, plant_name, auditor, audit_date, status, audit_data, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb,
             to_timestamp($9 / 1000.0), to_timestamp($10 / 1000.0))
     ON CONFLICT (owner_id, id)
     DO UPDATE SET plant_id = EXCLUDED.plant_id,
                   plant_name = EXCLUDED.plant_name,
                   auditor = EXCLUDED.auditor,
                   audit_date = EXCLUDED.audit_date,
                   status = EXCLUDED.status,
                   audit_data = EXCLUDED.audit_data,
                   updated_at = EXCLUDED.updated_at`,
    [
      audit.id,
      ownerId,
      plantResult.rows[0].id,
      audit.plant,
      audit.auditor,
      audit.date,
      audit.status,
      JSON.stringify(audit),
      audit.created,
      audit.updated,
    ],
  );
  const photoIds = Object.values(audit.items).flatMap((area) =>
    area.r.flatMap((question) => question.ph),
  );
  await client.query(
    `DELETE FROM photos
     WHERE owner_id = $1 AND audit_id = $2
       AND NOT (id = ANY($3::text[]))`,
    [ownerId, audit.id, photoIds],
  );
  return result;
}

async function savePhoto(client, input) {
  const photo = validatePhoto(input);
  const auditOwner = await client.query(
    "SELECT owner_id FROM audits WHERE id = $1 LIMIT 1",
    [photo.auditId],
  );
  const ownerId = auditOwner.rows[0]?.owner_id;
  if (!ownerId) throw apiError(404, "Auditoria da imagem não encontrada.");
  const result = await client.query(
    `INSERT INTO photos (id, owner_id, audit_id, image_data, width, height)
     SELECT $1, $2, a.id, $4, $5, $6
     FROM audits a
     WHERE a.owner_id = $2 AND a.id = $3
     ON CONFLICT (owner_id, id)
     DO UPDATE SET image_data = EXCLUDED.image_data,
                   width = EXCLUDED.width,
                   height = EXCLUDED.height
     WHERE photos.audit_id = EXCLUDED.audit_id`,
    [photo.id, ownerId, photo.auditId, photo.bytes, photo.width, photo.height],
  );
  if (!result.rowCount) throw apiError(404, "Auditoria da imagem não encontrada.");
}

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  if (process.env.NODE_ENV === "production") app.set("trust proxy", 1);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          baseUri: ["'self'"],
          connectSrc: ["'self'"],
          fontSrc: ["'self'", "data:"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
          imgSrc: ["'self'", "data:", "blob:"],
          objectSrc: ["'none'"],
          scriptSrc: ["'self'", "'unsafe-inline'", "https://cdnjs.cloudflare.com"],
          styleSrc: ["'self'", "'unsafe-inline'"],
        },
      },
    }),
  );
  app.use((req, res, next) => {
    const limit =
      req.path === "/api/import"
        ? "64mb"
        : req.path.includes("/photos/")
          ? "6mb"
          : "1mb";
    express.json({ limit, strict: true })(req, res, next);
  });
  app.use("/api", (req, res, next) => {
    if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
      const origin = req.get("origin");
      const expected = `${req.protocol}://${req.get("host")}`;
      if (!origin || origin !== expected) {
        return res.status(403).json({ error: "Origem da requisição não permitida." });
      }
    }
    next();
  });

  app.get("/api/health", async (_req, res, next) => {
    try {
      await pool.query("SELECT 1");
      res.json({ status: "ok", database: "connected" });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/audits", async (req, res, next) => {
    try {
      const limit = Number.parseInt(req.query.limit || "200", 10);
      const offset = Number.parseInt(req.query.offset || "0", 10);
      if (
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 250 ||
        !Number.isInteger(offset) ||
        offset < 0 ||
        offset > 10_000_000
      ) {
        throw apiError(400, "Parâmetros de paginação inválidos.");
      }
      const [count, page] = await Promise.all([
        offset === 0
          ? pool.query("SELECT count(*)::integer AS total FROM audits")
          : Promise.resolve(null),
        pool.query(
          `SELECT audit_data
           FROM audits
           ORDER BY audit_date DESC, updated_at DESC, id
           LIMIT $1 OFFSET $2`,
          [limit, offset],
        ),
      ]);
      res.json({
        items: page.rows.map((row) => row.audit_data),
        ...(count ? { total: count.rows[0].total } : {}),
      });
    } catch (error) {
      next(error);
    }
  });

  app.put("/api/audits/:id", async (req, res, next) => {
    const client = await pool.connect();
    try {
      if (req.params.id !== req.body?.id) throw apiError(400, "Identificador da auditoria inválido.");
      await client.query("BEGIN");
      await saveAudit(client, req.body);
      await client.query("COMMIT");
      res.status(204).end();
    } catch (error) {
      await rollback(client);
      next(error);
    } finally {
      client.release();
    }
  });

  app.delete("/api/audits/:id", async (req, res, next) => {
    try {
      await pool.query("DELETE FROM audits WHERE id = $1", [req.params.id]);
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/plants", async (req, res, next) => {
    try {
      const result = await pool.query(
        `SELECT DISTINCT ON (name_key) id, name, reference_score AS ref
         FROM plants
         ORDER BY name_key, (owner_id = $1) DESC, name`,
        [workspaceOwnerId],
      );
      res.json(result.rows);
    } catch (error) {
      next(error);
    }
  });

  app.put("/api/plants/:id", async (req, res, next) => {
    try {
      if (req.params.id !== req.body?.id) throw apiError(400, "Identificador da planta inválido.");
      const result = await savePlant(pool, req.body);
      res.json({ id: result.id, name: result.name, ref: result.reference_score });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/photos", async (req, res, next) => {
    try {
      const result = await pool.query(
        `SELECT id, audit_id, image_data, width, height
         FROM photos`,
      );
      res.json(
        result.rows.map((photo) => ({
          id: photo.id,
          auditId: photo.audit_id,
          data: `data:image/jpeg;base64,${photo.image_data.toString("base64")}`,
          w: photo.width,
          h: photo.height,
        })),
      );
    } catch (error) {
      next(error);
    }
  });

  app.put("/api/audits/:auditId/photos/:id", async (req, res, next) => {
    try {
      if (
        req.params.id !== req.body?.id ||
        req.params.auditId !== req.body?.auditId
      ) {
        throw apiError(400, "Identificador da imagem inválido.");
      }
      await savePhoto(pool, req.body);
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  app.delete("/api/photos/:id", async (req, res, next) => {
    try {
      await pool.query("DELETE FROM photos WHERE id = $1", [req.params.id]);
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/import", async (req, res, next) => {
    const { audits, photos, plants } = req.body || {};
    if (
      !Array.isArray(audits) ||
      audits.length > 1000 ||
      !Array.isArray(photos || []) ||
      (photos || []).length > 5000 ||
      !Array.isArray(plants || []) ||
      (plants || []).length > 5000
    ) {
      return res.status(400).json({ error: "Arquivo de importação inválido ou muito grande." });
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (const plant of plants || []) await savePlant(client, plant);
      for (const audit of audits) await saveAudit(client, audit);
      for (const photo of photos || []) await savePhoto(client, photo);
      await client.query("COMMIT");
      res.json({ imported: audits.length });
    } catch (error) {
      await rollback(client);
      next(error);
    } finally {
      client.release();
    }
  });

  app.use(express.static(root, { index: false, maxAge: "1h" }));
  app.get("/", (_req, res) => res.sendFile(new URL("index.html", import.meta.url).pathname));
  app.use("/api", (_req, res) => res.status(404).json({ error: "Endpoint não encontrado." }));
  app.use((error, _req, res, _next) => {
    const status = Number.isInteger(error.status) ? error.status : 500;
    if (status >= 500) console.error("Erro de requisição:", error);
    res.status(status).json({
      error: status === 500 ? "Erro interno do servidor." : error.message,
    });
  });
  return app;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const app = createApp();
  const port = Number.parseInt(process.env.PORT || "3000", 10);
  const host =
    process.env.HOST || (process.env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1");
  const server = app.listen(port, host, () => {
    console.log(`Aplicação disponível na porta ${port}.`);
  });
  const shutdown = () => {
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
