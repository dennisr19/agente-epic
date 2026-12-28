CREATE TABLE agente_correos (
  id TEXT PRIMARY KEY NOT NULL,
  remitente TEXT NOT NULL,
  asunto TEXT NOT NULL,
  cuerpo TEXT NOT NULL,
  recibido_en INTEGER NOT NULL,
  estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'reservado', 'revisar', 'descartado')),
  motivo TEXT,
  datos TEXT,
  reserva_id TEXT,
  procesado_en INTEGER,
  avisado_en INTEGER
);
CREATE INDEX agente_correos_por_estado ON agente_correos (estado, avisado_en);

CREATE TABLE agente_envios (
  id TEXT PRIMARY KEY NOT NULL,
  fecha TEXT NOT NULL,
  guia_id TEXT NOT NULL,
  telefono TEXT NOT NULL,
  texto TEXT NOT NULL,
  valores TEXT NOT NULL,
  estado TEXT NOT NULL CHECK (estado IN ('pendiente', 'enviando', 'enviado', 'manual')),
  creado_en INTEGER NOT NULL
);
CREATE INDEX agente_envios_por_fecha ON agente_envios (fecha, estado);

-- Una fila por noche preparada, para no enviar dos veces la misma operación.
CREATE TABLE agente_noches (
  fecha TEXT PRIMARY KEY NOT NULL,
  creado_en INTEGER NOT NULL,
  avisado_en INTEGER
);

CREATE TABLE agente_bloqueo (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  vence_en INTEGER NOT NULL
);
