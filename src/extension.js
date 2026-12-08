const vscode = require('vscode');
const fs = require('node:fs');
const { Catalog } = require('./catalog');
const { contains, samePath } = require('./filesystem');
const { LibraryView, pickCategory, pickDirectory, registerLibrary, rememberSavedSkill } = require('./library');
const { ProjectView, localRoots, registerProject } = require('./project');

async function activate(context) {
  const catalog = new Catalog(context.globalStorageUri.fsPath);
  await fs.promises.mkdir(catalog.directory, { recursive: true });
  const project = new ProjectView(catalog, context.workspaceState);
  const library = new LibraryView(catalog, project);
  const libraryTree = vscode.window.createTreeView('pluginSkills.library', { treeDataProvider: library });
  const projectTree = vscode.window.createTreeView('pluginSkills.project', { treeDataProvider: project });
  const refresh = () => {
    library.refresh();
    project.refresh();
    void controls.updateContext();
  };
  const command = registerLibrary(context, catalog, library, libraryTree, refresh);
  const controls = registerProject(context, catalog, project, projectTree, command, refresh, pickDirectory, pickCategory);
  const updateProject = async () => {
    await vscode.commands.executeCommand('setContext', 'pluginSkills.hasProject', localRoots().length > 0);
    refresh();
  };
  const watcher = fs.watch(catalog.directory, (_, filename) => {
    if (filename === 'catalog.json' || filename === null) refresh();
  });
  watcher.on('error', error => console.error('PluginSkills:', error));
  context.subscriptions.push(
    libraryTree,
    library.changed,
    { dispose: () => watcher.close() },
    projectTree,
    project.changed,
    vscode.workspace.onDidChangeWorkspaceFolders(updateProject),
    vscode.workspace.onDidSaveTextDocument(async ({ uri }) => {
      if (uri.scheme !== 'file') return;
      try {
        const data = await catalog.read();
        const isTracked = file => data.skills.some(skill => skill.origin.directory && contains(skill.origin.directory, file)) ||
          (data.installations ?? []).some(record => contains(record.destination, file));
        // Source and installation paths are stored resolved, but editors can open them via links.
        let file = uri.fsPath;
        if (!isTracked(file)) {
          const resolved = await fs.promises.realpath(file).catch(() => undefined);
          const alias = resolved && !samePath(file, resolved) ? resolved : undefined;
          if (!(alias && isTracked(alias)) && !(await project.isInTarget(file, alias))) return;
          file = resolved ?? file;
        }
        refresh();
        await rememberSavedSkill(catalog, data, file);
      } catch (error) {
        console.error('PluginSkills:', error);
      }
    }),
    vscode.extensions.onDidChange(() => { void controls.updateChatAvailability(); }),
    vscode.window.onDidChangeWindowState(state => {
      if (!state.focused) return;
      refresh();
      void controls.updateChatAvailability();
    }),
  );
  await updateProject();
  await controls.updateChatAvailability();
  void controls.recover().catch(error => console.error('PluginSkills:', error));
}

module.exports = { activate };
