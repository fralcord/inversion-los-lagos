"""
Descarga la UF y el IPC desde la API del Banco Central de Chile (BDE) y los
guarda en la tabla indicador_mensual de Supabase, para expresar los montos
en moneda constante (vistas v_ejercicio_real y v_pagado_anual_real).

Uso:
    py actualizar_indicadores.py
    py actualizar_indicadores.py --referencia 2025-12     (fija "pesos de dic-2025")
    py actualizar_indicadores.py --referencia auto        (vuelve al último mes completo)

Sin --referencia se mantiene lo que ya estaba: un mes fijo, o el último mes
completo con UF (se mueve solo cada mes).

Pide dos datos (no se muestran al escribir):
  * el API Key Token del Banco Central (BDE → Mi Cuenta → "Apikey Token"),
    o se deja en la variable de entorno BCCH_TOKEN;
  * la cadena de conexión de Supabase (la misma de cargar_supabase.py),
    o se deja en SUPABASE_DB_URL.

Series (códigos de la BDE):
    UF  diaria                    F073.UFF.PRE.Z.D
    IPC índice (base 2023 = 100)  F074.IPC.IND.Z.EP23.C.M

Se puede repetir cuando quieras (p. ej. cada mes): actualiza lo que ya está.
Requiere: pip install "psycopg[binary]"
"""
import argparse
import datetime as dt
import getpass
import json
import os
import sys
import time
import urllib.parse
import urllib.request
from collections import defaultdict
from pathlib import Path

try:
    import psycopg
except ImportError:
    sys.exit('Falta la librería psycopg. Instálala con:  py -m pip install "psycopg[binary]"')

AQUI = Path(__file__).resolve().parent
API = "https://si3.bcentral.cl/SieteRestWS/SieteRestWS.ashx"
SERIE_UF = "F073.UFF.PRE.Z.D"
SERIE_IPC = "F074.IPC.IND.Z.EP23.C.M"


# ---------------------------------------------------------------------------
# API del Banco Central
# ---------------------------------------------------------------------------
def a_numero(txt):
    """'39.643,59' o '39643.59' o 'NaN' -> float | None"""
    if txt is None:
        return None
    s = str(txt).strip()
    if not s or s.lower() == "nan":
        return None
    if "," in s:                       # formato con coma decimal
        s = s.replace(".", "").replace(",", ".")
    try:
        return float(s)
    except ValueError:
        return None


def a_fecha(txt):
    for fmt in ("%d-%m-%Y", "%Y-%m-%d", "%d/%m/%Y"):
        try:
            return dt.datetime.strptime(txt.strip(), fmt).date()
        except ValueError:
            pass
    raise ValueError(f"fecha no reconocida: {txt!r}")


def leer_respuesta(data, serie):
    """JSON de GetSeries -> lista de (fecha, valor). Lanza error si la API rechazó la consulta."""
    codigo = data.get("Codigo", 0)
    if codigo not in (0, "0"):
        raise RuntimeError(f"La API respondió error {codigo} para {serie}: {data.get('Descripcion')}")
    series = data.get("Series") or {}
    obs = series.get("Obs") or []
    out = []
    for o in obs:
        if str(o.get("statusCode", "OK")).upper() != "OK":
            continue
        v = a_numero(o.get("value"))
        if v is not None:
            out.append((a_fecha(o["indexDateString"]), v))
    return out


def decodificar(crudo, charset=None):
    """La BDE a veces responde en UTF-8 y a veces en Latin-1/Windows-1252
    (p. ej. la descripción "Índice de Precios…" del IPC). Prueba en orden."""
    for enc in ("utf-8-sig", charset, "cp1252", "latin-1"):
        if not enc:
            continue
        try:
            return crudo.decode(enc)
        except (UnicodeDecodeError, LookupError):
            pass
    return crudo.decode("utf-8", errors="replace")


def descargar(serie, desde, hasta, token):
    q = urllib.parse.urlencode({
        "token": token, "function": "GetSeries", "timeseries": serie,
        "firstdate": desde.isoformat(), "lastdate": hasta.isoformat(),
    })
    req = urllib.request.Request(f"{API}?{q}", headers={"User-Agent": "bd-inversion-publica/1.0"})
    for intento in range(3):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                data = json.loads(decodificar(r.read(), r.headers.get_content_charset()))
            return leer_respuesta(data, serie)
        except RuntimeError:
            raise
        except Exception as e:                       # red, timeout, JSON cortado
            if intento == 2:
                raise RuntimeError(f"No se pudo descargar {serie}: {e}") from e
            time.sleep(2 * (intento + 1))


def mensualizar_uf(obs):
    """UF diaria -> {(año, mes): (promedio, cierre, días con dato)}"""
    por_mes = defaultdict(list)
    for f, v in sorted(obs):
        por_mes[(f.year, f.month)].append(v)
    return {k: (round(sum(v) / len(v), 2), v[-1], len(v)) for k, v in por_mes.items()}


# ---------------------------------------------------------------------------
def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--desde", default="2012-01-01", help="fecha inicial (AAAA-MM-DD), por defecto 2012-01-01")
    ap.add_argument("--hasta", default=dt.date.today().isoformat())
    ap.add_argument("--referencia", help="AAAA-MM para fijar 'pesos de…', o 'auto' para usar el último mes completo")
    ap.add_argument("--url", default=os.environ.get("SUPABASE_DB_URL"))
    ap.add_argument("--token", default=os.environ.get("BCCH_TOKEN"))
    a = ap.parse_args()

    desde, hasta = dt.date.fromisoformat(a.desde), dt.date.fromisoformat(a.hasta)
    interactivo = sys.stdin.isatty()
    token = a.token or (interactivo and getpass.getpass("API Key Token del Banco Central (no se muestra al escribir): ").strip())
    url = a.url or (interactivo and getpass.getpass("Cadena de conexión de Supabase (no se muestra al escribir): ").strip())

    if not token or not url:
        sys.exit("Faltan el token del Banco Central o la cadena de conexión de Supabase.")

    # 1. Descarga
    print(f"Descargando UF diaria {desde} → {hasta} …")
    uf = mensualizar_uf(descargar(SERIE_UF, desde, hasta, token))
    print(f"  {len(uf)} meses con UF")
    time.sleep(1)
    print("Descargando IPC (base 2023 = 100) …")
    ipc = {(f.year, f.month): v for f, v in descargar(SERIE_IPC, desde, hasta, token)}
    if ipc:
        print(f"  {len(ipc)} meses con IPC, desde {min(ipc)[1]:02d}-{min(ipc)[0]} hasta {max(ipc)[1]:02d}-{max(ipc)[0]}")
    else:
        print("  la serie de IPC no trajo datos para el período (se usará solo la UF)")
    if not uf:
        sys.exit("La API no devolvió valores de UF. Revisa el token y las fechas.")

    # 2. Base de datos
    if "sslmode=" not in url and "localhost" not in url and "/tmp" not in url:
        url += ("&" if "?" in url else "?") + "sslmode=require"
    print("Conectando a la base …")
    with psycopg.connect(url, autocommit=True) as con:
        for f in ("05_moneda_constante.sql", "06_web.sql"):
            con.execute((AQUI / f).read_text(encoding="utf-8"))
        filas = [(y, m, *uf.get((y, m), (None, None, None)), ipc.get((y, m)))
                 for (y, m) in sorted(set(uf) | set(ipc))]
        with con.transaction():
            with con.cursor() as cur:
                cur.executemany("""
                    insert into indicador_mensual (anio, mes, uf_promedio, uf_cierre, uf_dias, ipc)
                    values (%s, %s, %s, %s, %s, %s)
                    on conflict (anio, mes) do update set
                        uf_promedio = coalesce(excluded.uf_promedio, indicador_mensual.uf_promedio),
                        uf_cierre   = coalesce(excluded.uf_cierre,   indicador_mensual.uf_cierre),
                        uf_dias     = coalesce(excluded.uf_dias,     indicador_mensual.uf_dias),
                        ipc         = coalesce(excluded.ipc,         indicador_mensual.ipc),
                        actualizado = now()""", filas)
        print(f"  {len(filas)} meses guardados en indicador_mensual")

        if a.referencia == "auto":
            con.execute("delete from moneda_referencia")
        elif a.referencia:
            y, m = (int(x) for x in a.referencia.split("-"))
            con.execute("""insert into moneda_referencia (id, anio, mes) values (true, %s, %s)
                           on conflict (id) do update set anio = excluded.anio, mes = excluded.mes""", (y, m))

        con.execute("select refrescar_web()")
        print("  vistas del dashboard web actualizadas")

        r = con.execute("select anio, mes, uf, ipc_anio, ipc_mes from v_moneda_referencia").fetchone()
        fijo = con.execute("select count(*) from moneda_referencia").fetchone()[0]
        if r and r[2]:
            uf_txt = f"{r[2]:,.2f}".replace(",", "X").replace(".", ",").replace("X", ".")
            print(f"\nMoneda de referencia: pesos de {r[1]:02d}-{r[0]} (UF ${uf_txt}) · "
                  + ("fija" if fijo else "automática: último mes completo"))
        if r and r[3]:
            print(f"  IPC de referencia: {r[4]:02d}-{r[3]}")

        print(f"\n{'Año':>5} {'Pagado nominal':>15} {'Pagado en UF':>14} {'Pesos de ref.':>15}   (MM$ / miles de UF)")
        for anio, nom, en_uf, ref in con.execute("""
                select anio, sum(pagado_nominal), sum(pagado_uf), sum(pagado_pesos_ref)
                  from v_pagado_anual_real group by anio order by anio"""):
            f = lambda x, d: "—" if x is None else f"{float(x) / d:,.0f}".replace(",", ".")
            print(f"{anio:>5} {f(nom, 1e6):>15} {f(en_uf, 1e3):>14} {f(ref, 1e6):>15}")
    print("\nListo. Consulta los montos reales en v_ejercicio_real o v_pagado_anual_real.")


if __name__ == "__main__":
    main()
