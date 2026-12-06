# Validación de PluginSkills

Se ejecutó `npm test` en Windows. Compiló la extensión y pasaron 14 pruebas. La ejecución con la API pública de GitHub buscó una carpeta, leyó su manifiesto, guardó la revisión y después instaló esa copia desde el catálogo local. [Skill usada para la importación en vivo](https://github.com/anthropics/skills/tree/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/doc-coauthoring)

El usuario confirmó el recorrido manual en VS Code con un proyecto local. Creó y completó un borrador, encontró la skill por descripción, la instaló y abrió la copia desde el Explorador para editarla. Después guardó un respaldo y retiró la copia desde PluginSkills.

El usuario también confirmó la importación de `doc-coauthoring` desde **Mi biblioteca → Añadir skill → Importar desde GitHub**, usando la URL de la revisión enlazada arriba.

## Criterios de la especificación

| Criterio | Resultado |
| --- | --- |
| Conservar importaciones en una categoría al reiniciar VS Code | Se verificaron la persistencia del catálogo y la conservación de la procedencia. El usuario importó una skill desde la barra lateral. Falta repetir el recorrido con dos repositorios y reiniciar VS Code. |
| Guardar una favorita sin escribir en el proyecto e instalar con sus recursos | Verificado en disco para referencias locales y borradores. |
| Mantener la biblioteca fuera del catálogo del agente | La extensión usa el almacenamiento privado de VS Code. Falta observar la secuencia completa desde el cliente del agente. |
| Crear, guardar y retomar un borrador sin Git ni red | Verificado reabriendo el catálogo, completando el borrador e instalándolo con su archivo auxiliar. |
| Clasificar una skill en dos carpetas y reflejar la instalación en ambas | Verificadas las pertenencias únicas y el estado por ID de skill y raíz. Falta comprobar ambas apariciones en la interfaz. |
| Quitar una aparición y llevar la última a la raíz | Verificado en el catálogo. |
| Alternar entre A y B y conservar la biblioteca | Verificadas las instalaciones independientes y el catálogo compartido. Falta cambiar entre ventanas reales. |
| Elegir una raíz en un espacio con varias raíces | Verificada la escritura en raíces distintas con rutas configuradas. Falta ejecutar el selector en VS Code. |
| Mover una favorita después de instalar | La pertenencia y el registro de instalación se guardan por separado. Falta repetir el recorrido desde el árbol. |
| Conservar destinos ocupados y copias editadas | Verificado en disco, incluso si el destino ocupado está vacío. |
| Instalar la versión guardada del origen y sus recursos | Verificada la copia y la comparación con el original editado. |
| Volver a vincular un origen movido y conservar su identidad | Implementado conservando el ID y las pertenencias. Falta repetir el recorrido desde el árbol. |
| Retirar solo de A después de instalar también en B | Verificado en disco. B y el original se conservan. |
| Retirar una copia editada solo tras verificar el respaldo | Verificado en disco y confirmado en el recorrido manual de VS Code. Falta probar el cuadro de cancelación. |
| Instalar una importación después de desconectar la red | Verificado con un servidor simulado que se desactiva tras guardar la revisión. |
| Confirmar la eliminación de contenido gestionado y conservar el origen vinculado | Verificadas la eliminación aislada del borrador y la retirada posterior de su copia. Falta comprobar la confirmación y su cancelación en VS Code. |
| Detectar una carpeta sustituta con contenido idéntico | Verificado con dos directorios de huella idéntica e identidades distintas. La retirada dejó ambos directorios disponibles. |
| Retirar una instalación después de eliminar la favorita | Verificado desde el registro de instalación. |
| Reconocer la eliminación externa de una copia | Verificado al volver a inspeccionar la ruta. |
| Dar prioridad a los cambios de la copia frente a los cambios del original | Verificados los estados **Biblioteca actualizada** y **Modificada en el proyecto**. |
| Cancelar, fallar una escritura y reintentar en paralelo | Verificado. Quedó una sola copia completa y un registro. También se recuperaron interrupciones simuladas al instalar y retirar. |

## Pruebas en las aplicaciones

**VS Code 1.147.0.** La prueba preparada activa la extensión, abre sus dos vistas, comprueba los comandos y verifica que abrir una vista no crea `.agents/skills/`. El entorno rechazó el inicio del proceso de desarrollo con `spawn EPERM`. En una terminal de PowerShell fuera de ese entorno, puedes ejecutar la prueba con un perfil aislado desde la raíz del proyecto. [Pruebas de extensiones en VS Code](https://code.visualstudio.com/api/working-with-extensions/testing-extension)

```powershell
$pluginRoot = (Get-Location).Path
$pluginTest = Join-Path $pluginRoot '.vscode-test'
New-Item -ItemType Directory -Force $pluginTest | Out-Null
code --user-data-dir (Join-Path $pluginTest 'profile') `
  --extensions-dir (Join-Path $pluginTest 'extensions') `
  --disable-extensions --disable-workspace-trust `
  --extensionDevelopmentPath $pluginRoot `
  --extensionTestsPath (Join-Path $pluginRoot 'test/vscode-smoke.js') --wait
```

La misma prueba admite una carpeta temporal o un archivo `.code-workspace` como argumento adicional. Registra el resultado en `smoke-0.json`, `smoke-1.json` o `smoke-2.json` dentro de `.vscode-test`, según el número de raíces.

**Codex CLI 0.174.0.** La prueba de visibilidad usa `codex debug prompt-input` en cuatro procesos nuevos y busca un nombre único en las entradas del modelo. La secuencia esperada es **ausente → ausente tras guardar → presente tras instalar → ausente tras retirar**. El cliente devolvió un error de acceso al iniciar en este entorno. Puedes repetir la prueba con `node test/codex-visibility.js` después de compilar y ver el resultado en `.vscode-test/discovery-result.json`.

El recorrido gráfico con teclado, dos ventanas reales y el catálogo observable del agente siguen pendientes para cerrar la validación de la v1.
