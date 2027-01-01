// La entrada del Worker de Epic: el sistema publicado con el agente alrededor.
import epic from "./worker.js"
import { conAgente, sinAgente } from "./epic.js"
import css from "texto:../web/panel.css"
import guia from "texto:../web/guia.html"
import hotel from "texto:../web/hotel.html"
import mapa from "texto:../web/mapa.html"
import javascript from "texto:../web/panel.js"
import reloj from "texto:../web/reloj.js"

export default conAgente(sinAgente(epic), { css, javascript, reloj, hotel, guia, mapa })
