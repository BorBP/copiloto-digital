# Alergias en pedidos por conversación

El asistente pregunta por alergias o intolerancias antes de crear un nuevo borrador desde mensajes de texto. La declaración se solicita por pedido, no se asume a partir de un pedido anterior. Si el cliente ya escribió «no tengo alergias» junto a su pedido, no repite la pregunta. Un «sí» a la pregunta de alergias pide indicar el alimento; no confirma el pedido.

Ejemplo:

1. Cliente: «Quiero 1 roll de salmón y 1 roll vegetariano para retiro».
2. Copiloto pregunta si alguno de los comensales tiene alergias o intolerancias.
3. Cliente: «Soy alérgico al pescado».
4. Copiloto retira el roll de salmón, muestra los productos restantes y recalcula el total con los precios del catálogo.
5. Cliente revisa el resumen y responde «sí, confirmo». Se crea un **borrador**, sin enviarlo directamente a cocina.
6. Atención ve la alerta y debe marcar **Revisé con cocina la alergia declarada, los ingredientes y la contaminación cruzada** antes de confirmar para cocina. La alerta permanece en el tablero de cocina y en el historial del pedido.

Si todos los productos se excluyen, se solicita una nueva selección y no se crea un pedido vacío. Una promoción afectada se retira **completa**: no se sustituyen ingredientes dentro del combo ni se inventa un nuevo precio. Si el cliente rechaza la propuesta, debe indicar la corrección antes de volver a confirmarla.

## Información del local

Administración puede editar **Alérgenos declarados del producto** en Catálogo, separados con comas. Por ejemplo: `pescado, leche, gluten, soya, sésamo`. Debe revisar la receta completa, salsas y composición de cada promoción con cocina.

Las exclusiones utilizan esa ficha y coincidencias conservadoras con el nombre y la composición registrada. Se reconocen familias comunes y variantes como camarón/mariscos, salmón/pescado, queso/leche y panko/gluten. Las coincidencias sólo sirven para **retirar** productos. Una ficha vacía o una falta de coincidencia no certifica ausencia de un alérgeno. Las alergias no reconocidas también quedan registradas y requieren revisión del personal; el sistema no garantiza que los productos restantes sean aptos.

La revisión contempla el riesgo de contacto cruzado durante la preparación, además de los ingredientes registrados. [Referencia: FDA, Food Allergies](https://www.fda.gov/food/nutrition-food-labeling-and-critical-foods/food-allergies).

Las [exclusiones sencillas de ingredientes](PERSONALIZACION_PEDIDOS.md), como «sin tomate», pueden registrarse automáticamente como preferencia. Las sustituciones, extras, reclamos, instrucciones ambiguas no resueltas o intentos de cambiar las reglas mantienen la derivación al personal. La declaración de alergia no puede borrarse editando las observaciones del pedido. Incluso con la casilla de revisión marcada, el servidor bloquea la confirmación si un producto actual coincide con la alergia declarada.

## Instalación y alcance

Aplicar la migración aditiva **011_order_allergies.sql**, compilar y reiniciar API y escritorio. En la demostración: `node scripts/demo-prepare.mjs`, reiniciar `node scripts/demo-start.mjs` y abrir `02-Abrir-Copiloto.cmd`. Los pedidos y mensajes anteriores se conservan; no se inventan declaraciones para pedidos históricos.

El flujo de preguntas corresponde a pedidos conversacionales. Los pedidos estructurados ya originados en Uber Eats o PedidosYa conservan su circuito de revisión externo; esta función no agrega formularios a esas plataformas. Los pedidos manuales de Atención mantienen su formulario existente.

La regresión usa bases y perfiles temporales, sin contactar proveedores reales ni modificar el historial demo. Incluye declaración negativa, exclusión de productos/promociones, pedido vacío, conservación tras reinicio, reintentos, cambios de catálogo y bloqueo de confirmación sin revisión. [Evidencia](evidencias/alergias-pedidos.json).
