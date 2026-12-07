const vscode = require('vscode');
const fs = require('node:fs');
const { Catalog } = require('./catalog');
const { LibraryView, pickDirectory, registerLibrary, rememberSavedSkill } = require('./library');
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
  const controls = registerProject(context, catalog, project, projectTree, command, refresh, pickDirectory);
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
    vscode.workspace.onDidSaveTextDocument(document => {
      refresh();
      void rememberSavedSkill(catalog, document).catch(error => console.error('PluginSkills:', error));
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
