-- El enlace general (hotel_id '*') lo usan personas y empresas distintas: cada aparato ve y recibe solo lo que envió.
ALTER TABLE agente_pedidos ADD COLUMN aparato TEXT;
ALTER TABLE agente_pedidos ADD COLUMN empresa TEXT;
ALTER TABLE agente_aparatos_hotel ADD COLUMN aparato TEXT;
