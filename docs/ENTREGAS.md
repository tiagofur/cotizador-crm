# Entregas parciales de un pedido

Saber **qué se entregó y qué falta** de un pedido, sin reescribirlo y sin mezclar entrega con pago, producción, instalación o garantía. Issue #22.

## Qué hay
- Cada pedido tiene sus **entregas**: una o varias, totales o parciales, con fecha real, quién recibe, modalidad (recogida en taller o domicilio con su dirección), observaciones y, en muebles, si la entrega incluyó instalación.
- El pedido muestra, por línea, **pedido / entregado / pendiente**, y un estado de entrega derivado: *Sin entregas*, *Entrega parcial* o *Entregado completo*.
- Cada entrega tiene su **documento PDF** (constancia de entrega): pedido y revisión, receptor, lo entregado en ese documento y lo pendiente del pedido a la fecha. **No lleva precios ni costos.**
- Se ve y se registra en el detalle del pedido (panel «Entregas»).

## Qué es una «línea» y cómo se cuentan las cantidades
Las cantidades son **piezas enteras** de una línea del pedido:

| Pedido | Una línea es… | Cantidad pedida |
|---|---|---|
| Muebles | un mueble (si el mismo mueble aparece en varias partidas, se suman) | las unidades del mueble |
| Maquila con despiece | una pieza (nombre + medidas + material) | la cantidad de esa pieza |
| Maquila solo por tableros | un material | los tableros completos |

Una pieza con cantidad mayor a uno se entrega por unidades: pedir 4 puertas y entregar 3 deja 1 pendiente.

**La clave de la línea no es el id de la partida**, porque revisar el pedido vuelve a crear las partidas. Se arma con lo que identifica a la línea (mueble; o nombre, medidas y material de la pieza; o material del tablero), así lo ya entregado sobrevive a una revisión. Consecuencias, a propósito visibles:
- Si al revisar el pedido **sube** la cantidad, lo nuevo queda pendiente.
- Si **baja** por debajo de lo ya entregado, la línea muestra un **excedente** (no se oculta ni se corrige solo).
- Si una línea **cambia o se quita** (otro mueble, otras medidas), lo entregado de la línea vieja se reporta aparte como «ya no está en el pedido».

## Estado y pendientes: derivados, no guardados
- `pendiente = pedido − entregado` por línea, nunca menor a cero. El estado se calcula con las cantidades reales cada vez; no hay un campo «estado de entrega» que pueda desincronizarse.
- *Entregado completo* exige que **todas** las líneas estén cubiertas: lo entregado de más en una línea no compensa lo que falta en otra.
- El estado del pedido (En producción, Entregada…) **sigue siendo manual**: entregar no lo cambia, y tampoco toca el total, el saldo ni los cobros.

## Reglas de integridad
- **Sin sobreentrega:** una línea no puede entregarse por más de lo pendiente. Se valida contra las cantidades de ese momento dentro de una transacción, así que tres entregas simultáneas de la última pieza dejan pasar solo una.
- **Sin duplicados por reintento:** el alta acepta una `idempotencyKey`; repetirla devuelve la entrega ya registrada (200), y usarla en otro pedido da 409.
- **Nada confirmado se borra ni se edita.** Para corregir, un **ajuste**: apunta a la entrega, la **anula completa** (sus piezas vuelven a quedar pendientes) y exige motivo. Una entrega se ajusta una sola vez; un ajuste no se vuelve a ajustar. Para corregir, se ajusta y se registra la entrega correcta.
- Solo un **pedido** recibe entregas. Uno **cancelado** ya no recibe entregas nuevas, pero admite ajustes (devolución).
- Un pedido **con entregas no se borra** (409): se cancela.
- La fecha de la entrega es un día calendario, no futuro, guardado a mediodía UTC para que no cambie de día por zona horaria.

## Cocina y maquila
- **Muebles:** entrega a domicilio con **dirección propia de esa entrega** y, si se marca, instalación. La instalación es un dato que se registra: el sistema no la deduce ni verifica que haya sido contratada.
- **Maquila:** recogida en taller por omisión, sin dirección ni envío impuestos; no lleva instalación (se rechaza).
- Un faltante o trabajo pendiente **no** se etiqueta como garantía: un pendiente es solo un pendiente. Las garantías e incidencias son otro módulo (#23).

## API
Roles ADMIN y TIENDA.

| Método | Ruta | Qué hace |
|---|---|---|
| GET | `/api/quotations/[id]/deliveries` | Entregas (más recientes primero, con la marca `adjusted`) y pendientes por línea |
| POST | `/api/quotations/[id]/deliveries` | Registra una entrega: `{ lines: [{ key, qty }], receiverName, mode, address?, installation?, notes?, deliveredAt?, idempotencyKey? }` |
| POST | `/api/quotations/[id]/deliveries/[deliveryId]/adjust` | Ajusta una entrega: `{ reason, deliveredAt? }` |
| GET | `/api/quotations/[id]/deliveries/[deliveryId]/pdf` | Documento de entrega (o de ajuste) |

## Qué NO incluye
- Evidencia fotográfica o adjuntos (la issue los manda a #18).
- Logística de rutas, transportistas o inventario industrial.
- Entrega a un pedido que aún no es pedido (cotización).
- Entregas desde el portal de distribuidores.

## Pruebas
`scripts/e2e-entregas.ts` (corre en el CI): cálculo de pendientes, validaciones, parcial y total, sobreentrega, que entregar no toca lo financiero, ajustes, reintentos y carreras, revisión del pedido, maquila con piezas de cantidad mayor a uno, documentos PDF, cancelación y borrado.
