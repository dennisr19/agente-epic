-- Cada cliente que escribe suena en el teléfono hasta que alguien de Epic le responde.
ALTER TABLE agente_correos ADD COLUMN sono_en INTEGER;
ALTER TABLE agente_correos ADD COLUMN avisos INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agente_correos ADD COLUMN atendido_en INTEGER;
ALTER TABLE agente_correos ADD COLUMN atendido_por TEXT;
