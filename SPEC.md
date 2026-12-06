# PluginSkills para Visual Studio Code

Especificación de producto · Borrador v0.4 · 6 de diciembre de 2026

Estado al 6 de diciembre de 2026: el proyecto contiene la especificación y la propuesta. El prototipo, la extensión y sus pruebas están pendientes de implementación. Los recorridos descritos a continuación expresan el comportamiento esperado.

PluginSkills es una extensión propuesta para VS Code de escritorio. Una *skill* es una carpeta con un archivo `SKILL.md` que describe una tarea para un agente y puede incluir recursos de apoyo. Este documento define la experiencia esperada y cómo comprobarla. El diseño técnico y el orden de implementación se desarrollan en la [propuesta de solución](PROPUESTA-DE-SOLUCION.md).

## Problema y objetivo

Instalar cada skill interesante en un directorio que consulta el agente agranda el catálogo que este debe considerar. Dejarla para más adelante también tiene un coste para la persona: recordar cómo se llamaba, dónde la encontró o en qué proyecto dejó un prototipo. La biblioteca debe servir de memoria personal. Guardar, editar, clasificar o consultar una skill son operaciones privadas de la extensión. La extensión publica una copia en el proyecto elegido al pulsar **Instalar**. **Retirar del proyecto** quita esa instalación del directorio que consulta el agente. El agente reflejará el cambio cuando vuelva a descubrir las skills. Si el original ya estaba en una ruta de descubrimiento, su visibilidad sigue dependiendo de esa ruta.

Tener una biblioteca personal de skills a mano en VS Code. La persona organiza sus favoritas en carpetas y subcarpetas de su elección. Al abrir un proyecto, puede navegar por esa misma biblioteca y copiar al proyecto únicamente la skill que necesita. No tiene que recordar su nombre, buscar otra vez el repositorio ni registrarla globalmente en sus agentes.

## Experiencia principal

Ana guarda dos skills de repositorios distintos en **Testing → Web**. El lunes abre una aplicación, despliega esa carpeta e instala **Playwright**. El martes abre otra aplicación y encuentra la misma biblioteca en la barra lateral. Allí **Playwright** vuelve a ofrecer la acción **Instalar**. Los dos proyectos mantienen copias independientes.

Ana también crea **Revisar formularios** desde VS Code mientras trabaja sin conexión. Escribe un primer borrador, lo guarda en **Testing → Web** y lo añade también a **Accesibilidad**. Días después lo encuentra por la descripción, lo termina y lo instala desde cualquiera de las dos carpetas.

### Boceto de la barra lateral

Ejemplo ilustrativo con un proyecto abierto. Las acciones entre corchetes representan botones con texto accesible y descripción al pasar el puntero.

```text
SKILLS FAVORITAS                 [Nueva carpeta] [Añadir skill]
Buscar en mi biblioteca…

▾ Testing
  ▾ Web
      Playwright                              [Instalar]
      Accesibilidad                           [Instalar]
      Revisar formularios                     [Borrador]
  ▸ API
▾ Accesibilidad
    Revisar formularios                       [Borrador]
▸ Documentación

EN ESTE PROYECTO · tienda-web
  Revisión de código                [Retirar del proyecto]
```

La biblioteca aparece en una vista propia de la barra de actividad. Se puede explorar aunque no haya un proyecto abierto. La sección inferior refleja la carpeta de proyecto seleccionada. Al seleccionar una skill, se muestra su descripción, procedencia y nombre de instalación. Seleccionarla para leerla e instalarla son acciones distintas.

## Requisitos de la primera versión

| Área | Comportamiento esperado |
| --- | --- |
| Biblioteca persistente | Guardar el índice y los contenidos gestionados por la biblioteca en el almacenamiento local de la extensión, fuera de las rutas de descubrimiento de los agentes. Para carpetas locales existentes, guardar la referencia a su ubicación. La extensión tampoco publica el catálogo como un conjunto de skills del editor ni envía sus nombres, descripciones o instrucciones al chat. Cerrar VS Code o cambiar de proyecto conserva la colección. |
| Carpetas propias | Crear carpetas dentro de otras carpetas, renombrarlas y mover carpetas o skills desde el menú contextual. Todos los niveles admiten skills de distintos orígenes. Mover un elemento a uno de sus descendientes se rechaza. |
| Clasificación múltiple | **Añadir también a…** incluye la misma skill en otra carpeta. **Mover a…** traslada solo la aparición seleccionada. Ambas acciones conservan un único contenido editable y evitan repetir una entrada dentro de una carpeta. |
| Navegación | Mostrar primero carpetas y luego skills, en orden alfabético dentro de cada nivel. El buscador filtra por nombre o descripción y conserva la ruta de cada coincidencia. Las acciones principales se pueden realizar con teclado. |
| Crear una skill local | En **Añadir skill → Crear localmente**, indicar un título y abrir una plantilla de `SKILL.md` en el editor. Guardar el trabajo como borrador y retomarlo desde cualquier carpeta donde aparezca. Se pueden añadir archivos de apoyo. Todo el recorrido funciona sin repositorio, cuenta, red ni proyecto abierto. |
| Vincular carpeta local | En **Añadir skill → Vincular carpeta local**, elegir la carpeta original que contiene el `SKILL.md`. **Editar** abre ese archivo en su ubicación real. Al instalar se leen los archivos guardados en ese momento. Si la carpeta cambia de ubicación, ofrecer **Volver a vincular** conservando categorías e historial de instalaciones. |
| Importar desde GitHub | Indicar una URL de una carpeta pública de GitHub que contenga un `SKILL.md`. Mostrar nombre, descripción y origen antes de guardar. Si la URL apunta a un repositorio con varias skills, permitir elegir cuál importar. |
| Instalar en el proyecto | Copiar el directorio completo de la skill, incluidos los recursos que acompaña el autor. Mostrar el proyecto y la ruta de destino. En un espacio con varias raíces, pedir que se elija una. Sin proyecto abierto, mantener disponible la biblioteca y ofrecer **Abrir carpeta…**. |
| Retirar del proyecto | Ofrecer la acción en el árbol de favoritas y en **En este proyecto** para cada instalación gestionada. Retirar afecta únicamente al destino seleccionado. El original, sus categorías y las instalaciones de otros proyectos se conservan. |
| Reconocer instalaciones | Distinguir **Instalar**, **Instalada** y **Destino ocupado**. La sección del proyecto muestra las instalaciones realizadas desde la extensión. Si el usuario elimina la copia desde el Explorador, la acción vuelve a **Instalar** al refrescar la vista. |
| Quitar y eliminar | **Quitar de esta carpeta** retira esa aparición. Si era la última, la skill queda en la raíz de la biblioteca. Eliminar una carpeta aplica esa regla a sus contenidos. **Eliminar de la biblioteca** borra la skill y todas sus apariciones tras confirmar qué se eliminará. Si la entrada apunta a una carpeta local, solo se elimina la referencia del índice. Las copias instaladas siguen en sus proyectos y se pueden retirar desde **En este proyecto**. |

## Qué se guarda y dónde

- **Biblioteca.** Cada carpeta tiene un identificador y una carpeta superior. Cada skill tiene un identificador estable y un solo directorio de contenido. La pertenencia a carpetas se guarda por pares de identificadores de carpeta y skill. Una skill sin categorías se muestra en la raíz. El registro conserva el título, el nombre de instalación, la descripción y el tipo de origen (creación local, referencia local o GitHub). Las skills creadas en la extensión viven en su almacenamiento privado. Para una referencia local se conserva la ruta del directorio original. Para GitHub se guarda una copia de la revisión importada, disponible sin conexión.
- **Proyecto.** Desde el prototipo y durante toda la primera versión se usa `.agents/skills/<nombre-de-instalación>/` como destino predeterminado y una ruta relativa configurable para otros agentes, por ejemplo `.claude/skills/`. Así, **Testing → Web → Playwright** puede instalarse como `.agents/skills/playwright/SKILL.md`. Las categorías sirven para navegar por la biblioteca y son independientes de la estructura que espera el agente.
- **Seguimiento.** La extensión asocia cada instalación con la raíz del proyecto, la ruta de destino, el identificador de la favorita, un nombre visible y la huella del árbol de archivos copiado. La retirada funciona aunque se haya eliminado la favorita o falte su origen. Este registro se guarda localmente en la extensión. El repositorio del usuario recibe los archivos de la skill.

## Reglas de instalación y casos límite

1. Una skill creada localmente puede guardarse incompleta y volver a abrirse como **Borrador**. Para instalarla se requiere un `SKILL.md` válido con nombre, descripción e instrucciones. Mientras falte algo, la vista ofrece **Editar** e indica qué falta. Una referencia a un prototipo con metadatos incompletos también se puede guardar como borrador. Al importar desde GitHub, validar la estructura antes de incorporar la copia.
2. Verificar que la ruta efectiva de instalación permanezca dentro de la raíz elegida. Rechazar nombres con separadores, recorridos fuera de la raíz y enlaces que hagan leer o escribir fuera del directorio permitido. Importar o copiar una skill no ejecuta sus scripts.
3. Si el destino está libre, preparar la copia en un directorio temporal y publicarla solo cuando esté completa. Cancelar, quedarse sin espacio o instalar dos veces en paralelo debe dejar como máximo una copia completa.
4. Si la identidad del directorio coincide con la de la instalación registrada y sus archivos coinciden, mostrar **Instalada**. Si la identidad difiere o no se puede comprobar, mostrar **Destino en conflicto** aun si los archivos son idénticos. Si se confirma la identidad y el usuario editó la copia, mostrar **Modificada en el proyecto** y conservar sus cambios. Si el destino pertenece a otra skill o ya existía sin registro, mostrar la ruta en conflicto y conservar su contenido.
5. El estado de instalación se calcula por skill y proyecto. Instalar desde una categoría actualiza todas sus apariciones. Editar el original desde cualquiera de ellas actualiza la biblioteca. Si el contenido ya instalado corresponde a una versión anterior, mostrar **Biblioteca actualizada** cuando la copia del proyecto aún coincida con su huella de instalación. Las ediciones locales del proyecto tienen prioridad al mostrar el estado.
6. Renombrar o mover una carpeta de la biblioteca solo cambia su organización. Renombrar el título visible de una favorita tampoco cambia su nombre de instalación.

7. Al retirar, comprobar el registro de instalación, el destino efectivo y la huella de la copia. Si se añadieron, editaron o borraron archivos, ofrecer **Cancelar** o **Guardar copia y retirar…**. La segunda opción permite elegir una carpeta fuera de las rutas de skills y exige verificar la copia completa antes de retirar. Un error deja el contenido del proyecto disponible. Nunca retirar una carpeta ajena, un enlace sustituido ni el origen de una referencia. Rechazar la instalación cuando origen y destino coincidan o uno contenga al otro.

## Criterios de aceptación

### Protección de archivos personales

- Al **Eliminar de la biblioteca** una skill creada en la extensión (completa o en borrador) o una importación de GitHub, indicar en la confirmación el directorio gestionado que se borrará, incluidos sus recursos y ediciones. Si se cancela, se conserva todo. Para una referencia local, eliminar exclusivamente la entrada y sus pertenencias.
- Para retirar, distinguir la identidad del directorio de los cambios en sus archivos. Si la extensión no puede determinar que el directorio actual es la instalación gestionada, mostrar **Destino en conflicto** y conservarlo íntegro, incluso si el nombre o el contenido coinciden con el registro.
- **Guardar copia y retirar…** crea un directorio de respaldo nuevo dentro de la ubicación elegida. Si el nombre está ocupado, ofrecer elegir otro. El respaldo no puede solaparse con origen ni destino. Un conflicto, una cancelación o un error de copia conserva la instalación y los archivos previos del lugar de respaldo.

### Pruebas de comportamiento

| Prueba | Resultado observable |
| --- | --- |
| Crear **Testing → Web**, importar allí dos skills de distintos repositorios y reiniciar VS Code | Ambas siguen bajo **Web**. Se puede abrir la biblioteca sin recordar los repositorios ni añadirlos al espacio de trabajo. |
| Guardar una favorita con un archivo de referencia y abrir un proyecto vacío | Guardarla no escribe nada en el proyecto ni en directorios globales de agentes. Pulsar **Instalar** copia su `SKILL.md` y el archivo de referencia al destino previsto. |
| Con un agente configurado de forma estándar y un proyecto vacío, guardar una skill de nombre único, buscarla por descripción y abrir una sesión nueva del agente | La persona la encuentra en la biblioteca. El catálogo de skills disponibles del agente sigue sin incluirla hasta que se instala en una ruta que ese agente consulta. |
| Sin Git ni conexión, crear un prototipo incompleto, cerrar VS Code y volver a abrirlo | El borrador es editable. Al completar sus instrucciones y metadatos se puede instalar con sus archivos de apoyo. |
| Añadir una skill a **Testing → Web** y **Accesibilidad**, editarla desde una e instalarla desde la otra | Ambas abren el mismo contenido y muestran **Instalada** para ese proyecto. Solo se crea un directorio de instalación. |
| Quitar una de esas dos apariciones y después quitar la última | Tras la primera acción la skill sigue en la otra carpeta. Tras la segunda se encuentra en la raíz. La copia instalada se conserva. |
| Instalar en el proyecto A y luego abrir el proyecto B | El árbol personal es el mismo. La skill figura instalada en A y disponible para instalar en B. |
| Abrir un espacio con dos raíces e instalar en la segunda | La interfaz identifica la raíz de destino y los archivos aparecen únicamente allí. |
| Mover una favorita a otra categoría después de instalarla | La nueva ruta aparece en la biblioteca y la copia del proyecto sigue disponible en su ubicación original. |
| Intentar instalar sobre una carpeta existente o una copia editada | La vista identifica el conflicto o la modificación. Los archivos existentes conservan su contenido. |
| Vincular un prototipo, modificar el original e instalarlo por primera vez | **Editar** abre el original y el proyecto recibe la versión guardada más reciente, incluidos sus recursos. |
| Mover la carpeta original y volver a vincularla | Aparece **Origen no disponible** hasta seleccionar la nueva ruta. Se conservan categorías, identidad e instalaciones previas. |
| Instalar en A y B y retirar solo de A | Al refrescar, A ofrece **Instalar** y B muestra **Instalada**. La favorita y su origen continúan disponibles. |
| Editar o añadir archivos en la copia instalada e intentar retirarla | Cancelar conserva el directorio. **Guardar copia y retirar…** conserva íntegros los cambios en la ubicación elegida antes de retirar la instalación. |
| Desconectar la red después de importar desde GitHub y volver a instalar en un proyecto nuevo | La extensión completa la instalación usando la copia local. |

### Comprobaciones reproducibles

Para la prueba de visibilidad se propone **Codex** con una raíz de proyecto local y destino `.agents/skills/`. Registrar la versión del cliente y el comando o vista exactos del listado y usar su listado de skills disponibles en una sesión nueva para cada observación. Preparar una skill válida de nombre único, con origen fuera de cualquier ruta de descubrimiento y sin copias globales. Comprobar cuatro resultados: ausente al inicio, ausente tras guardarla y buscarla, presente tras instalarla y ausente tras retirarla. Si el cliente elegido carece de un listado observable, registrar esa limitación y repetir con una integración que exponga el catálogo y su ruta configurada. Una respuesta libre del modelo no demuestra qué catálogo recibió.

| Prueba | Resultado observable |
| --- | --- |
| Mover la instalación fuera del destino y poner en su lugar un directorio distinto con archivos idénticos | Al refrescar aparece **Destino en conflicto**. Intentar instalar o retirar conserva el contenido. Se conservan ambos directorios. |
| Eliminar una favorita con una copia instalada y retirarla desde **En este proyecto** | Desaparece la entrada de la biblioteca, la instalación conserva su acción de retirada y esta opera solo sobre la copia elegida. |
| Eliminar externamente la copia instalada y refrescar | La instalación desaparece de **En este proyecto** y todas las apariciones disponibles en la biblioteca vuelven a ofrecer **Instalar**. |
| Editar primero el original y luego la copia instalada | Tras cada refresco aparece, respectivamente, **Biblioteca actualizada** y **Modificada en el proyecto**. |
| Cancelar una instalación en un punto controlado de la copia, simular por separado un fallo de escritura en ese punto y reintentar simultáneamente desde dos ventanas | Tras cancelar o fallar no queda una instalación parcial publicada. Tras los reintentos exitosos existe una copia completa y un único registro de instalación. |

## Alcance propuesto y decisiones por validar


La primera versión se centra en VS Code de escritorio con proyectos locales. El primer prototipo permite vincular una carpeta existente, clasificar la skill en dos categorías, encontrarla por descripción, instalarla y retirarla. La versión inicial completa también permite crear borradores propios e importar desde repositorios públicos de GitHub. La conexión se necesita para traer el contenido remoto. El uso posterior de la biblioteca es local.

Quedan para evaluación posterior el orden manual y el arrastre, actualizar una copia desde su origen, sincronizar la biblioteca entre equipos y trabajar por SSH, WSL o contenedores. La prueba del prototipo debería aclarar en particular si el orden alfabético y el menú **Mover a…** son suficientes para organizar una colección grande.
