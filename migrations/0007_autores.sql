-- Quién ingresó cada reserva desde Epic o desde el chat. Las de los hoteles están en agente_pedidos.
CREATE TABLE agente_autores (reserva_id TEXT PRIMARY KEY NOT NULL, usuario TEXT NOT NULL, anotado_en INTEGER NOT NULL);
