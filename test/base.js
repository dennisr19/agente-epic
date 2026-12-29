import { readdirSync, readFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { d1 } from "./d1.js"

const CATALOGO = "id TEXT PRIMARY KEY, organization_id TEXT, name TEXT, active INTEGER DEFAULT 1, updated_at INTEGER"
const ESQUEMA = `
CREATE TABLE tours (${CATALOGO}, description TEXT, price_cents INTEGER DEFAULT 0, kind TEXT, includes_meals INTEGER DEFAULT 0);
CREATE TABLE guides (${CATALOGO}, phone TEXT, email TEXT);
CREATE TABLE drivers (${CATALOGO}, phone TEXT, license TEXT);
CREATE TABLE hotels (${CATALOGO}, phone TEXT, address TEXT, email TEXT);
CREATE TABLE agents (${CATALOGO}, phone TEXT, company TEXT, email TEXT);
CREATE TABLE reservation_tickets (id TEXT PRIMARY KEY, reservation_id TEXT, passport TEXT, name TEXT, kind TEXT);
CREATE TABLE reservation_meals (id TEXT PRIMARY KEY, reservation_id TEXT, meal_option_id TEXT, quantity INTEGER);
CREATE TABLE meal_options (${CATALOGO});
CREATE TABLE "user" (id TEXT PRIMARY KEY, name TEXT, email TEXT, organization_id TEXT);
CREATE TABLE reservations (id TEXT PRIMARY KEY, organization_id TEXT, code TEXT, date TEXT, time TEXT,
  customer_name TEXT, people INTEGER, tour_id TEXT, hotel_id TEXT, pickup_point TEXT, driver_id TEXT, guide_id TEXT,
  agent_id TEXT, net_rate_cents INTEGER DEFAULT 0, deposit_cents INTEGER DEFAULT 0, note TEXT, payment_pending INTEGER DEFAULT 0,
  ticket_count INTEGER DEFAULT 0, status TEXT DEFAULT 'confirmed', guide_paid_at INTEGER, agent_commission_paid_at INTEGER, updated_at INTEGER,
  created_at INTEGER DEFAULT (unixepoch() * 1000), UNIQUE (organization_id, code));
INSERT INTO tours (id, organization_id, name) VALUES ('t1','o','Manuel Antonio'), ('t2','o','Kayak al Manglar'), ('t3','o','Manuel Antonio Privado');
INSERT INTO guides (id, organization_id, name, phone) VALUES
  ('g1','o','César Solano','88887777'), ('g2','o','Jorge Vega',NULL), ('g3','o','Cesar & Vega',NULL), ('g4','o','Pendiente',NULL);
INSERT INTO drivers (id, organization_id, name) VALUES ('d1','o','Ana Mora');
INSERT INTO hotels (id, organization_id, name) VALUES ('h1','o','The Falls');
INSERT INTO agents (id, organization_id, name) VALUES ('a1','o','César Prado'), ('a2','o','Los Altos');`

/** Una base en memoria con las tablas de Epic que usa el panel y las del agente. */
export function preparar() {
  const base = new DatabaseSync(":memory:")
  base.exec(ESQUEMA)
  const migraciones = new URL("../migrations/", import.meta.url)
  for (const archivo of readdirSync(migraciones).sort()) base.exec(readFileSync(new URL(archivo, migraciones), "utf8"))
  return { base, env: { DB: d1(base), ORGANIZACION_ID: "o", PANEL: "https://epic.test/asistente" } }
}
