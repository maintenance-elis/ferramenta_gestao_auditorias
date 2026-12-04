import { readdir, readFile } from "node:fs/promises";
import { pool } from "./db.js";

const directory = new URL("../migrations/", import.meta.url);
const client = await pool.connect();

try {
  await client.query("SELECT pg_advisory_lock($1)", [714025901]);
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  const files = (await readdir(directory))
    .filter((name) => /^\d+_.+\.sql$/.test(name))
    .sort();

  for (const name of files) {
    const applied = await client.query(
      "SELECT 1 FROM schema_migrations WHERE version = $1",
      [name],
    );
    if (applied.rowCount) continue;

    await client.query("BEGIN");
    try {
      const sql = await readFile(new URL(name, directory), "utf8");
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (version) VALUES ($1)", [
        name,
      ]);
      await client.query("COMMIT");
      console.log(`Migration aplicada: ${name}`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
  console.log("Migrations concluídas.");
} catch (error) {
  console.error("Falha ao executar migrations:", error.message);
  process.exitCode = 1;
} finally {
  await client.query("SELECT pg_advisory_unlock($1)", [714025901]).catch(() => {});
  client.release();
  await pool.end();
}
