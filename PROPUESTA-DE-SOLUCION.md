# PluginSkills · Propuesta de solución para VS Code

Diseño propuesto · 6 de diciembre de 2026 · Pendiente de implementación

## Qué problema resuelve

Una persona encuentra una skill útil hoy y quizá la necesite dentro de meses. Instalarla globalmente hace que sus agentes la tengan que considerar en proyectos ajenos a esa tarea. Guardar solo el enlace le obliga a recordar el nombre o el repositorio. Con PluginSkills puede guardar la favorita en una biblioteca de VS Code, encontrarla por su uso e instalarla únicamente en el proyecto que la necesita.

Una skill es un directorio con instrucciones en `SKILL.md` y archivos opcionales. La biblioteca es personal y persiste al cambiar de proyecto. El origen indica dónde leer los archivos. Las categorías permiten que la persona decida dónde encontrar la skill. Cada instalación identifica el proyecto que recibió una copia. Por eso es posible reorganizar la biblioteca sin mover el original ni afectar los proyectos. Los requisitos de producto y sus pruebas de aceptación se mantienen en la [especificación](SPEC.md).

## Recorrido que debe funcionar primero

1. Desde **Mi biblioteca → Añadir skill → Vincular carpeta local**, Ana selecciona el prototipo `C:\Prototipos\revisar-formularios`. La extensión guarda la referencia y lee la descripción. El agente del proyecto todavía no recibe archivos ni metadatos de esa biblioteca.
2. Ana clasifica la skill en **Testing → Web** y también en **Accesibilidad**. Al pulsar **Editar** desde cualquiera de las dos ubicaciones, VS Code abre el mismo `SKILL.md` original.
3. Días después, con el proyecto `tienda-web` abierto, busca «formularios» y pulsa **Instalar**. Ve el destino `tienda-web/.agents/skills/revisar-formularios/`. La extensión copia allí la versión guardada, con sus recursos. Las dos entradas muestran **Instalada** para ese proyecto.
4. Al terminar, pulsa **Retirar del proyecto**. El original sigue disponible en ambas categorías. Si también la instaló en otro proyecto, allí continúa instalada. El agente refleja la retirada la próxima vez que examine esa ruta.

## Interfaz propuesta

Implementar una extensión en TypeScript con un contenedor propio en la barra de actividad y dos vistas de árbol nativas de VS Code. **Mi biblioteca** muestra el árbol personal aun sin proyecto abierto. Ofrece búsqueda por título o descripción y acciones de crear, vincular y clasificar. **En este proyecto** identifica la raíz activa y sus instalaciones gestionadas. En un espacio con varias raíces, la persona elige el destino antes de escribir. El [boceto de la spec](SPEC.md#boceto-de-la-barra-lateral) muestra un ejemplo de la disposición.

En el menú de cada favorita, **Añadir también a…** crea una segunda aparición y **Mover a…** traslada la seleccionada. **Quitar de esta carpeta** elimina esa pertenencia. Una favorita sin categorías queda visible en la raíz. **Eliminar de la biblioteca** y **Retirar del proyecto** actúan sobre objetos distintos y deben aparecer con esos nombres completos.

## Origen y propiedad de los archivos

| Cómo llega la skill | Dónde vive el contenido que se instalará | Qué implica para la persona |
| --- | --- | --- |
| **Vincular carpeta local** | En la carpeta original elegida. La biblioteca guarda su ruta y una descripción para la búsqueda. | Puede desarrollar el prototipo con sus herramientas habituales. La próxima instalación lee los archivos guardados en ese momento. Si la carpeta cambia de sitio, **Volver a vincular** conserva la identidad y las categorías. Eliminar la favorita conserva el original. |
| **Crear localmente** | En un directorio propio de la extensión, con una plantilla de `SKILL.md` editable en VS Code. | Puede empezar sin repositorio, cuenta ni conexión y cerrar el editor con el borrador incompleto. **Instalar** se habilita cuando la skill cumple los requisitos de la spec. |
| **Importar desde GitHub** | En una copia local de la carpeta elegida, asociada al repositorio, la ruta y la revisión resuelta. | Si hay varias skills, elige cuál guardar y en qué categoría. Tras completar la descarga puede buscarla e instalarla sin conexión. Una descarga incompleta se puede reintentar. |

La extensión mantiene su catálogo fuera de las rutas de descubrimiento de los agentes. Buscar, clasificar y abrir una favorita son operaciones de VS Code. Si una carpeta vinculada ya está en una ruta que algún agente consulta, seguirá siendo visible para ese agente por su ubicación original.

## Modelo de datos propuesto

Usar el almacenamiento local privado de la extensión para compartir el catálogo entre ventanas del mismo perfil de VS Code. Mantener en el proyecto únicamente los archivos de las skills que se hayan instalado. Estas entidades expresan las relaciones necesarias con independencia del formato de persistencia elegido.

| Entidad | Datos y función |
| --- | --- |
| Carpeta | Identificador, nombre y carpeta superior. Permite mover y renombrar ramas sin mover archivos físicos. |
| Skill | Identificador estable, título visible, descripción, nombre de instalación y origen. El origen resuelve el directorio de lectura según la tabla anterior. |
| Pertenencia | Par único de carpeta y skill. Permite mostrar una favorita en varias ramas con un solo original. |
| Instalación | Raíz canónica del proyecto, directorio de destino, identificador de skill, título y huella de los archivos publicados. La raíz y el destino identifican una instalación. Conservar el registro permite retirarla incluso si se elimina la favorita. |

Calcular la huella a partir de rutas relativas y contenidos para detectar archivos añadidos, editados o eliminados. Conservar los cambios de catálogo de distintas ventanas al escribir el índice. Al reabrir o refrescar una vista, contrastar las instalaciones con el disco antes de mostrar su estado.

## Instalación y retirada

Registrar al publicar la identidad del directorio en el sistema de archivos, además de su ruta canónica y la huella de sus archivos. Para el prototipo local se propone usar el identificador de volumen y el identificador de archivo del directorio cuando el sistema permita obtenerlos de forma fiable. Las ediciones dentro del directorio pueden cambiar la huella conservando esa identidad. Si se detecta una sustitución o resulta imposible corroborar la identidad, aplicar la regla **Destino en conflicto** de la especificación. La prueba con dos directorios distintos de contenido idéntico valida esta distinción antes de habilitar la retirada.

- **Instalar.** Resolver origen y destino, validar la skill y mostrar la ubicación final. El destino propuesto es `.agents/skills/<nombre>/`, configurable por proyecto. Verificar que esté dentro de la raíz elegida y separado del origen. Si lo ocupa una carpeta ajena, mostrar **Destino ocupado**. Preparar y verificar la copia completa antes de publicarla y registrar la instalación. Coordinar operaciones concurrentes sobre el mismo destino y poder reconciliar una operación interrumpida antes de reintentarla.
- **Editar.** Abrir el original correspondiente al tipo de origen. Las copias ya instaladas conservan la versión que recibieron. Si cambia el original, mostrar **Biblioteca actualizada**. Si cambia la copia instalada, dar prioridad al estado **Modificada en el proyecto**.
- **Retirar.** Comprobar que el directorio sigue correspondiendo a la instalación registrada. Si coincide con la huella, retirar esa copia y actualizar todas las apariciones en la vista. Si contiene cambios, ofrecer **Cancelar** o **Guardar copia y retirar…**. Verificar la copia de respaldo fuera de las rutas de skills antes de retirar. Ante un fallo de verificación, conservar los archivos del proyecto. Una ruta sustituida por un enlace o una carpeta ajena requiere resolver el conflicto.

## Secuencia de entrega y comprobación

1. **Prototipo local.** Implementar el árbol persistente, referencias locales, clasificación múltiple, búsqueda, instalación y retirada. Probar con dos ventanas y dos proyectos: instalar desde **Testing**, comprobar el estado desde **Accesibilidad**, retirar solo de uno y verificar que la otra instalación y el original siguen disponibles.
2. **Completar la primera versión.** Añadir la creación de borradores y la importación desde GitHub al mismo árbol. Probar con un prototipo incompleto que se termina más tarde y con una skill remota que se instala tras desconectar la red. Verificar también conflictos de destino, recuperación de referencias movidas y retirada con cambios locales.

El orden permite evaluar pronto si la biblioteca realmente evita tener que memorizar las skills. La importación desde GitHub forma parte de la primera versión. El orden manual, el arrastre, la sincronización entre equipos y el soporte para entornos remotos quedan para evaluación posterior. La entrega se considera completa al satisfacer los [criterios de aceptación](SPEC.md#criterios-de-aceptación).
