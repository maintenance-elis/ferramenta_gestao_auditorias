import pg from "pg";

const { Pool } = pg;

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL não foi definida. Configure o arquivo .env.");
}

const poolMax = Number(process.env.DATABASE_POOL_MAX || "10");
if (!Number.isInteger(poolMax) || poolMax < 1 || poolMax > 100) {
  throw new Error("DATABASE_POOL_MAX deve ser um inteiro entre 1 e 100.");
}

export const pool = new Pool({
  connectionString,
  max: poolMax,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  ssl:
    process.env.DATABASE_SSL === "true"
      ? { rejectUnauthorized: true }
      : false,
});

pool.on("error", (error) => {
  console.error("Erro inesperado em uma conexão ociosa do PostgreSQL:", error);
});
