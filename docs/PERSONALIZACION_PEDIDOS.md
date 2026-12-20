# Pedidos sin ingredientes

El asistente registra exclusiones sencillas como observaciones de cada producto, responde automáticamente y pide confirmar el resumen antes de crear el borrador. Se conserva el precio del catálogo; quitar un ingrediente no inventa un descuento.

Ejemplos para productos que estén activos y disponibles en la carta:

- «Quiero un completo sin tomate para retiro».
- «Quiero 2 completos sin tomate y sin mayo y 1 handroll de pollo sin queso crema para retiro».
- «Quiero 1 roll de salmón sin queso crema para retiro».
- Durante un pedido pendiente de un solo producto: «sin cebolla» o «no le pongas tomate».

También admite formas como «quítale el tomate», «sin palta», «sin pepino» y «sin sésamo». Si existen varios productos y el cliente sólo escribe «sin tomate», pregunta a cuál aplicar la indicación. El cliente responde con el nombre de la carta; no necesita repetir la cantidad. Una modificación posterior conserva las cantidades, la dirección y las indicaciones pendientes.

El flujo habitual es: pedido con exclusión → pregunta de alergias → declaración del cliente → resumen con indicaciones → «sí, confirmo» → borrador. Atención confirma para cocina mediante su acción habitual. La línea del pedido y el tablero de cocina muestran, por ejemplo, **Sin tomate**. La confirmación y los reintentos no crean pedidos duplicados.

## Alergias y límites

Una preferencia como «sin tomate» conserva el producto con una indicación para cocina. Si el cliente declara una alergia al tomate, se aplica el [flujo de alergias](ALERGIAS_PEDIDOS.md): se retira el producto que coincida y se requiere revisar ingredientes y contaminación cruzada. Registrar una exclusión no acredita que el plato sea apto para una alergia.

Las exclusiones cubren una lista acotada de ingredientes habituales; no prometen cambios de receta ni permiten solicitar extras a un precio inventado. Sustituciones, extras, cambios después de crear el pedido o indicaciones sobre sólo algunas unidades de una misma línea que no puedan representarse con claridad requieren intervención del personal. No se promete que cocina pueda preparar cualquier modificación.

«Completo» se resuelve automáticamente cuando existe una sola variedad de completo en la carta. Si el producto está archivado, agotado o no pertenece a la carta, no se agrega. El catálogo demo actual se enfoca en sushi: para probar un completo, Administración puede restaurarlo y marcarlo disponible desde Catálogo; las pruebas aisladas no cambian la carta del usuario.

Si una conversación quedó en modo humano por una prueba anterior, usar **Reactivar conversación** y volver a enviar el pedido si el asistente lo solicita. La actualización conserva los modos de atención y no reactiva conversaciones de forma global.

No requiere una migración adicional a la 011. Compilar y reiniciar la API activa el cambio; las observaciones ya se muestran en el escritorio existente. [Evidencia de prueba](evidencias/pedidos-sin-ingredientes.json).
