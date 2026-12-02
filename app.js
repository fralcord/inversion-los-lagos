/* Dashboard de inversión pública · Región de Los Lagos
   Lee en vivo desde Supabase (vistas públicas web_info, web_resumen, web_ejercicio). */
"use strict";

const CFG = window.CONFIG || {};
const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const MEDIDAS = { pagado: "Pagado", gaa: "Ley (GAA)", solicitado: "Solicitado" };
const FIN_ORDEN = ["FNDR", "SECTORIAL", "S/I"];
const FIN_NOMBRE = { FNDR: "FNDR", SECTORIAL: "Sectorial", "S/I": "Sin información" };
const CLASE_NOMBRE = { INVERSION: "Inversión (subt. 31)", GASTO: "Gasto (otros subtítulos)" };
const POR_PAGINA = 25;

const S = {
  desde: null, hasta: null, fin: "", prov: "", terr: "", sector: "", clase: "",
  medida: "pagado", moneda: "_ref", q: "", pagina: 0,
  orden: { col: "monto", dir: "desc" },
};
let INFO = null, RES = [], TOTAL_FILAS = 0;
const charts = {};
const tablasChart = {};

// ---------------------------------------------------------------- utilidades
const $ = (id) => document.getElementById(id);
const num = (x, d = 0) =>
  (x ?? 0).toLocaleString("es-CL", { minimumFractionDigits: d, maximumFractionDigits: d });
const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const normalizar = (t) =>
  t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[*,()"\\]/g, " ").trim();

function campo(medida = S.medida, moneda = S.moneda) { return medida + moneda; }
function refTexto() { return INFO ? `pesos de ${MESES[INFO.ref_mes - 1]}-${INFO.ref_anio}` : "pesos de referencia"; }
function unidad() {
  return S.moneda === "_uf"
    ? { div: 1e3, corto: "miles de UF",
        fmt: (v) => (Math.abs(v) < 1e5 ? `${num(v)} UF` : `${num(v / 1e3)} mil UF`) }
    : { div: 1e6, corto: S.moneda === "_ref" ? `MM$ (${refTexto()})` : "MM$ nominales",
        fmt: (v) => `$${num(v / 1e6, Math.abs(v) < 1e8 ? 1 : 0)} MM` };
}
function monedaTexto() {
  return S.moneda === "_uf" ? "en UF" : S.moneda === "_ref" ? `en ${refTexto()}` : "en pesos nominales de cada año";
}

function aviso(html) { const a = $("aviso"); a.innerHTML = html; a.style.display = html ? "block" : "none"; }

// ---------------------------------------------------------------- API
async function api(ruta, { contar = false } = {}) {
  const key = CFG.SUPABASE_KEY;
  const headers = { apikey: key, Accept: "application/json" };
  if (key.split(".").length === 3) headers.Authorization = `Bearer ${key}`; // clave anon antigua (JWT)
  if (contar) headers.Prefer = "count=exact";
  const r = await fetch(`${CFG.SUPABASE_URL.replace(/\/$/, "")}/rest/v1/${ruta}`, { headers });
  if (!r.ok) {
    let det = ""; try { det = (await r.json()).message || ""; } catch (_) {}
    throw new Error(`${r.status} ${det}`.trim());
  }
  const total = contar ? parseInt((r.headers.get("content-range") || "").split("/")[1], 10) : null;
  return { datos: await r.json(), total };
}

async function todo(tabla, orden, filtros = "") {
  const out = [];
  for (let off = 0; ; off += 1000) {
    const { datos } = await api(`${tabla}?select=*&order=${orden}&limit=1000&offset=${off}${filtros ? "&" + filtros : ""}`);
    out.push(...datos);
    if (datos.length < 1000) return out;
  }
}

// ---------------------------------------------------------------- filtros
function filtra(r, excluir = []) {
  if (r.anio < S.desde || r.anio > S.hasta) return false;
  if (S.fin && !excluir.includes("fin") && r.financiamiento !== S.fin) return false;
  if (S.prov && !excluir.includes("prov") && r.provincia !== S.prov) return false;
  if (S.terr && !excluir.includes("terr") && r.territorio !== S.terr) return false;
  if (S.sector && !excluir.includes("sector") && r.sector !== S.sector) return false;
  if (S.clase && !excluir.includes("clase") && r.clasificacion !== S.clase) return false;
  return true;
}

function filtrosURL() {
  const p = [`anio=gte.${S.desde}`, `anio=lte.${S.hasta}`];
  const eq = (c, v) => v && p.push(`${c}=eq.${encodeURIComponent(v)}`);
  eq("financiamiento", S.fin); eq("provincia", S.prov); eq("territorio", S.terr); eq("sector", S.sector); eq("clasificacion", S.clase);
  const q = normalizar(S.q);
  if (q) q.split(/\s+/).forEach((w) => p.push(`busqueda=ilike.${encodeURIComponent("*" + w + "*")}`));
  return p.join("&");
}

function opciones(sel, valores, todos, actual) {
  sel.innerHTML = `<option value="">${todos}</option>` +
    valores.map((v) => `<option${v === actual ? " selected" : ""}>${esc(v)}</option>`).join("");
}

function llenarFiltros() {
  const unicos = (k, f = () => true) => [...new Set(RES.filter(f).map((r) => r[k]))].sort((a, b) => a.localeCompare(b, "es"));
  const anios = [];
  for (let a = INFO.anio_min; a <= INFO.anio_max; a++) anios.push(a);
  $("f-desde").innerHTML = anios.map((a) => `<option${a === S.desde ? " selected" : ""}>${a}</option>`).join("");
  $("f-hasta").innerHTML = anios.map((a) => `<option${a === S.hasta ? " selected" : ""}>${a}</option>`).join("");
  opciones($("f-fin"), FIN_ORDEN.filter((f) => RES.some((r) => r.financiamiento === f)).map((f) => f), "Todos", S.fin);
  [...$("f-fin").options].forEach((o) => { if (o.value) o.textContent = FIN_NOMBRE[o.value] || o.value; });
  opciones($("f-prov"), unicos("provincia"), "Todas", S.prov);
  opciones($("f-terr"), unicos("territorio", (r) => !S.prov || r.provincia === S.prov), "Todos", S.terr);
  opciones($("f-sector"), unicos("sector"), "Todos", S.sector);
  $("f-medida").value = S.medida;
  $("f-clase").value = S.clase;
  document.querySelectorAll('input[name="moneda"]').forEach((r) => { r.checked = r.value === S.moneda; });
  $("m-ref-label").textContent = `Con corrección ($ ${MESES[INFO.ref_mes - 1]}-${INFO.ref_anio})`;
  $("moneda-ayuda").textContent = S.moneda === ""
    ? "Pesos de cada año, tal como se registraron (incluye la inflación)."
    : S.moneda === "_ref"
      ? `Todos los años llevados a ${refTexto()} con la UF; se pueden comparar entre sí.`
      : "Montos en Unidades de Fomento: comparables entre años.";
}

function cambiar(cambios, { recargarTabla = true } = {}) {
  Object.assign(S, cambios);
  if (S.desde > S.hasta) [S.desde, S.hasta] = [S.hasta, S.desde];
  if ("prov" in cambios && !("terr" in cambios)) S.terr = "";
  if (S.terr && !S.prov) S.prov = (RES.find((r) => r.territorio === S.terr) || {}).provincia || "";
  S.pagina = 0;
  llenarFiltros();
  dibujar();
  if (recargarTabla) cargarTabla();
}

// ---------------------------------------------------------------- gráficos
function sumar(filas, clave, f) {
  const m = new Map();
  for (const r of filas) m.set(r[clave], (m.get(r[clave]) || 0) + (r[f] || 0));
  return m;
}

function baseOpciones(horizontal, u) {
  const grid = css("--grid"), txt = css("--text-secondary");
  const ejeValor = {
    beginAtZero: true, grid: { color: grid }, border: { display: false },
    ticks: { color: txt, maxRotation: 0, maxTicksLimit: horizontal ? 5 : 8, callback: (v) => num(v / u.div) },
    title: { display: true, text: u.corto, color: txt },
  };
  const ejeCat = { grid: { display: false }, border: { color: grid }, ticks: { color: txt, autoSkip: false } };
  return {
    responsive: true, maintainAspectRatio: false, animation: { duration: 250 },
    indexAxis: horizontal ? "y" : "x",
    interaction: { mode: horizontal ? "nearest" : "index", intersect: horizontal, axis: horizontal ? "y" : "x" },
    plugins: {
      legend: { display: false, labels: { color: css("--text-primary"), usePointStyle: true, pointStyle: "rectRounded" } },
      tooltip: { callbacks: { label: (c) => ` ${c.dataset.label}: ${u.fmt(c.raw)}` } },
    },
    scales: horizontal ? { x: ejeValor, y: ejeCat } : { x: ejeCat, y: ejeValor },
  };
}

function grafico(id, config) {
  if (charts[id]) charts[id].destroy();
  charts[id] = new Chart($(id), config);
}

function guardarTabla(nombre, etiquetas, series, u) {
  tablasChart[nombre] = { etiquetas, series, u };
  const cont = $("tabla-" + nombre);
  if (!cont.classList.contains("d-none")) pintarTablaChart(nombre);
}
function pintarTablaChart(nombre) {
  const { etiquetas, series, u } = tablasChart[nombre];
  const total = (i) => series.reduce((s, x) => s + (x.datos[i] || 0), 0);
  let h = `<table class="table table-sm"><thead><tr><th></th>${series.map((x) => `<th class="num">${esc(x.nombre)}</th>`).join("")}${series.length > 1 ? '<th class="num">Total</th>' : ""}</tr></thead><tbody>`;
  etiquetas.forEach((e, i) => {
    h += `<tr><td>${esc(e)}</td>${series.map((x) => `<td class="num">${num((x.datos[i] || 0) / u.div)}</td>`).join("")}${series.length > 1 ? `<td class="num">${num(total(i) / u.div)}</td>` : ""}</tr>`;
  });
  $("tabla-" + nombre).innerHTML = h + `</tbody></table><div class="muted small">Cifras en ${esc(u.corto)}.</div>`;
}

function dibujar() {
  const u = unidad(), f = campo(), surface = css("--surface-1");
  const filas = RES.filter((r) => filtra(r));
  const medida = MEDIDAS[S.medida];

  // ---- KPIs
  const total = filas.reduce((s, r) => s + (r[f] || 0), 0);
  const anios = [];
  for (let a = S.desde; a <= S.hasta; a++) anios.push(a);
  $("k1-label").textContent = `${medida} ${S.desde === S.hasta ? S.desde : S.desde + "–" + S.hasta}`;
  $("k1").textContent = u.fmt(total);
  const regs = `${num(filas.reduce((s, r) => s + r.ejercicios, 0))} registros`;
  if (S.moneda === "") {
    const corr = filas.reduce((s, r) => s + (r[S.medida + "_ref"] || 0), 0);
    $("k1-sub").textContent = `Sin corrección · con corrección: $${num(corr / 1e6)} MM (${refTexto()}) · ${regs}`;
  } else {
    const nom = filas.reduce((s, r) => s + (r[S.medida] || 0), 0);
    $("k1-sub").textContent = `${S.moneda === "_uf" ? "En UF" : "Con corrección"} · sin corrección: $${num(nom / 1e6)} MM · ${regs}`;
  }
  $("k2").textContent = u.fmt(total / anios.length);
  $("k2-sub").textContent = `${anios.length} año${anios.length > 1 ? "s" : ""}`;
  const sinFin = RES.filter((r) => filtra(r, ["fin"]));
  const tFin = sinFin.reduce((s, r) => s + (r[f] || 0), 0);
  const tFndr = sinFin.filter((r) => r.financiamiento === "FNDR").reduce((s, r) => s + (r[f] || 0), 0);
  $("k3").textContent = tFin ? `${num((100 * tFndr) / tFin, 1)} %` : "—";
  $("k3-sub").textContent = `del ${medida.toLowerCase()} total (FNDR + sectorial)`;
  const porAnio = sumar(filas, "anio", f);
  const v0 = porAnio.get(S.desde), v1 = porAnio.get(S.hasta);
  $("k4-label").textContent = `Variación ${S.desde} → ${S.hasta}`;
  $("k4").textContent = v0 && v1 && S.desde !== S.hasta ? `${v1 >= v0 ? "+" : "−"}${num(Math.abs(100 * (v1 / v0 - 1)), 1)} %` : "—";
  $("k4-sub").textContent = S.moneda === "" ? "nominal (incluye inflación)" : "real (descontada la inflación)";

  // ---- Por año, apilado por financiamiento
  const fins = FIN_ORDEN.filter((x) => filas.some((r) => r.financiamiento === x && r[f]));
  const colores = { FNDR: css("--series-1"), SECTORIAL: css("--series-2"), "S/I": css("--series-3") };
  const series = fins.map((x) => {
    const m = sumar(filas.filter((r) => r.financiamiento === x), "anio", f);
    return { nombre: FIN_NOMBRE[x], clave: x, datos: anios.map((a) => m.get(a) || 0) };
  });
  const oAnio = baseOpciones(false, u);
  oAnio.plugins.legend.display = series.length > 1;
  oAnio.plugins.legend.position = "top";
  oAnio.plugins.legend.align = "end";
  oAnio.plugins.tooltip.callbacks.footer = (items) => `Total: ${u.fmt(items.reduce((s, i) => s + i.raw, 0))}`;
  oAnio.scales.x.stacked = true; oAnio.scales.y.stacked = true;
  grafico("c-anio", {
    type: "bar",
    data: {
      labels: anios,
      datasets: series.map((s, i) => ({
        label: s.nombre, data: s.datos, backgroundColor: colores[s.clave],
        borderColor: surface, borderWidth: { top: i < series.length - 1 ? 2 : 0 }, borderSkipped: "start",
        borderRadius: i === series.length - 1 ? 4 : 0, maxBarThickness: 48,
      })),
    },
    options: oAnio,
  });
  $("t-anio").textContent = `${medida} por año${series.length > 1 ? " y financiamiento" : ""}` +
    (S.clase ? ` · ${CLASE_NOMBRE[S.clase]}` : "") + (S.moneda === "" ? " · sin corrección" : S.moneda === "_uf" ? " · en UF" : ` · ${refTexto()}`);
  guardarTabla("anio", anios.map(String), series, u);

  // ---- Por territorio (sin el filtro de comuna, para comparar)
  const porComuna = !!S.prov;
  const filasT = RES.filter((r) => filtra(r, ["terr"].concat(porComuna ? [] : ["prov"])));
  const mT = sumar(filasT, porComuna ? "territorio" : "provincia", f);
  const ordenT = [...mT.entries()].sort((a, b) => b[1] - a[1]);
  const selT = porComuna ? S.terr : S.prov;
  barrasH("c-terr", ordenT, selT, u, (et) => cambiar(porComuna ? { terr: et === S.terr ? "" : et } : { prov: et }));
  $("t-terr").textContent = porComuna ? `${medida} por comuna · ${S.prov}` : `${medida} por provincia`;
  guardarTabla("terr", ordenT.map((x) => x[0]), [{ nombre: medida, datos: ordenT.map((x) => x[1]) }], u);

  // ---- Por sector (sin el filtro de sector, para comparar)
  const mS = sumar(RES.filter((r) => filtra(r, ["sector"])), "sector", f);
  const ordenS = [...mS.entries()].filter((x) => x[1]).sort((a, b) => b[1] - a[1]);
  barrasH("c-sector", ordenS, S.sector, u, (et) => cambiar({ sector: et === S.sector ? "" : et }));
  $("t-sector").textContent = `${medida} por sector`;
  guardarTabla("sector", ordenS.map((x) => x[0]), [{ nombre: medida, datos: ordenS.map((x) => x[1]) }], u);

  $("th-monto").textContent = S.moneda === "" ? `${medida} (sin corrección)`
    : `${medida} (${S.moneda === "_uf" ? "UF" : "$ " + MESES[INFO.ref_mes - 1] + "-" + INFO.ref_anio})`;
  $("th-nominal").textContent = `${medida} sin corrección`;
  $("nota-moneda").innerHTML =
    `<strong>Moneda:</strong> cada pago mensual se convierte con la UF promedio de su mes; los montos sin mes (ley, solicitado) con la UF promedio del año. ` +
    `"Pesos ${esc(refTexto().replace("pesos de ", ""))}" = monto en UF × UF de ese mes ($${num(INFO.ref_uf, 2)}).`;
}

function barrasH(id, pares, seleccion, u, alHacerClic) {
  const base = css("--series-1");
  const o = baseOpciones(true, u);
  o.plugins.tooltip.callbacks.label = (c) => ` ${u.fmt(c.raw)}`;
  o.onClick = (_, els) => { if (els.length) alHacerClic(pares[els[0].index][0]); };
  o.onHover = (e, els) => { e.native.target.style.cursor = els.length ? "pointer" : "default"; };
  o.scales.y.ticks.callback = function (v) { const t = this.getLabelForValue(v); return t.length > 28 ? t.slice(0, 27) + "…" : t; };
  grafico(id, {
    type: "bar",
    data: {
      labels: pares.map((x) => x[0]),
      datasets: [{
        label: MEDIDAS[S.medida], data: pares.map((x) => x[1]),
        backgroundColor: pares.map((x) => (!seleccion || x[0] === seleccion ? base : base + "55")),
        borderRadius: 4, borderSkipped: "start", maxBarThickness: 22,
      }],
    },
    options: o,
  });
}

// ---------------------------------------------------------------- tabla de iniciativas
async function cargarTabla() {
  const f = campo();
  const conCorr = S.moneda !== "";
  const col = S.orden.col === "monto" ? f : S.orden.col === "nominal" ? S.medida : S.orden.col;
  const ruta = `web_ejercicio?select=id,anio,codigo,nombre,territorio,sector,financiamiento,etapa,subtitulo,${S.medida}${conCorr ? "," + f : ""}` +
    `&${filtrosURL()}&order=${col}.${S.orden.dir}.nullslast,id.asc&limit=${POR_PAGINA}&offset=${S.pagina * POR_PAGINA}`;
  const tb = $("tbody");
  tb.style.opacity = 0.5;
  try {
    const { datos, total } = await api(ruta, { contar: true });
    TOTAL_FILAS = total || 0;
    const u = unidad();
    tb.innerHTML = datos.length ? datos.map((r) => `
      <tr class="clickable" data-id="${r.id}" data-codigo="${esc(r.codigo || "")}">
        <td>${r.anio}</td><td class="text-nowrap">${esc(r.codigo || "—")}</td><td>${esc(r.nombre)}</td>
        <td>${esc(r.territorio)}</td><td>${esc(r.sector)}</td><td>${esc(FIN_NOMBRE[r.financiamiento] || r.financiamiento)}</td>
        <td>${esc(r.etapa || "")}</td><td>${esc(r.subtitulo || "")}</td>
        ${conCorr ? `<td class="num muted">${r[S.medida] == null ? "—" : "$" + num(r[S.medida] / 1e6, Math.abs(r[S.medida]) < 1e8 ? 1 : 0) + " MM"}</td>` : ""}
        <td class="num">${r[f] == null ? "—" : u.fmt(r[f])}</td>
      </tr>`).join("") : `<tr><td colspan="10" class="muted">Sin resultados para estos filtros.</td></tr>`;
    $("th-nominal").classList.toggle("d-none", !conCorr);
    const desde = S.pagina * POR_PAGINA;
    $("paginas").textContent = TOTAL_FILAS
      ? `${num(desde + 1)}–${num(Math.min(desde + POR_PAGINA, TOTAL_FILAS))} de ${num(TOTAL_FILAS)} registros` : "";
    $("prev").disabled = S.pagina === 0;
    $("next").disabled = desde + POR_PAGINA >= TOTAL_FILAS;
    document.querySelectorAll("th.sortable").forEach((th) => {
      th.textContent = th.textContent.replace(/ [▲▼]$/, "");
      if (th.dataset.sort === S.orden.col) th.textContent += S.orden.dir === "asc" ? " ▲" : " ▼";
    });
  } catch (e) {
    tb.innerHTML = `<tr><td colspan="10" class="text-danger">No se pudo cargar la tabla: ${esc(e.message)}</td></tr>`;
  } finally { tb.style.opacity = 1; }
}

// ---------------------------------------------------------------- ficha
async function abrirFicha(id, codigo) {
  const modal = bootstrap.Modal.getOrCreateInstance($("ficha"));
  $("ficha-titulo").textContent = "Cargando…"; $("ficha-sub").textContent = ""; $("ficha-tabla").innerHTML = "";
  modal.show();
  try {
    const filtro = codigo ? `codigo=eq.${encodeURIComponent(codigo)}` : `id=eq.${id}`;
    const filas = await todo("web_ejercicio", "anio.asc,id.asc", filtro);
    const u = unidad(), m = S.moneda;
    const ult = filas[filas.length - 1];
    $("ficha-titulo").textContent = `${codigo || "Sin código"} · ${ult.nombre}`;
    const pag = filas.reduce((s, r) => s + (r["pagado" + m] || 0), 0);
    const anios = [...new Set(filas.map((r) => r.anio))];
    $("ficha-sub").textContent = `${anios[0]}–${anios[anios.length - 1]} · ${filas.length} registro(s) · pagado acumulado ${u.fmt(pag)}${S.moneda === "_uf" ? "" : " " + monedaTexto()}`;
    const porA = sumar(filas, "anio", "pagado" + m);
    const o = baseOpciones(false, u);
    grafico("c-ficha", {
      type: "bar",
      data: { labels: anios, datasets: [{ label: "Pagado", data: anios.map((a) => porA.get(a) || 0), backgroundColor: css("--series-1"), borderRadius: 4, borderSkipped: "start", maxBarThickness: 40 }] },
      options: o,
    });
    $("ficha-tabla").innerHTML = `<thead><tr><th>Año</th><th>Nombre</th><th>Territorio</th><th>Etapa</th><th>Financ.</th><th>Ítem</th>
      <th class="num">Ley (GAA)</th><th class="num">Solicitado</th>${m ? '<th class="num">Pagado sin corrección</th>' : ""}<th class="num">Pagado</th></tr></thead><tbody>` +
      filas.map((r) => `<tr><td>${r.anio}</td><td>${esc(r.nombre)}</td><td>${esc(r.territorio)}</td><td>${esc(r.etapa || "")}</td>
        <td>${esc(FIN_NOMBRE[r.financiamiento] || r.financiamiento)}</td><td>${esc(r.item || "")}</td>
        <td class="num">${r["gaa" + m] == null ? "—" : u.fmt(r["gaa" + m])}</td>
        <td class="num">${r["solicitado" + m] == null ? "—" : u.fmt(r["solicitado" + m])}</td>
        ${m ? `<td class="num muted">${r.pagado == null ? "—" : "$" + num(r.pagado / 1e6, 1) + " MM"}</td>` : ""}
        <td class="num">${r["pagado" + m] == null ? "—" : u.fmt(r["pagado" + m])}</td></tr>`).join("") +
      `</tbody><caption class="small muted">Montos ${esc(monedaTexto())}.</caption>`;
  } catch (e) {
    $("ficha-titulo").textContent = "No se pudo cargar la iniciativa";
    $("ficha-sub").textContent = e.message;
  }
}

// ---------------------------------------------------------------- exportar
async function exportar() {
  const b = $("exportar"), txt = b.textContent;
  b.disabled = true;
  try {
    const filas = [];
    for (let off = 0; ; off += 1000) {
      b.textContent = `Descargando ${num(off)}…`;
      const { datos } = await api(`web_ejercicio?select=*&${filtrosURL()}&order=anio.asc,id.asc&limit=1000&offset=${off}`);
      filas.push(...datos);
      if (datos.length < 1000) break;
    }
    const cols = ["anio", "codigo", "tipo_codigo", "nombre", "clasificacion", "subtitulo", "etapa", "nivel", "provincia", "territorio", "sector",
      "item_codigo", "item", "financiamiento", "servicio", "unidad_tecnica",
      "gaa", "gaa_uf", "gaa_ref", "solicitado", "solicitado_uf", "solicitado_ref", "pagado", "pagado_uf", "pagado_ref"];
    const celda = (v) => (v == null ? "" : typeof v === "number" ? String(v).replace(".", ",") : `"${String(v).replace(/"/g, '""')}"`);
    const csv = "\ufeff" + cols.join(";") + "\n" + filas.map((r) => cols.map((c) => celda(r[c])).join(";")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = `inversion_los_lagos_${S.desde}_${S.hasta}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  } catch (e) {
    alert("No se pudo exportar: " + e.message);
  } finally { b.disabled = false; b.textContent = txt; }
}

// ---------------------------------------------------------------- inicio
function eventos() {
  $("f-desde").onchange = (e) => cambiar({ desde: +e.target.value });
  $("f-hasta").onchange = (e) => cambiar({ hasta: +e.target.value });
  $("f-fin").onchange = (e) => cambiar({ fin: e.target.value });
  $("f-prov").onchange = (e) => cambiar({ prov: e.target.value });
  $("f-terr").onchange = (e) => cambiar({ terr: e.target.value });
  $("f-sector").onchange = (e) => cambiar({ sector: e.target.value });
  $("f-medida").onchange = (e) => cambiar({ medida: e.target.value });
  $("f-clase").onchange = (e) => cambiar({ clase: e.target.value });
  document.querySelectorAll('input[name="moneda"]').forEach((r) => { r.onchange = () => cambiar({ moneda: r.value }); });
  $("f-limpiar").onclick = () => { $("buscar").value = ""; cambiar({ desde: INFO.anio_min, hasta: INFO.anio_max, fin: "", prov: "", terr: "", sector: "", clase: "", q: "" }); };
  let t;
  $("buscar").oninput = (e) => { clearTimeout(t); t = setTimeout(() => { S.q = e.target.value; S.pagina = 0; cargarTabla(); }, 350); };
  $("prev").onclick = () => { if (S.pagina > 0) { S.pagina--; cargarTabla(); } };
  $("next").onclick = () => { S.pagina++; cargarTabla(); };
  $("exportar").onclick = exportar;
  document.querySelectorAll("th.sortable").forEach((th) => {
    th.onclick = () => {
      const c = th.dataset.sort;
      S.orden = { col: c, dir: S.orden.col === c && S.orden.dir === "desc" ? "asc" : "desc" };
      S.pagina = 0; cargarTabla();
    };
  });
  $("tbody").onclick = (e) => { const tr = e.target.closest("tr[data-id]"); if (tr) abrirFicha(tr.dataset.id, tr.dataset.codigo); };
  document.querySelectorAll("[data-tabla]").forEach((b) => {
    b.onclick = () => {
      const n = b.dataset.tabla, c = $("tabla-" + n);
      c.classList.toggle("d-none");
      b.textContent = c.classList.contains("d-none") ? "Ver tabla" : "Ocultar tabla";
      if (!c.classList.contains("d-none")) pintarTablaChart(n);
    };
  });
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", dibujar);
}

async function iniciar() {
  if (!CFG.SUPABASE_URL || !CFG.SUPABASE_KEY || CFG.SUPABASE_KEY.startsWith("PEGAR")) {
    aviso("Falta configurar la clave pública de Supabase en <code>config.js</code> (ver LEEME).");
    $("subtitulo").textContent = "Sin conexión a la base de datos.";
    return;
  }
  try {
    const [info, res] = await Promise.all([
      api("web_info?select=*"),
      todo("web_resumen", "anio,financiamiento,provincia,territorio,nivel,sector"),
    ]);
    INFO = info.datos[0]; RES = res;
    if (!INFO || !RES.length) throw new Error("las vistas web_* están vacías (ejecuta select refrescar_web();)");
    S.desde = INFO.anio_min; S.hasta = INFO.anio_max;
    $("subtitulo").textContent = `PROPIR ${INFO.anio_min}–${INFO.anio_max} · ${num(INFO.ejercicios)} registros de iniciativas FNDR y sectoriales`;
    $("actualizado").textContent = `Datos actualizados el ${new Date(INFO.actualizado).toLocaleDateString("es-CL")}`;
    llenarFiltros();
    eventos();
    dibujar();
    cargarTabla();
  } catch (e) {
    aviso(`No se pudo leer la base de datos: ${esc(e.message)}`);
    $("subtitulo").textContent = "Sin conexión a la base de datos.";
  }
}

iniciar();
