-- La app del teléfono manda la ubicación sola: aquí queda cuándo dio señal, nunca dónde.
ALTER TABLE agente_equipo ADD COLUMN auto_en INTEGER;
ALTER TABLE agente_posiciones ADD COLUMN auto INTEGER NOT NULL DEFAULT 0;
