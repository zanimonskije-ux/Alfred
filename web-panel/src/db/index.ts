import fs from "fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { drizzle as drizzlePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

/**
 * Два режима:
 *  - по умолчанию (у вас на ноутбуке): встроенная PGlite в папке ./local-db, ничего ставить не нужно;
 *  - DB_DRIVER=pg: обычный PostgreSQL по DATABASE_URL (так работает облачное превью).
 */
const g = globalThis as unknown as { __alfredDb?: NodePgDatabase<typeof schema> };

function createDb(): NodePgDatabase<typeof schema> {
  if (process.env.DB_DRIVER === "pg") {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is required when DB_DRIVER=pg");
    return drizzlePg(new Pool({ connectionString: url }), { schema });
  }

  let client: PGlite;
  try {
    client = new PGlite("./local-db");
  } catch {
    // повреждённая папка БД — пересоздаём
    fs.rmSync("./local-db", { recursive: true, force: true });
    client = new PGlite("./local-db");
  }

  // Применяем SQL-миграции из ./drizzle. PGlite выполняет запросы строго по очереди,
  // поэтому миграции (запущенные первыми) завершаются до любых запросов приложения.
  if (fs.existsSync("drizzle")) {
    for (const f of fs.readdirSync("drizzle").filter((x) => x.endsWith(".sql")).sort()) {
      const sqlText = fs.readFileSync("drizzle/" + f, "utf8").replace(/--> statement-breakpoint/g, "");
      client.exec(sqlText).catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e);
        // «already exists» при повторном запуске — это нормально; раньше глушились вообще все ошибки
        if (!/already exists/i.test(msg)) console.error(`[db] миграция ${f}:`, msg);
      });
    }
  }

  return drizzlePglite(client, { schema }) as unknown as NodePgDatabase<typeof schema>;
}

export const db = g.__alfredDb ?? (g.__alfredDb = createDb());
