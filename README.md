# Agente de Epic

Programa que corre solo en Cloudflare cada 5 minutos y trabaja sobre la misma base de datos del sistema administrativo de Epic. No modifica ese sistema.

## Qué hace

- **Correos.** Lee en Gmail los avisos "New reservation" de la página web y saca los datos con OpenRouter. Si están completos, crea la reserva con pago pendiente. Si falta algo, pide varios tours o parece repetida, le escribe al dueño con el motivo. La publicidad se descarta.
- **Guías.** El dueño autoriza en Epic la operación de un día y solo entonces sale a cada guía que tiene número. Si cambia algo, se autoriza otra vez y se avisa solo a quien le cambió.
- **Dueño.** A la hora de `HORA_GUIAS` (Costa Rica) recibe un correo con quién lleva qué, las salidas sin guía y el enlace para autorizar. Mientras WhatsApp no esté conectado, el panel le abre cada mensaje listo para enviar.

- **Entradas.** Lee las fotos de los pasaportes, comprueba sus dígitos y guarda los pasajeros en la reserva. No guarda la foto. La compra la hace una persona en SINAC.

No comprueba cupos.

## Claves

Se guardan como secretos en Cloudflare: Workers & Pages → `agente-epic` → Settings → Variables and Secrets. Cada parte queda apagada hasta tener las suyas.

| Secreto | Para qué |
| --- | --- |
| `CORREO_DUENO`, `RESEND_API_KEY` | Avisos al dueño y operación de la noche |
| `OPENROUTER_API_KEY` | Leer los correos |
| `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN` | Acceso a Gmail, permiso `gmail.readonly` |
| `WHATSAPP_TOKEN`, `WHATSAPP_NUMERO_ID`, `WHATSAPP_VERSION`, `WHATSAPP_PLANTILLA` | Envío directo a los guías |

Si la aplicación de Google queda en modo "Testing", el acceso a Gmail vence a los 7 días.

La plantilla de WhatsApp se crea en Meta, en español y categoría utilidad:

> Hola {{1}}. Esta es tu operación de Epic Adventures para el {{2}}: {{3}}. Por favor, confirma que la recibiste.

Los ajustes que no son secretos (hora, remitentes, modelo) están en `wrangler.jsonc`.

## Desarrollo

```bash
npm install
npm test
npm run migrate   # crea las tablas agente_ en la base de Epic
npm run deploy
```
