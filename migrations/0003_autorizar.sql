-- La operación de un día sale a los guías solo cuando el dueño la autoriza.
CREATE TABLE agente_autorizaciones (
  fecha TEXT PRIMARY KEY NOT NULL,
  usuario TEXT NOT NULL,
  autorizado_en INTEGER NOT NULL
);
-- Sin WhatsApp automático, cuándo abrió el dueño el mensaje para enviarlo él.
ALTER TABLE agente_envios ADD COLUMN abierto_en INTEGER;
