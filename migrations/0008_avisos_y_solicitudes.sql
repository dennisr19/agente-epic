-- Los aparatos donde cada persona de Epic activó los avisos.
CREATE TABLE agente_aparatos (
  endpoint TEXT PRIMARY KEY NOT NULL,
  usuario TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  creado_en INTEGER NOT NULL
);
-- Los cambios y cancelaciones que pide un hotel. Nada cambia en la reserva hasta que Epic acepta.
CREATE TABLE agente_solicitudes (
  id TEXT PRIMARY KEY NOT NULL,
  reserva_id TEXT NOT NULL,
  codigo TEXT NOT NULL,
  recepcionista TEXT NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('cambiar', 'cancelar')),
  datos TEXT NOT NULL,
  nota TEXT,
  estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'aceptada', 'rechazada', 'retirada')),
  enviada_en INTEGER NOT NULL,
  avisada_en INTEGER,
  respondida_en INTEGER,
  por TEXT,
  respuesta TEXT
);
CREATE INDEX agente_solicitudes_por_reserva ON agente_solicitudes (reserva_id, enviada_en);
