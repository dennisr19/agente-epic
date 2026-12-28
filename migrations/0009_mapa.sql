-- El enlace personal de cada guía y chofer: ve sus tours de hoy, marca quién subió y comparte su ubicación.
CREATE TABLE agente_equipo (
  codigo TEXT PRIMARY KEY NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('guia', 'chofer')),
  persona_id TEXT NOT NULL,
  creado_en INTEGER NOT NULL,
  -- La última vez que lo usó para compartir o marcar. Abrirlo no cuenta.
  usado_en INTEGER,
  UNIQUE (tipo, persona_id)
);
-- Solo la última posición de quien está compartiendo. Se borra al dejar de compartir y al terminar el día.
CREATE TABLE agente_posiciones (
  codigo TEXT PRIMARY KEY NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  precision_m INTEGER,
  en INTEGER NOT NULL
);
CREATE TABLE agente_recogidas (
  reserva_id TEXT PRIMARY KEY NOT NULL,
  estado TEXT NOT NULL CHECK (estado IN ('subio', 'no_llego')),
  codigo TEXT NOT NULL,
  en INTEGER NOT NULL
);
-- El enlace para seguir a un grupo. Va unido a una reserva, así sirve aunque cambien de guía o de hora.
CREATE TABLE agente_viajes (
  codigo TEXT PRIMARY KEY NOT NULL,
  reserva_id TEXT NOT NULL UNIQUE,
  creado_en INTEGER NOT NULL
);
