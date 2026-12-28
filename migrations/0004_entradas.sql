-- Lo que SINAC pide de cada visitante y Epic no guarda en reservation_tickets. La foto no se guarda.
CREATE TABLE agente_entradas (
  reserva_id TEXT NOT NULL,
  pasaporte TEXT NOT NULL,
  nacionalidad TEXT,
  nacimiento TEXT,
  PRIMARY KEY (reserva_id, pasaporte)
);
-- Las entradas que ya se compraron en SINAC. `cantidad` descubre los pasajeros que se agregaron después.
CREATE TABLE agente_compras (
  reserva_id TEXT PRIMARY KEY NOT NULL,
  cantidad INTEGER NOT NULL,
  usuario TEXT NOT NULL,
  comprada_en INTEGER NOT NULL
);
