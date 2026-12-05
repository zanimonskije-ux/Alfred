import { boolean, integer, jsonb, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";

/** Single-row table with global Alfred settings (id is always 1). */
export const settings = pgTable("settings", {
  id: integer("id").primaryKey().default(1),
  passwordHash: text("password_hash"),
  passwordSalt: text("password_salt"),
  /** ask_all | ask_risky | auto */
  autonomy: text("autonomy").notNull().default("ask_risky"),
  /** Kill switch: when true nothing is executed. */
  paused: boolean("paused").notNull().default(false),
});

export const sessions = pgTable("sessions", {
  token: text("token").primaryKey(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  expiresAt: timestamp("expires_at").notNull(),
});

/** A laptop running the local Alfred agent. */
export const devices = pgTable("devices", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  platform: text("platform"),
  hostname: text("hostname"),
  watch: boolean("watch").notNull().default(false),
  lastSeen: timestamp("last_seen"),
  lastScreen: text("last_screen"),
  lastScreenAt: timestamp("last_screen_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const messages = pgTable("messages", {
  id: serial("id").primaryKey(),
  role: text("role").notNull(), // user | assistant
  content: text("content").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

/**
 * Every action Alfred wants to perform. Doubles as the audit log.
 * target: "device" (executed by the local agent) or "server" (connector call).
 */
export const tasks = pgTable("tasks", {
  id: serial("id").primaryKey(),
  target: text("target").notNull(),
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  deviceId: integer("device_id"),
  // pending_approval | queued | running | done | failed | rejected
  status: text("status").notNull().default("queued"),
  risky: boolean("risky").notNull().default(false),
  result: text("result"),
  image: text("image"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const connectors = pgTable("connectors", {
  provider: text("provider").primaryKey(), // telegram | vk | email | instagram
  config: jsonb("config").$type<Record<string, string>>().notNull().default({}),
  enabled: boolean("enabled").notNull().default(true),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/** Долговременная память Альфреда: факты о владельце, предпочтения, правила. */
export const memories = pgTable("memories", {
  id: serial("id").primaryKey(),
  fact: text("fact").notNull().unique(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});
