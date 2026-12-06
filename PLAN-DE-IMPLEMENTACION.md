# PluginSkills · Plan de implementación

**Estado inicial, 6 de diciembre de 2026.** El proyecto parte de la documentación. Todas las etapas están pendientes. La [especificación](SPEC.md) define el comportamiento que debe comprobarse y la [propuesta de solución](PROPUESTA-DE-SOLUCION.md) explica las decisiones de diseño.

El primer hito es que una persona pueda guardar una referencia a su prototipo local, encontrarlo desde dos carpetas de favoritas e instalarlo o retirarlo del proyecto abierto. **Guardar** escribe en la biblioteca personal. **Instalar** es la acción que publica una copia en una ruta de descubrimiento del agente. El segundo hito completa la v1 con creación local de borradores e importación desde GitHub.

## Secuencia

| Etapa | Depende de | Entrega observable |
| --- | --- | --- |
| 1. Extensión y entorno de prueba | Punto de partida | VS Code abre los dos árboles, incluso sin proyecto. |
| 2. Biblioteca de referencias | 1 | Una skill local se encuentra y edita desde varias categorías. |
| 3. Instalación por proyecto | 2 | Una acción explícita instala una copia completa en la raíz elegida. |
| 4. Retirada y cierre del prototipo | 3 | Se retira una instalación sin perder el original ni los cambios del usuario. |
| 5. Borradores propios | 4 | Se crea, retoma e instala una skill sin repositorio ni conexión. |
| 6. Importación de GitHub | 4 | Una skill importada puede instalarse después sin conexión. |
| 7. Validación de la v1 | 5 y 6 | Se verifican los criterios de producto desde una instalación limpia. |

### 1. Preparar la extensión y el entorno de prueba

- Crear el proyecto TypeScript de extensión para VS Code de escritorio, con manifiesto, compilación y arranque en una ventana de desarrollo. Registrar un contenedor lateral con **Mi biblioteca** y **En este proyecto**.
- Preparar un perfil de prueba, dos proyectos temporales A y B y una carpeta de prototipo fuera de sus rutas de descubrimiento. Incluir un `SKILL.md` válido y un archivo auxiliar con contenido reconocible. Usar ambos proyectos también como raíces de un mismo espacio de trabajo.
- **Cierre.** Abrir la extensión con y sin proyecto. Ambas vistas explican su estado vacío. Sin proyecto, la biblioteca sigue accesible y la acción del proyecto permite abrir una carpeta. Abrir la vista no crea directorios de skills en A, B ni en rutas globales de agentes.

### 2. Construir la biblioteca de referencias locales

- Persistir en el almacenamiento privado del perfil las carpetas con su padre, las skills con ID estable y las pertenencias únicas entre ambas. Coordinar las escrituras de distintas ventanas. La ruta del original se almacena una sola vez por skill.
- Implementar **Vincular carpeta local**, **Editar** y **Volver a vincular**. Leer nombre y descripción del `SKILL.md`; un prototipo incompleto puede guardarse. Si se mueve el original, conservar la entrada y permitir seleccionar la nueva ruta.
- Implementar subcarpetas, renombrado, búsqueda por título o descripción con contexto de carpeta, orden alfabético y navegación por teclado. **Añadir también a…** agrega una pertenencia. **Mover a…** traslada solo la aparición elegida. Proteger el árbol contra ciclos.
- Distinguir **Quitar de esta carpeta** de **Eliminar de la biblioteca**. Al retirar la última pertenencia, mostrar la favorita en la raíz. Al borrar una categoría, aplicar la misma regla a las skills afectadas. Eliminar una referencia local conserva los archivos originales.
- **Cierre.** Vincular el prototipo en **Testing → Web** y **Accesibilidad**, editarlo desde cualquiera de las dos y reencontrarlo por descripción tras reiniciar. Cambiarlo de ubicación y volver a vincularlo conservando ambas categorías. Comprobar que dos ventanas del mismo perfil conservan sus cambios y que guardar la skill no la instala.

### 3. Instalar y reconocer la copia del proyecto

- Resolver la raíz elegida y la ruta relativa configurada, con `.agents/skills/<nombre>/` como destino predeterminado. Mostrar el destino antes de copiar. Validar el manifiesto, los recursos, el confinamiento de las rutas y la separación entre origen y destino. Copiar los scripts como archivos.
- Preparar el directorio completo en una ubicación temporal fuera del descubrimiento del agente. Coordinar las operaciones por destino, publicar sin sobrescribir archivos existentes y registrar raíz, destino, ID de skill, título, identidad del directorio publicado y huella de su contenido. Prever recuperación si el editor se interrumpe entre publicar y registrar.
- Verificar en el sistema de archivos local que se puede distinguir una carpeta editada de una sustituta con los mismos bytes. Usar esa comprobación para los estados **Instalada**, **Biblioteca actualizada**, **Modificada en el proyecto** y **Destino en conflicto**. Mostrar **Destino ocupado** si otra instalación o un directorio sin registro ocupa la ruta.
- **Cierre.** Instalar desde una categoría y ver el estado en la otra. Comprobar el contenido auxiliar en A y la independencia de B. Repetir con una ruta configurada y con dos raíces en una ventana. Simular cancelación y fallo de escritura, y reintentar simultáneamente desde dos ventanas. Debe quedar una sola instalación completa con un único registro.

### 4. Retirar y validar el prototipo local

- Implementar **Retirar del proyecto** en ambos árboles. Verificar identidad y huella antes de tocar la instalación. Cuando el directorio sea ajeno o su identidad incierta, conservarlo. Si la copia gestionada contiene cambios, ofrecer **Cancelar** o **Guardar copia y retirar…**. Crear y verificar un respaldo nuevo en una ubicación separada antes de retirar.
- Conservar suficiente información para retirar desde **En este proyecto** aunque falten el original o la favorita. Al refrescar, reconocer borrados externos. Reflejar la retirada en todas las categorías de la raíz seleccionada.
- **Cierre del primer hito.** Desde dos ventanas, instalar en A y B, modificar la copia de A, cancelar la retirada y luego repetirla guardando respaldo. Verificar el cambio en el respaldo, el original en la biblioteca y la instalación intacta en B. Repetir con un directorio sustituto de contenido idéntico y comprobar que la extensión lo conserva. Completar la prueba de visibilidad del agente indicada en la etapa 7 antes de dar por validado el prototipo.

### 5. Crear y retomar borradores locales

- Añadir **Crear localmente**. Crear el contenido en un directorio privado gestionado por la extensión, abrir una plantilla editable y permitir añadir recursos. Reutilizar las categorías, la búsqueda y el instalador de las etapas anteriores.
- Mostrar **Borrador** e indicar qué falta para instalar. Al eliminar contenido gestionado, mostrar el directorio afectado y pedir confirmación. Mantener el registro de las copias ya instaladas.
- **Cierre.** Sin proyecto ni conexión, crear una skill incompleta, reiniciar y continuar desde otra categoría. Completarla, abrir A e instalarla con su archivo auxiliar. Eliminar la favorita y retirar después la instalación desde la vista del proyecto.

### 6. Incorporar skills de GitHub

- Aceptar una URL pública de repositorio o carpeta. Si hay varios `SKILL.md`, presentar las opciones. Mostrar nombre, descripción y origen antes de guardar. Resolver una revisión concreta para que el manifiesto y los recursos procedan de la misma versión.
- Descargar la carpeta elegida en una ubicación temporal, validar su contenido y guardar la copia privada con repositorio, ruta y revisión. Incorporarla al catálogo al completar la descarga. Una interrupción debe permitir reintentar sin dejar favoritas incompletas.
- **Cierre.** Importar skills de dos repositorios en la misma categoría, incluyendo una selección desde un repositorio con varias skills. Desconectar la red, reiniciar VS Code e instalar una de ellas en B. Verificar los recursos y la procedencia conservada.

### 7. Validar la primera versión

- **Pruebas de lógica.** Cubrir pertenencias múltiples, movimientos del árbol, estados de borrador e instalación y precedencia de cambios cuando se editan tanto el original como la copia.
- **Pruebas de integración en disco.** Usar directorios temporales para reproducir sustituciones, solapamientos, enlaces fuera de la raíz, destino ocupado, falta de espacio o fallo de escritura, interrupciones y escrituras concurrentes. Verificar el contenido de origen, destino y respaldo después de cada caso.
- **Prueba en VS Code.** Abrir la extensión en un perfil limpio y repetir el recorrido de ambos hitos desde la barra lateral y con teclado. Contrastar cada fila de los [criterios de aceptación](SPEC.md#criterios-de-aceptación) con el resultado observado.
- **Prueba de visibilidad.** Usar una skill de nombre único y un agente con catálogo observable. Registrar cliente, versión, ruta de descubrimiento y comando o vista usada. En una sesión nueva por observación, comprobar la secuencia **ausente al inicio → ausente tras guardar y buscar → presente tras instalar → ausente tras retirar**.
- **Cierre de v1.** Registrar para cada criterio la prueba ejecutada y su resultado. Cualquier criterio pendiente debe quedar identificado antes de declarar la entrega completa. La publicación en Marketplace, la sincronización entre equipos, la actualización automática de copias y el soporte remoto quedan fuera de este plan.
