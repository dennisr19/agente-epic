-- El enlace de cada hotel. Quien lo tiene puede enviar reservas de ese hotel y ver las que envió.
CREATE TABLE agente_enlaces (
  codigo TEXT PRIMARY KEY NOT NULL,
  hotel_id TEXT NOT NULL,
  agente_id TEXT,
  activo INTEGER NOT NULL DEFAULT 1,
  usuario TEXT NOT NULL,
  creado_en INTEGER NOT NULL
);
-- Lo que se envió desde un enlace, y si alguien de Epic ya lo recibió.
CREATE TABLE agente_pedidos (
  reserva_id TEXT PRIMARY KEY NOT NULL,
  codigo TEXT NOT NULL,
  recepcionista TEXT NOT NULL,
  habitacion TEXT,
  -- Lo que el dueño debe mirar con cuidado, como un precio distinto al habitual.
  aviso TEXT,
  enviado_en INTEGER NOT NULL,
  avisado_en INTEGER,
  recibido_en INTEGER,
  recibido_por TEXT,
  respuesta TEXT
);
CREATE INDEX agente_pedidos_por_enlace ON agente_pedidos (codigo, enviado_en);
