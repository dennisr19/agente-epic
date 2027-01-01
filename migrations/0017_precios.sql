-- Cada cambio de precio de la lista: qué decía antes, para poder volver.
CREATE TABLE IF NOT EXISTS agente_precios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tour_id TEXT NOT NULL,
  antes_cents INTEGER NOT NULL,
  despues_cents INTEGER NOT NULL,
  usuario TEXT NOT NULL,
  cambiado_en INTEGER NOT NULL
);
