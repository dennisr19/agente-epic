-- Cuándo se le avisó a Epic por última vez de cada cosa que envía un hotel, y cuántas veces.
ALTER TABLE agente_pedidos ADD COLUMN sono_en INTEGER;
ALTER TABLE agente_pedidos ADD COLUMN avisos INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agente_solicitudes ADD COLUMN sono_en INTEGER;
ALTER TABLE agente_solicitudes ADD COLUMN avisos INTEGER NOT NULL DEFAULT 0;
