-- Cada cambio pedido en el chat o en la operación: primero se propone y solo se guarda al aprobarlo.
CREATE TABLE agente_cambios (
  id TEXT PRIMARY KEY NOT NULL,
  organization_id TEXT NOT NULL,
  usuario TEXT NOT NULL,
  resumen TEXT NOT NULL,
  detalle TEXT NOT NULL,
  estado TEXT NOT NULL DEFAULT 'propuesto' CHECK (estado IN ('propuesto', 'guardado', 'deshecho')),
  creado_en INTEGER NOT NULL,
  guardado_en INTEGER,
  deshecho_en INTEGER
);
CREATE INDEX agente_cambios_por_fecha ON agente_cambios (organization_id, estado, guardado_en);

-- Cuánto gana un guía o un agente. Sin persona o sin tour, la regla vale para todos.
CREATE TABLE agente_pagos (
  id TEXT PRIMARY KEY NOT NULL,
  organization_id TEXT NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('guia', 'agente')),
  persona_id TEXT,
  tour_id TEXT,
  modo TEXT NOT NULL CHECK (modo IN ('salida', 'persona', 'porcentaje')),
  valor REAL NOT NULL CHECK (valor >= 0),
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX agente_pagos_por_regla
  ON agente_pagos (organization_id, tipo, coalesce(persona_id, ''), coalesce(tour_id, ''));
