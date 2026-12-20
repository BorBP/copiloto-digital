# Catálogo de sushi y promociones

En **Catálogo**, Administración dispone de **Nuevo producto o promoción**, **Editar**, **Archivar** y **Restaurar**. Atención y Cocina consultan la carta y pueden marcar agotados/disponibles. Los permisos también se aplican en la API.

Cada producto incluye SKU único, nombre, categoría, composición, piezas por unidad y precio final en CLP. El SKU se conserva al editar para no alterar referencias. Hay categorías para rolls, handrolls, nigiri/sashimi, combos/tablas, entradas, bebidas, salsas y postres. El buscador incluye nombre, SKU y composición; los filtros permiten ver activos, promociones o archivados.

Una promoción es una unidad vendible a **precio fijo**: activar la casilla correspondiente, indicar composición y piezas, y guardar el precio final de una promoción. Se pueden fijar inicio y término opcionales, en la hora local del PC. El servidor valida la vigencia: una promoción futura aparece como Programada, una terminada como Vencida, y ninguna puede añadirse o confirmarse fuera de su período. No se aplica un porcentaje adicional al precio indicado.

La disponibilidad física del combo se administra por separado. No hay inventario por ingrediente ni cálculo automático a partir del stock de sus componentes. La descripción declara qué debe preparar cocina. El campo **Alérgenos declarados del producto** complementa la composición para el [flujo de alergias](ALERGIAS_PEDIDOS.md): se excluyen coincidencias, se solicita confirmar el pedido corregido y Atención revisa con cocina antes de aceptarlo. Las sustituciones de ingredientes requieren atención humana.

Archivar conserva el producto y los pedidos históricos, y lo retira de la carta del asistente. Para recuperarlo, seleccionar **Archivados** y pulsar **Restaurar**. No se eliminan líneas de pedidos ni se cambian importes de pedidos anteriores.

Los pedidos guardan una copia del nombre, precio, composición y piezas. Si cambia el precio o la composición antes de confirmar un borrador, el servidor pide editarlo y revisar el resumen actualizado. Cambiar la carta después de confirmar un pedido no cambia lo que cocina debe preparar para ese pedido. Dos ediciones simultáneas del mismo producto se resuelven mediante su versión; una vista antigua no sobrescribe la más reciente.

La creación desde el escritorio conserva una clave de operación para no duplicar productos si se pierde la respuesta de red. El formulario permanece al cambiar de sección y el cierre de la aplicación advierte sobre cambios sin guardar.

## Carta ficticia de demostración

La migración **010_sushi_catalog.sql** añade los campos sin borrar datos. `node scripts/demo-prepare.mjs` prepara también una carta ficticia de sushi en la base exclusiva del simulador. Para aplicarla en un perfil demo ya preparado:

```powershell
node scripts/demo-sushi-catalog.mjs
```

El comando comprueba la identidad de la base demo. Añade ocho ejemplos: tres rolls, nigiri, gyozas y promociones de 20, 30 y 50 piezas. En la primera preparación archiva los ejemplos originales de completo, sándwich y empanada que no se personalizaron. Se conservan las referencias de sus pedidos anteriores y pueden restaurarse desde Catálogo.

Repetir la preparación no restablece precios, disponibilidad, composición o productos restaurados por el administrador. Los valores iniciales son ficticios y editables: promo de 20 piezas a **11.900 CLP**, 30 piezas a **13.900 CLP** y 50 piezas a **21.900 CLP**. Los paquetes y reportes anteriores conservan sus datos como evidencia histórica.

Para probar desde el simulador:

- **«¿Qué promociones tienen?»** muestra las promociones vigentes y la composición declarada.
- **«Quiero 1 promo de 30 piezas para retiro»** prepara el pedido y pregunta por alergias antes de crear el borrador con el precio vigente del servidor.
- **«2 rolls de salmón para retiro»** identifica el roll del catálogo cuando es inequívoco.
- **«1 🍱 para retiro»** pregunta qué promoción se desea si hay varias; **«1 🍣»** consulta la variedad de sushi. Después solicita confirmar la interpretación antes de crear el borrador.

El asistente usa como máximo 100 productos activos; archivar artículos que ya no se venden mantiene la carta manejable. El perfil habitual en puerto 3001 y su catálogo no se sustituyen por la semilla del simulador.

## Validación

Tipos y build aprobados. **130 pruebas de API**, **141 comprobaciones PostgreSQL**, **11 recorridos con las dos ventanas** y las **6 pruebas del simulador** aprobados. La prueba visual crea una promoción, edita su precio y composición, la archiva/restaura, programa otra y pide la promoción vigente desde el chat. Las bases y perfiles de esos recorridos son temporales; no se usa el historial del usuario.

[Evidencia de catálogo y promociones](evidencias/catalogo-sushi.json).
