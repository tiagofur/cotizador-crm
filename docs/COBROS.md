# Cobros de pedidos

Registro de anticipos y abonos por pedido, con saldo y reversas. Issue #21 (primera versión).

## Qué hay
- Un **cobro** (`Payment`, `kind = COBRO`): importe, medio (efectivo, transferencia o tarjeta), fecha real del movimiento, referencia y nota opcionales, y quién lo capturó.
- Una **reversa** (`kind = REVERSA`): corrige un cobro. Tiene el mismo importe y medio que el original, apunta a él (`reversesId`) y **exige motivo**.
- Solo un **pedido** (documento con código `PED-…`) recibe cobros. Una cotización no.

## Cómo se calcula el saldo
Lo implementa `summarizePayments` en `src/lib/payments.ts`, el mismo cálculo para el servidor y la pantalla.

```
cobrado = Σ importes de COBRO − Σ importes de REVERSA
diferencia = total vendido − cobrado        (todo redondeado a centavos)
```

| Condición | Estado | Pendiente | Saldo a favor |
|---|---|---|---|
| cobrado ≤ 0 | Sin cobros | total | 0 |
| diferencia > 0 | Cobro parcial | diferencia | 0 |
| diferencia = 0 | Pagado | 0 | 0 |
| diferencia < 0 | Saldo a favor | 0 | −diferencia |

- El **total vendido** es el total con IVA vigente del pedido. Registrar un cobro **no lo modifica**.
- Un **sobrepago se permite** y se muestra como saldo a favor. No se oculta ni se corta en cero.
- Si el pedido se edita (revisión) y su total cambia, los cobros se conservan y el saldo se recalcula con el total nuevo.
- El estado de cobro es **independiente** del estado de producción: un pedido puede estar pagado y sin fabricar, o entregado con saldo.

## Reglas de integridad
- **Nada confirmado se borra ni se edita.** Un cobro se corrige con una reversa enlazada. No existe DELETE de cobros.
- Un cobro se revierte **una sola vez** (`reversesId` es único). Dos reversas simultáneas: una procede, la otra recibe 409. Una reversa no se revierte; si hace falta, se registra un cobro nuevo.
- **Reintentos:** el alta acepta `idempotencyKey`. Reenviar la misma clave devuelve el cobro ya registrado (`replay: true`) y no duplica. La misma clave en otro pedido da 409. La pantalla genera una clave por intento de alta.
- Un pedido **cancelado** ya no recibe cobros nuevos, pero sus cobros sí se pueden revertir (devolución).
- Un pedido **con cobros no se borra** (409): se cancela.
- Validación de entrada: importe mayor a cero, hasta 10,000,000 y con dos decimales; medio de la lista; fecha no futura; referencia hasta 120 caracteres; nota y motivo hasta 300.

## API
Roles ADMIN y TIENDA.

| Método | Ruta | Qué hace |
|---|---|---|
| GET | `/api/quotations/[id]/payments` | Movimientos (más recientes primero, con la marca `reversed`) y saldo |
| POST | `/api/quotations/[id]/payments` | Registra un cobro: `{ amount, method, paidAt?, reference?, note?, idempotencyKey? }` |
| POST | `/api/quotations/[id]/payments/[paymentId]/reverse` | Revierte un cobro: `{ reason, paidAt? }` (la fecha de la reversa; por omisión, ahora) |
| GET | `/api/quotations/[id]/dues` | Vencimientos de pago del pedido con su estado calculado |
| POST | `/api/quotations/[id]/dues` | Agrega un vencimiento: `{ dueDate: 'aaaa-mm-dd', amount, note? }` |
| PUT / DELETE | `/api/quotations/[id]/dues/[dueId]` | Corrige o quita un vencimiento |
| GET | `/api/payments/overdue` | Pedidos con importe vencido (excluye cancelados) |
| GET | `/api/payments/report` | Reporte por periodo y cliente: `?from=aaaa-mm-dd&to=aaaa-mm-dd&clientId=…`; con `&format=xlsx` descarga el Excel |

## Reporte de cobros (pestaña «Cobros»)
- **Fecha real:** cada movimiento cuenta en la fecha en que ocurrió. Una reversa resta **en su propia fecha**, no en la del cobro original: un cobro de marzo revertido en abril suma a marzo y resta en abril.
- **Periodo:** `from` y `to` son días completos, ambos inclusive. Sin filtros trae todo el historial.
- **Qué muestra:** cobrado, revertido y neto (cobrado − revertido) en total, por medio de pago y por cliente, más la lista de movimientos.
- **Excel:** hoja RESUMEN (totales, por medio, por cliente) y hoja MOVIMIENTOS (una fila por movimiento; las reversas van en negativo, así la columna Importe suma el neto).
- **No es un saldo:** el reporte dice cuánto entró en el periodo, no cuánto debe cada cliente (eso es el saldo de cada pedido, arriba).

## Vencimientos de pago
Las fechas en que el cliente se comprometió a pagar: cada vencimiento es **una parte del total con su fecha límite**.
- **Es un plan, no dinero movido:** a diferencia de un cobro, un vencimiento se puede editar o quitar. No toca el total vendido ni el saldo.
- **Estado calculado, no guardado:** lo cobrado neto (cobros − reversas) se reparte **del vencimiento más antiguo al más nuevo**. Cada uno queda *Cubierto*, *Parcial* (cubierto en parte y aún no vence), *Pendiente* o *Vencido* (su día ya pasó sin cubrirse; el día límite mismo todavía no cuenta como vencido). Una reversa devuelve el vencimiento a vencido si lo cobrado ya no alcanza. Un sobrepago no cubre de más: el excedente es saldo a favor.
- **Límites:** solo un pedido los tiene; la suma programada no puede pasar del total del pedido (puede quedar menos: lo no programado no tiene fecha); hasta 24 por pedido; un pedido cancelado no admite vencimientos nuevos ni cambios y sale de la lista de vencidos.
- **Pantalla:** sección «Vencimientos de pago» en el panel de cobros del pedido, y tabla «Pagos vencidos» al inicio de la pestaña Cobros (atraso en días e importe vencido, del más atrasado al menos).
- **No inventa condiciones:** no hay anticipo obligatorio, plazos por defecto ni recargos por atraso; solo se registran las fechas que se acuerdan.

## Qué NO incluye todavía
- Comprobantes adjuntos (la issue los manda a #18).
- Facturación fiscal, contabilidad ni integración bancaria.
- Anticipo obligatorio, crédito o retención: no se inventa ninguna condición; se agregan cuando el propietario las defina.
- Cobros en el portal de distribuidores (los proyectos de distribuidor sí aceptan cobros desde la tienda una vez son pedido).

## Pruebas
`scripts/e2e-pagos.ts` (corre en el CI): validaciones, anticipo y abonos, sobrepago, reintentos y carreras, reversas, revisión del pedido, cancelación y borrado.

`scripts/e2e-vencimientos.ts` (corre en el CI): reparto y estados, reversas, suma máxima, edición y baja, lista de vencidos, cancelación y tope de 24.

`scripts/e2e-reporte-cobros.ts` (corre en el CI): permisos, validaciones, totales por periodo con una reversa en otro mes, por medio y por cliente, filtros, límites del día y Excel.
