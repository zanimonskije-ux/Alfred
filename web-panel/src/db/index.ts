import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "./schema";
import fs from "fs";
const g = globalThis as unknown as { client?: PGlite };
let client = g.client;
if (!client) { try { client = new PGlite("./local-db"); } catch { fs.rmSync("./local-db", { recursive: true, force: true }); client = new PGlite("./local-db"); } }
if (process.env.NODE_ENV !== "production") g.client = client;
export const db = drizzle(client, { schema });
if (fs.existsSync("drizzle")) { for (const f of fs.readdirSync("drizzle").filter(x => x.endsWith(".sql")).sort()) { client.exec(fs.readFileSync("drizzle/" + f, "utf8")).catch(() => {}); } }
