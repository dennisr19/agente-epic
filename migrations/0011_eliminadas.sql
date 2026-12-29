-- Una reserva eliminada sale de Epic y queda aquí 30 días, por si hay que recuperarla.
CREATE TABLE agente_eliminadas (
  reserva_id TEXT PRIMARY KEY NOT NULL,
  codigo TEXT NOT NULL,
  fila TEXT NOT NULL,
  pasajeros TEXT NOT NULL,
  comidas TEXT NOT NULL,
  usuario TEXT NOT NULL,
  eliminada_en INTEGER NOT NULL
);
CREATE INDEX agente_eliminadas_por_fecha ON agente_eliminadas (eliminada_en);
