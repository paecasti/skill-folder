const vscode = require('vscode');

function localRoots() {
  return (vscode.workspace.workspaceFolders ?? []).filter(folder => folder.uri.scheme === 'file');
}

function activate(context) {
  const empty = { getChildren: () => [], getTreeItem: item => item };
  const project = vscode.window.createTreeView('pluginSkills.project', { treeDataProvider: empty });
  const updateProject = () => {
    const roots = localRoots();
    project.description = roots.length === 1 ? roots[0].name : undefined;
    return vscode.commands.executeCommand('setContext', 'pluginSkills.hasProject', roots.length > 0);
  };
  context.subscriptions.push(
    vscode.window.createTreeView('pluginSkills.library', { treeDataProvider: empty }),
    project,
    vscode.workspace.onDidChangeWorkspaceFolders(updateProject),
  );
  return updateProject();
}

module.exports = { activate };
