# Inversión pública · Región de Los Lagos

Dashboard público (solo lectura) del PROPIR 2012–2025 del Gobierno Regional de Los Lagos,
con montos con y sin corrección monetaria (UF e IPC del Banco Central de Chile).

- `index.html`, `app.js`, `config.js`: el dashboard (GitHub Pages).
- `db/`: script y SQL que actualizan la UF/IPC en Supabase y refrescan las vistas del dashboard.
- `.github/workflows/actualizar-indicadores.yml` (en tu carpeta: `workflow_actualizar-indicadores.yml`): corre `db/actualizar_indicadores.py` los días 10 y 20
  de cada mes. Necesita los secretos `BCCH_TOKEN` y `SUPABASE_DB_URL`.
