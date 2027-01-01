-- Las reservas de un parque nacional que entraron por correo. `hay` va vacío hasta que el dueño diga si quedan entradas.
CREATE TABLE agente_cupos (reserva_id TEXT PRIMARY KEY NOT NULL, hay INTEGER, por TEXT, respondido_en INTEGER);
