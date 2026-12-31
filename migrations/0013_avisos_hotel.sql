-- Los aparatos donde un recepcionista activó los avisos de su hotel. No tienen sesión de Epic: dependen de que el enlace siga encendido.
CREATE TABLE agente_aparatos_hotel (
  endpoint TEXT PRIMARY KEY NOT NULL,
  codigo TEXT NOT NULL,
  recepcionista TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  creado_en INTEGER NOT NULL
);
CREATE INDEX agente_aparatos_hotel_por_codigo ON agente_aparatos_hotel (codigo, creado_en);
