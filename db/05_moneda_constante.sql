-- =====================================================================
-- 05_moneda_constante.sql
-- UF e IPC del Banco Central para expresar montos en moneda constante.
--
-- Se llena con:  py actualizar_indicadores.py
-- Se puede ejecutar varias veces: no borra datos.
--
-- Criterio:
--   * Cada pago mensual se convierte con la UF PROMEDIO de su mes.
--   * Lo que no tiene desglose mensual (GAA, solicitado, o la diferencia
--     entre Total Pagado y la suma de meses) usa la UF promedio del año.
--   * "Pesos de referencia" = monto en UF × UF del mes de referencia.
--     El mes de referencia es el último mes COMPLETO con UF cargada, salvo
--     que se fije otro en la tabla moneda_referencia.
--   * Variante IPC (columnas *_ipc): monto × IPC ref / IPC del mes.
--     Queda vacía si falta el IPC de algún mes.
-- =====================================================================

create table if not exists indicador_mensual (
    anio          smallint not null,
    mes           smallint not null check (mes between 1 and 12),
    uf_promedio   numeric(12,2),        -- promedio de la UF diaria del mes
    uf_cierre     numeric(12,2),        -- UF del último día del mes
    ipc           numeric(12,4),        -- IPC índice (base 2023 = 100)
    actualizado   timestamptz not null default now(),
    primary key (anio, mes)
);

-- Mes de referencia fijo (opcional, una sola fila).
-- Ej.: insert into moneda_referencia values (true, 2025, 12)
--        on conflict (id) do update set anio = excluded.anio, mes = excluded.mes;
create table if not exists moneda_referencia (
    id    boolean primary key default true check (id),
    anio  smallint not null,
    mes   smallint not null check (mes between 1 and 12)
);

-- días con UF cargados en el mes (para saber si el mes está completo)
alter table indicador_mensual add column if not exists uf_dias smallint;

alter table indicador_mensual  enable row level security;
alter table moneda_referencia  enable row level security;

-- ---------------------------------------------------------------------
-- Mes de referencia y sus valores
-- ---------------------------------------------------------------------
create or replace view v_moneda_referencia with (security_invoker = true) as
with ultimo as (
    select anio, mes from indicador_mensual
     where uf_promedio is not null
       and (uf_dias is null
            or uf_dias >= extract(day from make_date(anio, mes, 1) + interval '1 month' - interval '1 day'))
     order by anio desc, mes desc limit 1
), ref as (
    select coalesce(r.anio, u.anio) as anio, coalesce(r.mes, u.mes) as mes
      from ultimo u full join moneda_referencia r on true
)
select ref.anio, ref.mes,
       im.uf_promedio as uf,
       ipc.ipc, ipc.anio as ipc_anio, ipc.mes as ipc_mes   -- el IPC sale con ~1 mes de rezago
  from ref
  left join indicador_mensual im on im.anio = ref.anio and im.mes = ref.mes
  left join lateral (
        select i.ipc, i.anio, i.mes from indicador_mensual i
         where i.ipc is not null and (i.anio, i.mes) <= (ref.anio, ref.mes)
         order by i.anio desc, i.mes desc limit 1) ipc on true;

-- ---------------------------------------------------------------------
-- Promedios anuales
-- ---------------------------------------------------------------------
create or replace view v_indicador_anual with (security_invoker = true) as
select anio,
       round(avg(uf_promedio), 2) as uf_promedio,
       round(avg(ipc), 4)         as ipc_promedio,
       count(uf_promedio)         as meses_uf,
       count(ipc)                 as meses_ipc
  from indicador_mensual
 group by anio;

-- ---------------------------------------------------------------------
-- Pagos mensuales en UF y en pesos de referencia
-- ---------------------------------------------------------------------
create or replace view v_pago_mensual_real with (security_invoker = true) as
select pm.ejercicio_id, e.anio, pm.mes, pm.monto,
       im.uf_promedio                               as uf_mes,
       pm.monto / im.uf_promedio                    as monto_uf,
       pm.monto / im.uf_promedio * r.uf             as monto_pesos_ref,
       pm.monto * r.ipc / im.ipc                    as monto_pesos_ref_ipc
  from pago_mensual pm
  join ejercicio e               on e.id = pm.ejercicio_id
  left join indicador_mensual im on im.anio = e.anio and im.mes = pm.mes
  left join v_moneda_referencia r on true;

-- ---------------------------------------------------------------------
-- Ejercicio (formato planilla) + montos en moneda constante
-- ---------------------------------------------------------------------
create or replace view v_ejercicio_real with (security_invoker = true) as
with pm as (
    select ejercicio_id,
           sum(monto) as monto,
           case when bool_and(monto_uf is not null)            then sum(monto_uf)            end as monto_uf,
           case when bool_and(monto_pesos_ref_ipc is not null) then sum(monto_pesos_ref_ipc) end as monto_ipc
      from v_pago_mensual_real
     group by ejercicio_id
), x as (
    select e.id,
           -- pagado: meses con su UF + resto sin mes con la UF promedio del año
           case when e.total_pagado is null and pm.ejercicio_id is null then null
                else coalesce(pm.monto_uf, case when pm.ejercicio_id is not null then null else 0 end)
                     + (coalesce(e.total_pagado, 0) - coalesce(pm.monto, 0)) / a.uf_promedio
           end as pagado_uf,
           case when e.total_pagado is null and pm.ejercicio_id is null then null
                else coalesce(pm.monto_ipc, case when pm.ejercicio_id is not null then null else 0 end)
                     + (coalesce(e.total_pagado, 0) - coalesce(pm.monto, 0)) * r.ipc
                       / nullif(case when a.meses_ipc = 12 then a.ipc_promedio end, 0)
           end as pagado_pesos_ref_ipc,
           e.gaa        / a.uf_promedio as gaa_uf,
           e.solicitado / a.uf_promedio as solicitado_uf,
           r.uf as uf_ref
      from ejercicio e
      left join pm                    on pm.ejercicio_id = e.id
      left join v_indicador_anual a   on a.anio = e.anio
      left join v_moneda_referencia r on true
)
select v.*,
       round(x.pagado_uf, 2)                  as pagado_uf,
       round(x.pagado_uf * x.uf_ref)          as pagado_pesos_ref,
       round(x.pagado_pesos_ref_ipc)          as pagado_pesos_ref_ipc,
       round(x.gaa_uf, 2)                     as gaa_uf,
       round(x.gaa_uf * x.uf_ref)             as gaa_pesos_ref,
       round(x.solicitado_uf, 2)              as solicitado_uf,
       round(x.solicitado_uf * x.uf_ref)      as solicitado_pesos_ref
  from v_ejercicio v
  join x on x.id = v.id;

-- ---------------------------------------------------------------------
-- Resumen anual: nominal vs. moneda constante
-- ---------------------------------------------------------------------
create or replace view v_pagado_anual_real with (security_invoker = true) as
select anio, tipo_financiamiento,
       sum(total_pagado)          as pagado_nominal,
       sum(pagado_uf)             as pagado_uf,
       sum(pagado_pesos_ref)      as pagado_pesos_ref,
       sum(pagado_pesos_ref_ipc)  as pagado_pesos_ref_ipc
  from v_ejercicio_real
 group by anio, tipo_financiamiento;
