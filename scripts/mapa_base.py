"""Fondo propio del mapa de guías: Quepos, El Cocal y el parque Manuel Antonio.

Lee las capas de Overture Maps (con datos de OpenStreetMap, licencia ODbL) ya descargadas en parquet
y escribe data/base.json y data/casas.json. Uso: python scripts/mapa_base.py <carpeta de los parquet>
"""
import json, sys
import pyarrow.parquet as pq
import shapely
from shapely.geometry import mapping

ORIGEN = sys.argv[1]
CAJA = shapely.box(-84.20, 9.37, -84.12, 9.475)
FINO = shapely.box(-84.186, 9.428, -84.160, 9.462)
VIAS = {"trunk": 3, "secondary": 3, "tertiary": 2, "residential": 1, "unclassified": 1, "service": 0, "track": 0, "pedestrian": 0, "path": -1, "footway": -1, "steps": -1}


def leer(capa):
    for fila in pq.read_table(f"{ORIGEN}/{capa}.parquet").to_pylist():
        yield shapely.from_wkb(fila["geometry"]), fila


def redondear(coords, digitos):
    if isinstance(coords[0], (int, float)):
        return [round(coords[0], digitos), round(coords[1], digitos)]
    return [redondear(uno, digitos) for uno in coords]


def pieza(forma, tolerancia, digitos=5, **propiedades):
    forma = forma.intersection(CAJA)
    if tolerancia:
        forma = forma.simplify(tolerancia)
    if forma.is_empty or forma.geom_type in ("Point", "MultiPoint"):
        return []
    partes = [una for una in getattr(forma, "geoms", [forma]) if una.geom_type in ("Polygon", "LineString")]
    return [{"type": "Feature", "properties": propiedades, "geometry": {"type": una.geom_type, "coordinates": redondear(mapping(una)["coordinates"], digitos)}} for una in partes]


base = []
for forma, fila in leer("land_cover"):
    if fila["subtype"] in ("forest", "mangrove") and forma.geom_type.endswith("Polygon"):
        base += pieza(forma, 0.00008, t="bosque")
for forma, fila in leer("land"):
    clase = fila["class"]
    if forma.geom_type.endswith("Polygon"):
        if clase == "wetland":
            base += pieza(forma, 0, t="manglar")
        elif clase == "beach":
            base += pieza(forma, 0, t="playa")
for forma, fila in leer("water"):
    if forma.geom_type.endswith("Polygon"):
        base += pieza(forma, 0, 6 if forma.intersects(FINO) else 5, t="agua")
    elif fila["class"] in ("river", "stream"):
        base += pieza(forma, 0, t="rio", n=1 if fila["class"] == "river" else 0)
for forma, fila in leer("segment"):
    if fila["class"] in VIAS:
        base += pieza(forma, 0.000005, t="via", n=VIAS[fila["class"]])
for forma, fila in leer("infrastructure"):
    if fila["class"] == "pier":
        base += pieza(forma, 0, t="muelle")

casas = [una for forma, _ in leer("building") if forma.geom_type == "Polygon" for una in pieza(forma, 0.000005, 6 if forma.intersects(FINO) else 5)]
for nombre, piezas in (("base", base), ("casas", casas)):
    with open(f"data/{nombre}.json", "w") as archivo:
        json.dump({"type": "FeatureCollection", "features": piezas}, archivo, separators=(",", ":"))
    print(nombre, len(piezas))
