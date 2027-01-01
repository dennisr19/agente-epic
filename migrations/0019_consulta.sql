-- Una hora fuera del horario que el hotel consulta, y la otra hora que Epic le propone.
ALTER TABLE agente_pedidos ADD COLUMN consulta INTEGER;
ALTER TABLE agente_pedidos ADD COLUMN propuesta TEXT;
