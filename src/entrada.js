// La entrada del Worker de Epic: el sistema publicado con el agente alrededor.
import epic from "./worker.js"
import { conAgente } from "./epic.js"
import css from "texto:../web/panel.css"
import guia from "texto:../web/guia.html"
import hotel from "texto:../web/hotel.html"
import javascript from "texto:../web/panel.js"
import viaje from "texto:../web/viaje.html"

export default conAgente(epic, { css, javascript, hotel, guia, viaje })
