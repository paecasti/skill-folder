const vscode = require('vscode');
const fs = require('node:fs');
const { Catalog } = require('./catalog');
const { LibraryView, registerLibrary } = require('./library');

function localRoots() {
  return (vscode.workspace.workspaceFolders ?? []).filter(folder => folder.uri.scheme === 'file');
}

async function activate(context) {
  const catalog = new Catalog(context.globalStorageUri.fsPath);
  await fs.promises.mkdir(catalog.directory, { recursive: true });
  const library = new LibraryView(catalog);
  const libraryTree = vscode.window.createTreeView('pluginSkills.library', { treeDataProvider: library });
  const empty = { getChildren: () => [], getTreeItem: item => item };
  const project = vscode.window.createTreeView('pluginSkills.project', { treeDataProvider: empty });
  const refresh = () => library.refresh();
  registerLibrary(context, catalog, library, libraryTree, refresh);
  const updateProject = () => {
    const roots = localRoots();
    project.description = roots.length === 1 ? roots[0].name : undefined;
    return vscode.commands.executeCommand('setContext', 'pluginSkills.hasProject', roots.length > 0);
  };
  const watcher = fs.watch(catalog.directory, (_, filename) => {
    if (filename === 'catalog.json' || filename === null) refresh();
  });
  watcher.on('error', error => console.error('PluginSkills:', error));
  context.subscriptions.push(
    libraryTree,
    library.changed,
    { dispose: () => watcher.close() },
    project,
    vscode.workspace.onDidChangeWorkspaceFolders(updateProject),
    vscode.workspace.onDidSaveTextDocument(refresh),
    vscode.window.onDidChangeWindowState(state => { if (state.focused) refresh(); }),
  );
  return updateProject();
}

module.exports = { activate };
