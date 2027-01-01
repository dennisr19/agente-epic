import { simplificar } from "./texto.js"
import { diaDeSemana } from "./tiempo.js"

/** Nombres del formulario de la página web y su tour en el catálogo de Epic. */
const NOMBRES_WEB = {
  "Manuel Antonio National Park Guided Walk": "Manuel Antonio",
  "Rainmaker Guided Walk": "Rainmaker",
  "Corcovado National Park from Manuel Antonio": "One day corcovado",
  "Damas Mangroves by boat": "Bote al Manglar Día",
  "Damas Mangroves by night": "Bote Nocturno al Manglar",
  "Damas Mangroves by Kayak": "Kayak al Manglar",
  "Nauyaca Waterfalls": "Nauyaca Waterfalls Tour",
  "Night Walk": "Nocturno en Sukia",
  "Caminata Guiada por el Parque Nacional Manuel Antonio": "Manuel Antonio",
  "Caminata Guiada en Rainmaker": "Rainmaker",
  "Parque Nacional Corcovado desde Manuel Antonio": "One day corcovado",
  "Manglares de Damas en bote": "Bote al Manglar Día",
  "Manglares de Damas de noche": "Bote Nocturno al Manglar",
  "Manglares de Damas en Kayak": "Kayak al Manglar",
  "Cataratas Nauyaca": "Nauyaca Waterfalls Tour",
  "Caminata Nocturna": "Nocturno en Sukia",
  "Tour de Kayak de Mar": "Sea Kayaking Tour",
  // Los nombres de la página desde diciembre de 2026.
  "Manuel Antonio National Park Guided Tour": "Manuel Antonio",
  "Rainmaker Park Nature Hike": "Rainmaker",
  "Isla Damas Mangrove Boat Tour": "Bote al Manglar Día",
  "Damas Mangroves Night Tour": "Bote Nocturno al Manglar",
  "Mangroves Kayak Tour": "Kayak al Manglar",
  "Nauyaca Waterfalls Day Tour": "Nauyaca Waterfalls Tour",
  "Manuel Antonio Night Walk": "Nocturno en Sukia",
  "Tour Guiado del Parque Nacional Manuel Antonio": "Manuel Antonio",
  "Caminata por el Parque Rainmaker": "Rainmaker",
  "Tour en Bote por los Manglares de Isla Damas": "Bote al Manglar Día",
  "Tour Nocturno por los Manglares de Damas": "Bote Nocturno al Manglar",
  "Tour en Kayak por los Manglares de Damas": "Kayak al Manglar",
  "Tour de Día a las Cataratas Nauyaca": "Nauyaca Waterfalls Tour",
  "Caminata Nocturna en Manuel Antonio": "Nocturno en Sukia",
}
const alias = new Map(
  Object.entries(NOMBRES_WEB).map(([web, epic]) => [simplificar(web), simplificar(epic)]),
)

const guia = { en: "a bilingual naturalist guide", es: "guía naturalista bilingüe" }
const almuerzo = { en: "lunch", es: "almuerzo" }
/** Lo que la página promete de cada tour, por su nombre en Epic. `web` es el precio publicado: si no coincide con Epic, no se le dice a nadie. */
const HECHOS = {
  "manuel antonio": { en: "Manuel Antonio National Park", es: "Parque Nacional Manuel Antonio", web: 60, ruta: "manuel-antonio-national-park-guided-tour", dura: 3.5, martes: true, incluye: [guia, { en: "a spotting scope", es: "telescopio" }, { en: "the park entrance", es: "entrada al parque" }] },
  "manuel antonio privado": { en: "private Manuel Antonio National Park", es: "privado del Parque Nacional Manuel Antonio", martes: true },
  rainmaker: { en: "Rainmaker", es: "Rainmaker", web: 85, ruta: "rainmaker-nature-hike", dura: 3.5, incluye: [guia, { en: "the reserve entrance", es: "entrada a la reserva" }, almuerzo] },
  "bote al manglar dia": { en: "Damas mangrove boat", es: "bote por los manglares de Damas", web: 75, ruta: "isla-damas-mangrove-boat-tour", dura: 3.5, incluye: [guia, { en: "a typical meal", es: "comida típica" }] },
  "bote nocturno al manglar": { en: "Damas mangrove night boat", es: "bote nocturno por los manglares de Damas", web: 85, ruta: "damas-mangroves-night-tour", dura: 3.5, incluye: [guia, { en: "dinner", es: "cena" }] },
  "kayak al manglar": { en: "mangrove kayak", es: "kayak por los manglares", web: 75, ruta: "damas-mangroves-kayak-tour", dura: 3, incluye: [guia, { en: "kayak gear", es: "equipo de kayak" }, almuerzo] },
  "nocturno en sukia": { en: "Manuel Antonio night walk", es: "caminata nocturna en Manuel Antonio", web: 60, ruta: "manuel-antonio-night-walk", dura: 2.5, incluye: [guia, { en: "a flashlight", es: "linterna" }] },
  "sea kayaking tour": { en: "sea kayaking", es: "kayak de mar", web: 80, ruta: "sea-kayaking-in-manuel-antonio", dura: 3.5, incluye: [guia, { en: "snorkel gear", es: "equipo de snorkel" }, almuerzo] },
  "nauyaca waterfalls tour": { en: "Nauyaca Waterfalls", es: "cataratas Nauyaca", web: 135, ruta: "a-day-trip-to-nauyaca-waterfalls", incluye: [guia, almuerzo] },
  "one day corcovado": { en: "Corcovado National Park", es: "Parque Nacional Corcovado", web: 270, ruta: "corcovado-national-park-from-manuel-antonio", incluye: [guia, { en: "the boat ride", es: "viaje en bote" }, { en: "the park entrance", es: "entrada al parque" }, almuerzo] },
}
export const hechosDe = (tour) => HECHOS[simplificar(tour?.name ?? "")]
/** El tour al que Epic le dice así en sus correos: el cliente contesta con ese nombre. */
const porNombreEscrito = (clave) => Object.keys(HECHOS).find((tour) => [HECHOS[tour].en, HECHOS[tour].es].some((nombre) => simplificar(nombre) === clave))
/** El parque Manuel Antonio no abre los martes. */
export const estaCerrado = (tour, fecha) => Boolean(fecha && diaDeSemana(fecha) === 2 && /^manuel antonio\b/.test(simplificar(tour?.name ?? "")))

/** Los tours que necesitan entradas de un parque nacional: se pueden agotar, y nadie los confirma sin el dueño. */
export const esParque = (tour) => /^manuel\b|corcovado/.test(simplificar(tour?.name ?? ""))

export function delCatalogo(catalogo, nombre) {
  if (!nombre) return undefined
  const clave = simplificar(nombre)
  const corta = clave.replace(/ tour$/, "")
  const suyo = alias.get(clave) ?? alias.get(corta) ?? porNombreEscrito(corta) ?? clave
  return catalogo.find((fila) => simplificar(fila.name) === suyo)
}
