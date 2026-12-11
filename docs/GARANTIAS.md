# Garantías e incidencias posventa

Resolver un caso desde **lo que se aceptó y se entregó**, no desde notas sueltas ni desde el catálogo de hoy. Issue #23.

## Principio: el sistema no inventa política
Ni la duración de una garantía, ni su tolerancia, ni sus exclusiones están definidas por el propietario (ver [decisiones pendientes](DECISIONES_PENDIENTES.md), G-01 a G-03). Por eso:
- **Sin política confirmada, la cobertura queda «pendiente de configurar».** El sistema no promete ni calcula vigencia; el caso se abre y se resuelve a mano.
- **Con política, el sistema solo informa** (dentro o fuera del plazo configurado). Estar fuera de plazo no cierra ni rechaza un caso.
- **La responsabilidad y la resolución las decide una persona.** No hay regla automática de culpa.
- No es asesoramiento legal.

## Política de cobertura (versionada)
- Una por tipo de trabajo: **Cocinas** y **Maquila**. Solo un **administrador** la define.
- Campos: qué cubre, con qué evento empieza (la entrega u otro, descrito en las condiciones), plazo en días (**puede quedar sin definir**), condiciones, exclusiones y **quién o qué lo confirmó** (obligatorio).
- Cada cambio crea una **versión nueva**; la anterior queda intacta. Un caso conserva la versión vigente **al abrirse**: cambiar la política después no reescribe casos ya abiertos.
- Lectura de cobertura de un caso: `PENDIENTE` (sin política), `SIN_PLAZO`, `INICIO_NO_CALCULABLE` (parte de algo que no es la entrega), `EN_PLAZO` o `FUERA_DE_PLAZO`. El último día del plazo todavía cuenta como dentro.

## El caso
Parte de **una entrega real**: pedido, revisión aceptada, pieza o mueble, entrega de origen, cantidad afectada, problema, fecha en que se detectó, medida reportada por el cliente, diagnóstico, responsabilidad, programación y resolución.
- **Lo acordado se copia al abrir** (la etiqueta de la pieza con sus medidas y la revisión). Revisar el pedido o cambiar el catálogo después no cambia lo que se prometió ni lo reportado.
- **Folio** por pedido: `PED-…-P1`, `P2`…
- **Estados:** Abierto → Programado → Resuelto. Reabrir exige motivo y devuelve el caso a Abierto.
- **Resoluciones:** reposición sin costo, reparación, sin acción, o trabajo cobrable.
- **Historial:** cada decisión y corrección es un evento (apertura, diagnóstico, programación, evidencia, resolución, reapertura). Nada se borra ni se edita.
- **Evidencia:** referencias (nombre o enlace) y descripciones por tipo (foto, medida, documento, nota). Los **archivos adjuntos** llegan con #18; este modelo no se rehace para recibirlos. Se agrega siempre, también con el caso resuelto.

## Faltante previo, ajuste pendiente y posventa son cosas distintas
| Situación | Dónde se resuelve |
|---|---|
| La pieza aún no se entregó | **Entregas** (pendiente del pedido). El caso se rechaza: «faltante previo a la entrega». |
| La entrega se registró mal y fue ajustada | **Entregas** (ajuste). Una entrega ajustada o un ajuste no pueden ser origen de un caso. |
| Se entregó y hay un problema después | **Posventa** (caso). |

Una entrega de la que parte un caso **no se puede ajustar** mientras el caso exista. Un pedido con entregas no se borra.

## Reposición: trabajo correctivo, no una segunda venta (T38)
Resolver con **reposición** o **reparación** crea un **trabajo correctivo** enlazado al caso, con piezas y un **costo interno** opcional. **No** crea pedido, anticipo ni cobro, **no** suma cantidades vendidas y **no** cambia lo entregado ni el total del pedido.
- Si se reabre el caso, el trabajo anterior se **anula** (queda el registro con su motivo) y deja de contar en el costo vigente: no se cuenta dos veces.
- **Un trabajo cobrable** no crea nada: queda anotado que requiere una **oferta explícita** aparte.
- Con la cobertura sin definir, la reposición es una decisión manual y así queda en el historial.

## Dónde se ve
- **Detalle del pedido → Posventa:** sus casos y el alta de uno nuevo (entrega de origen, pieza, cantidad, problema).
- **Pestaña Posventa:** la política de cada tipo (con su estado) y la lista de casos de todos los pedidos, con filtro por estado y búsqueda por cliente, pedido, pieza o problema.

## API
| Ruta | Qué hace |
|---|---|
| `GET /api/warranty-policies` | Política vigente e historial por tipo |
| `POST /api/warranty-policies` | Nueva versión (solo ADMIN) |
| `GET/POST /api/quotations/:id/cases` | Casos del pedido; abrir uno (con `idempotencyKey`) |
| `GET/PATCH /api/quotations/:id/cases/:caseId` | Leer; acción `update`, `schedule`, `evidence`, `resolve`, `reopen` |
| `GET /api/cases` | Lista general (`status`, `q`, `clientId`, `quotationId`) |

Las escrituras que revisan antes de escribir van en fila por pedido o por caso y con reintento ante un choque pasajero de la base, igual que entregas y vencimientos. Un reintento de la apertura con la misma clave no duplica el caso.

## Qué NO incluye
- Archivos adjuntos o fotos subidas (#18) y su restauración como respaldo privado: hoy solo hay referencias.
- Política real de cocinas o de maquila: la define el propietario (G-01 a G-03); mientras tanto queda pendiente.
- Una oferta o venta por trabajo cobrable: se anota que hace falta, no se genera.
- Casos desde el portal de distribuidores.

## Pruebas
`scripts/e2e-garantias.ts` (127 verificaciones, entra al CI): validaciones, política versionada y pendiente, apertura solo desde entregas reales, faltante previo y ajuste, copia de lo acordado frente a revisar el pedido, historial, programar, resolver y reabrir, reposición sin venta ni doble conteo, reintentos y carreras, y consultas por pedido, cliente y estado.
