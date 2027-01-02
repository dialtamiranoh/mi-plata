# Mi plata

App web personal para salir de deudas sin generar deuda nueva, sabiendo en todo momento:

- cuánta plata propia hay (no prestada),
- cuánto se debe en cada tarjeta y en la línea de crédito,
- si el plan de pago de deudas va a tiempo o cuánto se atrasa la fecha meta con los desvíos,
- en qué categorías se está desviando el gasto del plan del mes.

> Este README es la versión pública de los requisitos. Los datos personales (planilla, nombres, tarjetas, montos) no están en el repo.

## Arquitectura

| Pieza | Dónde vive | Qué hace |
|---|---|---|
| Planilla de Google Sheets | Google Drive (ID en el secret `SPREADSHEET_ID`) | Fuente de verdad: movimientos, plan, saldos, cálculos |
| Apps Script | `apps-script/` en este repo | Lee Gmail cada 1 minuto, carga movimientos, expone la API JSON |
| App web | `index.html`, publicado con GitHub Pages | Interfaz en el iPhone (ícono en la pantalla de inicio) |

### Apps Script

- `Codigo.gs`: lógica, sin datos personales. `Config.gs` (no versionado, ver `Config.example.gs`): solo `SPREADSHEET_ID`. `appsscript.json`: manifiesto.
- Los demás datos personales viven en la hoja **Config** de la planilla y se leen en cada ejecución: nombre de la pareja, medios de pago, rango del arriendo, monto del internet y **todas las reglas de categoría** (patrón | categoría, en orden: gana la primera que calce). Las reglas del código son solo respaldo si esa hoja está vacía.
- **Publicación automática**: al hacer push a `main` con cambios en `apps-script/`, la Action "Publicar Apps Script" arma `Config.gs` y `.clasp.json` desde los secrets, hace `clasp push` (clasp 2.4.2) y `clasp deploy --deploymentId`. Actualiza la **misma** implementación: la URL `/exec` y la clave no cambian.
- Secrets: `CLASPRC_JSON` (login de clasp), `SCRIPT_ID`, `DEPLOYMENT_ID`, `SPREADSHEET_ID`.
- El trigger de cada minuto usa el código guardado; la app web usa la versión implementada.

## Datos de entrada

**Automáticos (correo, cada 1 minuto)**: compras con débito y tarjeta de crédito, giros, transferencias hechas y recibidas, pagos de línea y tarjetas, cuotas de créditos, pagos de comercios, compras con CMR en falabella.com y Mercado Pago. Cada movimiento guarda el ID del correo para no duplicar.

**Se registran en la app**: sueldo (como Ingreso; entra a la cuenta como transferencia recibida), compras con CMR en tienda física, efectivo. Las compras en dólares llegan sin monto en pesos.

**Saldos del banco** (pestaña Saldos): cuenta corriente, línea usada, tarjeta nacional e internacional (US$), CMR. Se anotan después de pagar una tarjeta o cuando llega el sueldo.

## Reglas de negocio

- **Plata propia** = cuenta corriente − compras con tarjeta desde la última anotación de saldos. Negativo = deuda nueva.
- **Crédito disponible** (línea + cupos) es plata prestada: se muestra aparte, nunca como saldo.
- **Por pagar por producto** = lo anotado + compras con ese medio − pagos a ese producto.
- **Semáforo**: rojo si hay deuda nueva o la plata propia es ≤ 0; ámbar si el gasto va más rápido que el ritmo del mes (5% de tolerancia); verde si va dentro del plan.
- **Ciclo** = mes del sueldo. El sueldo llega el último día hábil del mes, sin contar sábados, domingos ni los feriados bancarios de la hoja Config (columna F; el 31 de diciembre no abren los bancos). Un movimiento desde el día del sueldo en adelante pertenece al ciclo del mes siguiente. El ciclo dura desde un día de sueldo hasta el día antes del próximo.
- **Pagos adelantados**: un gasto fijo pagado en los últimos 5 días del ciclo, cuando ese mes ya tiene un pago parecido, pasa solo al mes siguiente. El mes de cualquier movimiento se puede cambiar a mano en su detalle.

### Control diario y seguimiento

- **Límite de hoy** = lo que queda del presupuesto variable del mes repartido en los días que faltan. Si te pasas, la diferencia es lo que hay que poner o generar ese día; un ingreso registrado ese día lo compensa. Si no, se descuenta de los días siguientes.
- **Alertas por correo** al llegar un movimiento: límite del día superado, categoría sobre su presupuesto, compra con tarjeta sin plata propia.
- **Aviso diario** con el límite del día y pagos por vencer, y **resumen semanal** con el gasto de la semana, el mes, la deuda y la meta.
- **Pagos del plan**: lo que el plan pide pagar a cada deuda en el mes contra lo pagado, con vencimiento.
- **Estados de cuenta** (hoja "Estados de cuenta", la crea el script; se anotan en Saldos): monto facturado, pago mínimo y fecha de pago de la CMR, la Visa nacional y la Visa internacional (en US$). Valen para el ciclo si vencen dentro de los 45 días desde el día del sueldo. Con ellos, cada pago del plan pide el mayor entre el plan y el mínimo del banco, y vence en la fecha real del estado. La Visa internacional se pide completa (US$ × $950) y se descuenta del pago de Visa del plan, que cubre ambas. Los avisos dicen cuando el mínimo supera al plan. API `estado`: deuda (CMR, Visa, Visa USD), facturado, minimo, vence (yyyy-MM-dd).
- Horas, días de pago y qué avisos se envían se configuran en la hoja Config.

### Plan de deudas

- Método avalancha: primero la deuda con mayor tasa, respetando el pago mínimo de la tarjeta y pagando siempre el interés de la línea.
- Disponible para deudas = sueldo − gastos de vida − cuotas fijas.
- **Proyección "si sigues así"**: la misma simulación, partiendo de la deuda real de hoy y con el gasto de vida real del mes. Muestra cuántos meses se atrasa (o adelanta) la fecha meta.

### Categorías

**Fijas** (filas de Resumen Mes A8:A24, más Ingreso; su presupuesto sale de Plan 2027 o se escribe en Resumen Mes columna C):

| Categoría | Qué es | Lógica en el sistema |
|---|---|---|
| Vivienda | Arriendo | Transferencia a la pareja entre arriendo_min y arriendo_max |
| Servicios Basicos | Internet, luz, agua, gas de la casa | Transferencia por el monto de `internet`; reglas ENEL, Aguas Andinas, Metrogas, etc. |
| Alimentacion | Feria, verduras y almacén (no supermercados) | Solo reglas |
| Delivery | Pedidos de comida por app | Solo reglas |
| Restaurant | Salidas a comer en locales | Solo reglas |
| Bodega, Transporte, Farmacia, Salud, Teléfono, Suscripcion, Peluquería | Lo que dice su nombre | Solo reglas |
| Ajuste compartido | Transferencia que salda las bolsas (presupuesto: "Ajuste con la pareja" del plan) | Salda las bolsas; lo recibido resta. Fila propia en Resumen Mes |
| Deuda | Pagos a tarjetas, Línea y consumo | Reconoce los pagos del plan; no es gasto de vida |
| Ingreso | Plata recibida | Compensa el límite diario; no es gasto |
| Efectivo | Giros en cajero | Asignada sola a los giros |
| Discrecional | Gastos no planificados sin categoría específica | Presupuesto propio; efectivo registrado sin categoría y transferencias menores a $1.000 caen aquí |

- **Tope del plan y presupuestos**: todas las categorías de gasto de vida tienen presupuesto propio y entran en el plan. El tope es el gasto de vida del plan (Plan 2027 B5, hoy $1.093.599), lo que permite salir de deudas a tiempo: pagar la deuda y las cuotas es la prioridad. Resumen Mes B34 (tope), B35 (asignado: filas de gasto de vida más propias de tipo Gasto del mes) y B36 (sin asignar). Subir un presupuesto, fijo o propio, solo se puede hasta lo que queda sin asignar; si no cabe, hay que bajar otro primero (la API responde el error). Discrecional es una categoría más, para gastos no planificados sin categoría específica, con presupuesto propio (ya no es el resto).
- Los presupuestos se editan en la app desde "Dónde te desvías" (tocar la categoría) o en Saldos, sección Categorías (API `editarCategoria` con `plan`). En las fijas el monto queda en Resumen Mes columna C (reemplaza la fórmula). El de Deuda lo calcula el plan y no se edita.
- Una categoría con presupuesto 0 y gastos dice "sin presupuesto" en la app.
- Las 7 con lógica (Vivienda, Servicios Basicos, Deuda, Ajuste compartido, Efectivo, Ingreso, Discrecional) no se renombran desde la app (`CON_LOGICA` en el código). El resto de las fijas se renombra de verdad: cambia en toda la planilla y el nombre anterior desaparece. No hay tabla de nombres ni categorías proxy.
- Lo que ninguna regla reconoce queda "Sin categoría", se pinta naranjo en Movimientos, llega un correo de aviso y aparece en "Para revisar" de la pestaña Movimientos.
- Una corrección manual de categoría nunca se sobrescribe.

**Propias** (hoja Config, columnas H nombre, I presupuesto mensual, puede ser fórmula, y J tipo): se crean desde cualquier selector de categoría con "+ Nueva categoría" (API `categoria`: nombre, plan, tipo `gasto` o `cuota`) y se editan en Saldos, sección Categorías (API `editarCategoria`). Aparecen como una categoría más en "Dónde te desvías" y suman en el TOTAL de Resumen Mes.
- **Gasto del mes**: se reparte parejo en el ciclo, cuenta en el límite diario y en las alertas; su presupuesto cuenta dentro del tope del plan.
- **Cuota o deuda**: se espera el día 1 del ciclo, no es gasto de vida, no cuenta en el límite diario y no se comparte.
- Renombrar una propia cambia su nombre en Config, movimientos, reglas, bolsas y fórmulas. Si el presupuesto no se toca, una fórmula se conserva.

### Cuentas compartidas con la pareja

- Dos bolsas en la hoja **Compartidos**: **"Pagué yo"** (ella me debe su parte) y **"Pagó ella"** (yo le debo mi parte). Cada gasto guarda el monto total y el % que le corresponde a la otra persona (50% por defecto).
- **Transferencia = lo que le debo − lo que me debe.** Si es negativo, ella me debe.
- **Compartir es una marca, no una categoría**: cualquier gasto, con su categoría real, se comparte desde el detalle del movimiento (interruptor "Compartir este gasto") o al registrarlo (interruptor "Compartir con" y el %). La bolsa guarda la categoría del movimiento y la actualiza si se recategoriza. No hay sincronización automática por categoría.
- Al registrar, el interruptor "Compartir con" y el %; al compartir un movimiento se puede indicar el **monto a dividir** cuando parte del gasto es solo mío. El movimiento nunca se duplica.
- **Ajuste compartido automático**: si llega una transferencia por el monto calculado (tolerancia $10), queda como "Ajuste compartido" y las bolsas se saldan solas. También hay un botón para saldar a mano.

## API (Apps Script)

- `GET ?k=CLAVE` → resumen: valores del widget, gastos sin categoría, plan vs real, curvas de deuda, cuentas compartidas.
- `POST {k, accion, ...}` con `Content-Type: text/plain`:
  - `agregar`: monto, desc, medio, categoria (opcional), compartir y pct.
  - `categorizar`: fila, desc, categoria (cualquier movimiento).
  - `saldos`: cuenta, linea, visa, visaUsd, cmr.
  - `compartir`: mov, pct, base (opcional). `descompartir`: id o mov. `gastoPareja`: monto, desc, categoria, pct. `saldar`.
- Sin la clave correcta no lee ni escribe nada. La clave vive en las propiedades del script y en el teléfono, nunca en el repo.

## App (`index.html`)

Diseño según las Human Interface Guidelines de Apple: títulos grandes que se reducen al hacer scroll, listas agrupadas, controles segmentados, hojas modales y alertas del sistema.

1. **Inicio**: hoy puedes gastar (o cuánto compensar, con una hoja para registrar el ingreso), plata propia, ¿puedo comprarlo?, pagos del plan, por pagar, plan para salir de deudas, gasto vs presupuesto y dónde te desvías.
2. **Registrar**: monto, descripción, categoría, medio; interruptor Compartir y el %.
3. **Movimientos**: buscador, filtro Hoy, Semana, Mes o Todo, dudosos arriba; deslizar una fila para compartir o cambiar la categoría; tocarla abre el detalle.
4. **Detalle**: categoría y mes del presupuesto editables, compartir con la pareja (monto a dividir y %), link al correo.
5. **Pareja**: quién debe a quién, las dos bolsas, agregar un gasto de ella y saldar con confirmación.
6. **Saldos**: estimado según los correos y corrección con el banco.

Reglas técnicas: un solo archivo, sin dependencias externas; estilo iOS (claro y oscuro) con tokens semánticos (surface, ink, accent, ok, warn, bad, escala de espacio de 4 px y radios) definidos en un sistema de diseño propio; verde, ámbar y rojo solo hablan del estado de la plata; al cambiar la app se sube `VERSION` y el ícono se actualiza solo; la conexión (URL + clave) se guarda solo en el teléfono.

## Planilla: hojas

| Hoja | Uso |
|---|---|
| Movimientos | Una fila por movimiento |
| Resumen Mes | Gasto vs presupuesto por categoría, plata real, simulador |
| Plan | Parámetros y simulación del plan de deudas |
| Supuestos | Presupuestos por categoría |
| Calendario | Día del ciclo en que cae cada gasto del plan |
| Widget | Valores que leen la app y el widget |
| Historial | Foto diaria de la deuda |
| Compartidos | Bolsas de gastos compartidos |
| Config | Datos personales y reglas de categoría que lee el script |

## Backlog

- [ ] Costo de cada compra en días de atraso de la salida de deudas.
- [ ] Recordatorio de anotar saldos el día del sueldo.
- [ ] Botón "Llegó el sueldo".
- [ ] Compras en dólares convertidas con el dólar del día.
- [ ] Arriendo recalculado con la UF del mes.
- [ ] Cierre mensual automático por correo.
- [ ] Borrar un duplicado o corregir el monto desde la app.
- [ ] Funcionar sin conexión con los últimos datos.
- [ ] Revisión de suscripciones.
