-- Lo que se hace una vez al día o a la semana: `detalle` recuerda qué se avisó la última vez.
CREATE TABLE agente_tareas (
  clave TEXT PRIMARY KEY NOT NULL,
  detalle TEXT NOT NULL,
  hecho_en INTEGER NOT NULL
);
-- Una pregunta por solicitud incompleta. El código va en el asunto y une la respuesta con su solicitud.
CREATE TABLE agente_preguntas (
  codigo TEXT PRIMARY KEY NOT NULL,
  correo_id TEXT NOT NULL UNIQUE,
  destino TEXT NOT NULL,
  usuario TEXT NOT NULL,
  enviada_en INTEGER NOT NULL,
  respondida_en INTEGER
);
CREATE TABLE agente_ajustes (
  clave TEXT PRIMARY KEY NOT NULL,
  valor TEXT NOT NULL,
  usuario TEXT NOT NULL,
  cambiado_en INTEGER NOT NULL
);
