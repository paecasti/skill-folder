# PluginSkills para VS Code

Organiza skills en una biblioteca personal y copia al proyecto seleccionado las que necesites. Puedes vincular una carpeta local, crear un borrador o importar una skill desde un repositorio público de GitHub.

## Probar desde el código

Abre esta carpeta en VS Code de escritorio con Node.js 22 o posterior disponible en la terminal.

```powershell
npm ci
npm test
```

Pulsa **F5** y abre **PluginSkills** en la barra de actividad de la ventana de desarrollo. Puedes usar **Mi biblioteca** sin un proyecto abierto. Abre en esa ventana el proyecto donde quieras instalar una skill. En un espacio con varias raíces, elige el proyecto desde la vista inferior o al instalar.

El destino predeterminado es `.agents/skills/`. Puedes cambiar la ruta relativa por proyecto con `pluginSkills.installationPath`. Al retirar una copia editada, la extensión pide un respaldo y verifica su contenido antes de continuar. La publicación en disco se verificó en Windows. En Linux usa `mv` de GNU. La publicación en macOS queda pendiente.

## Historial de cambios

El entorno denegó la creación del índice en `.git`. Los commits de la documentación y de la implementación se guardaron en `.pluginskills-history`.

```powershell
git --git-dir=.pluginskills-history --work-tree=. log --oneline
git --git-dir=.pluginskills-history --work-tree=. status --short
```

Consulta la [validación](VALIDACION.md) para ver qué se comprobó y cómo repetir las pruebas de VS Code y Codex.
