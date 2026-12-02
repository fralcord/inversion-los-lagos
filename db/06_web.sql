-- =====================================================================
-- 06_web.sql
-- Capa PÚBLICA de solo lectura para el dashboard web.
--
-- El dashboard usa la clave pública (publishable / anon) de Supabase.
-- Con esa clave solo se pueden LEER estas tres vistas materializadas:
--   web_info       mes de referencia, UF, rango de años, fecha de actualización
--   web_resumen    totales por año × financiamiento × territorio × sector × clasificación
--   web_ejercicio  una fila por iniciativa × año (para la tabla y la ficha)
-- Las tablas originales siguen cerradas (RLS sin políticas).
--
-- Este archivo:
--   1. unifica los sectores de educación y cultura (unificar_sectores())
--   2. recrea las vistas web (así toman cualquier cambio de columnas)
--   3. da permiso de lectura a la clave pública solo sobre web_*
-- Los scripts cargar_supabase.py y actualizar_indicadores.py lo ejecutan solos.
-- Para refrescar a mano tras un cambio de datos:  select refrescar_web();
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Sectores: "EDUCACIÓN" y "CULTURA Y PATRIMONIO" -> "EDUCACION, CULTURA Y PATRIMONIO"
--    (sin importar mayúsculas, tildes ni espacios)
-- ---------------------------------------------------------------------
create or replace function unificar_sectores() returns int
language plpgsql as $$
declare
    destino smallint;
    n int;
begin
    insert into sector (nombre) values ('EDUCACION, CULTURA Y PATRIMONIO')
        on conflict (nombre) do nothing;
    select id into destino from sector where nombre = 'EDUCACION, CULTURA Y PATRIMONIO';

    update ejercicio e set sector_id = destino
      from sector s
     where s.id = e.sector_id
       and s.id <> destino
       and regexp_replace(upper(translate(s.nombre, 'ÁÉÍÓÚáéíóú', 'AEIOUaeiou')), '[^A-Z]', '', 'g')
           in ('EDUCACION', 'CULTURAYPATRIMONIO', 'EDUCACIONCULTURAYPATRIMONIO');
    get diagnostics n = row_count;

    -- quitar del catálogo los sectores que ya no usa ningún ejercicio
    delete from sector s where not exists (select 1 from ejercicio e where e.sector_id = s.id);
    return n;
end $$;

select unificar_sectores();

-- ---------------------------------------------------------------------
-- 2. Vistas web (se recrean completas)
-- ---------------------------------------------------------------------
drop materialized view if exists web_info;
drop materialized view if exists web_resumen;
drop materialized view if exists web_ejercicio;

create materialized view web_info as
select r.anio as ref_anio, r.mes as ref_mes, r.uf as ref_uf,
       r.ipc_anio as ref_ipc_anio, r.ipc_mes as ref_ipc_mes,
       (select min(anio) from ejercicio) as anio_min,
       (select max(anio) from ejercicio) as anio_max,
       (select count(*)  from ejercicio) as ejercicios,
       (select max(actualizado) from indicador_mensual) as indicadores_actualizados,
       now() as actualizado
  from v_moneda_referencia r;

create materialized view web_resumen as
select anio,
       coalesce(tipo_financiamiento, 'S/I')       as financiamiento,
       coalesce(provincia, 'Sin información')     as provincia,
       coalesce(territorio, 'Sin información')    as territorio,
       coalesce(nivel, 'S/I')                     as nivel,
       coalesce(sector, 'Sin sector')             as sector,
       case when split_part(item_codigo, '.', 1) = '31' then 'INVERSION' else 'GASTO' end as clasificacion,
       count(*)                                   as ejercicios,
       round(sum(total_pagado))                   as pagado,
       round(sum(pagado_uf), 2)                   as pagado_uf,
       round(sum(pagado_pesos_ref))               as pagado_ref,
       round(sum(gaa))                            as gaa,
       round(sum(gaa_uf), 2)                      as gaa_uf,
       round(sum(gaa_pesos_ref))                  as gaa_ref,
       round(sum(solicitado))                     as solicitado,
       round(sum(solicitado_uf), 2)               as solicitado_uf,
       round(sum(solicitado_pesos_ref))           as solicitado_ref
  from v_ejercicio_real
 group by 1, 2, 3, 4, 5, 6, 7;

create materialized view web_ejercicio as
select id, anio, codigo, tipo_codigo, nombre, tipo, etapa,
       coalesce(nivel, 'S/I')                     as nivel,
       coalesce(provincia, 'Sin información')     as provincia,
       coalesce(territorio, 'Sin información')    as territorio,
       coalesce(sector, 'Sin sector')             as sector,
       item_codigo, item,
       split_part(item_codigo, '.', 1)            as subtitulo,
       case when split_part(item_codigo, '.', 1) = '31' then 'INVERSION' else 'GASTO' end as clasificacion,
       coalesce(tipo_financiamiento, 'S/I')       as financiamiento,
       servicio, unidad_tecnica,
       round(total_pagado) as pagado,     pagado_uf,     pagado_pesos_ref     as pagado_ref,
       round(gaa)          as gaa,        gaa_uf,        gaa_pesos_ref        as gaa_ref,
       round(solicitado)   as solicitado, solicitado_uf, solicitado_pesos_ref as solicitado_ref,
       -- texto de búsqueda sin tildes y en minúsculas (código + nombre)
       lower(translate(coalesce(codigo, '') || ' ' || coalesce(nombre, ''),
                       'ÁÉÍÓÚÜÑáéíóúüñ', 'AEIOUUNaeiouun')) as busqueda
  from v_ejercicio_real;

create unique index web_ejercicio_id   on web_ejercicio (id);
create index web_ejercicio_anio        on web_ejercicio (anio);
create index web_ejercicio_codigo      on web_ejercicio (codigo);
create index web_resumen_anio          on web_resumen (anio);

create or replace function refrescar_web() returns void
language sql as $$
    select unificar_sectores();
    refresh materialized view web_info;
    refresh materialized view web_resumen;
    refresh materialized view web_ejercicio;
$$;

-- ---------------------------------------------------------------------
-- 3. Permisos: la clave pública solo lee las vistas web_*
-- ---------------------------------------------------------------------
do $$
begin
    if exists (select 1 from pg_roles where rolname = 'anon') then
        execute 'grant select on web_info, web_resumen, web_ejercicio to anon, authenticated';
        execute 'revoke execute on function refrescar_web()      from public, anon, authenticated';
        execute 'revoke execute on function unificar_sectores()  from public, anon, authenticated';
        execute 'revoke execute on function cargar_staging()     from public, anon, authenticated';
    end if;
end $$;
