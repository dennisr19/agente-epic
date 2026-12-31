-- Lo que se le escribió al cliente, y lo mismo en español: con eso se entiende un "sí" que llega después.
ALTER TABLE agente_preguntas ADD COLUMN texto TEXT;
ALTER TABLE agente_preguntas ADD COLUMN en_espanol TEXT;
