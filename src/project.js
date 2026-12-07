const vscode = require('vscode');
const fs = require('node:fs/promises');
const path = require('node:path');
const { getSkill } = require('./catalog');
const { openSkillChat } = require('./chat');
const { entry, samePath, checkedDirectory, portableSegment } = require('./filesystem');
const { defaultSkillsPath, destinationFor, inspect, install, reconcile, skillsDirectory, withdraw } = require('./installations');
const { readSkill } = require('./manifest');

const stateLabel = {
  installed: 'Installed', occupied: 'Destination occupied', conflict: 'Destination conflict',
  modified: 'Modified in project', updated: 'Library version updated', pending: 'Operation in progress',
  projectUnavailable: 'Project unavailable',
};

function localRoots() {
  return (vscode.workspace.workspaceFolders ?? []).filter(folder => folder.uri.scheme === 'file');
}

function configuredPath(folder) {
  return vscode.workspace.getConfiguration('pluginSkills', folder.uri).get('installationPath', defaultSkillsPath);
}

async function resolveWorkspaceRoot(folder) {
  if (!folder) return {};
  try {
    const root = await fs.realpath(folder.uri.fsPath);
    const directory = await fs.opendir(root);
    await directory.close();
    return { root };
  } catch (error) {
    return { problem: `Cannot open project folder ${folder.uri.fsPath}\n${error.message}` };
  }
}

class ProjectView {
  changed = new vscode.EventEmitter();
  onDidChangeTreeData = this.changed.event;
  selected;

  constructor(catalog) {
    this.catalog = catalog;
  }

  active() {
    const roots = localRoots();
    return roots.length === 1 ? roots[0] : roots.find(folder => folder.uri.toString() === this.selected);
  }

  refresh() {
    this.changed.fire(undefined);
  }

  async choose() {
    const roots = localRoots();
    if (roots.length === 0) {
      const action = await vscode.window.showInformationMessage('Open a folder to install this skill.', 'Open Folder…');
      if (action) await vscode.commands.executeCommand('vscode.openFolder');
      return;
    }
    if (roots.length === 1) return roots[0];
    const root = await vscode.window.showQuickPick(roots.map(folder => ({
      label: folder.name, description: folder.uri.fsPath, folder,
    })), { placeHolder: 'Select the project root' });
    if (root) this.selected = root.folder.uri.toString();
    return root?.folder;
  }

  async snapshot(data, folder) {
    const { root, problem } = await resolveWorkspaceRoot(folder);
    if (!root) return { problem, rows: [] };
    const rows = await Promise.all((data.installations ?? []).filter(record => samePath(record.root, root)).map(async record => {
      const state = await inspect(record, data.skills.find(skill => skill.id === record.skillId));
      const problem = state === 'conflict' && record.retiring
        ? `An interrupted removal needs attention. Recorded holding folder: ${record.retiring.directory}` : undefined;
      return { record, state, problem };
    }));
    return { root, rows: rows.filter(row => row.state !== 'available') };
  }

  async status({ root, problem, rows }, folder, skill, manifest) {
    if (problem) return { state: 'projectUnavailable', problem };
    if (!root) return { state: 'available' };
    const managed = rows.find(row => row.record.skillId === skill.id);
    if (managed) return { ...managed, destination: managed.record.destination };
    const name = skill.installationName || manifest.name;
    if (!name || manifest.problem) return { state: 'available' };
    let destination;
    try {
      destination = destinationFor(root, configuredPath(folder), name);
      await checkedDirectory(root, path.dirname(destination));
      return { state: await entry(destination) ? 'occupied' : 'available', destination };
    } catch (error) {
      return { state: 'conflict', destination, problem: error.message };
    }
  }

  async getChildren(node) {
    if (node) return [];
    const data = await this.catalog.read();
    const { rows, problem } = await this.snapshot(data, this.active());
    if (problem) return [{ kind: 'projectUnavailable', problem }];
    return rows.sort((a, b) => a.record.title.localeCompare(b.record.title, 'es'));
  }

  getTreeItem(node) {
    if (node.kind === 'projectUnavailable') {
      const item = new vscode.TreeItem(stateLabel.projectUnavailable);
      item.tooltip = node.problem;
      return item;
    }
    const item = new vscode.TreeItem(node.record.title);
    item.id = node.record.destination;
    item.description = stateLabel[node.state];
    item.tooltip = [node.record.destination, node.problem].filter(Boolean).join('\n');
    item.iconPath = new vscode.ThemeIcon('package');
    item.contextValue = `pluginSkillsProject_${node.state}`;
    if (['installed', 'modified', 'updated'].includes(node.state)) {
      item.command = { command: 'pluginSkills.openInChat', title: 'Open in Chat', arguments: [node] };
    }
    return item;
  }
}

function registerProject(context, catalog, project, tree, command, refresh, pickDirectory) {
  let lastChatOpen;

  function updateContext() {
    tree.description = project.active()?.name;
    return vscode.commands.executeCommand('setContext', 'pluginSkills.projectNeedsSelection', localRoots().length > 1 && !project.active());
  }

  const recover = async () => {
    for (const folder of localRoots()) {
      const { root } = await resolveWorkspaceRoot(folder);
      if (root) await reconcile(catalog, root);
    }
  };

  command('refresh', async () => {
    try {
      await recover();
    } finally {
      refresh();
    }
  });
  command('selectProject', async () => {
    if (await project.choose()) refresh();
  });
  command('openInChat', async node => {
    const launch = { destination: node.record.destination, startedAt: Date.now(), pending: true };
    // A double-click can fire both the single-click and double-click open events.
    if (lastChatOpen?.destination === launch.destination &&
      (lastChatOpen.pending || launch.startedAt - lastChatOpen.startedAt < 1_000)) return;
    lastChatOpen = launch;
    try {
      await openSkillChat(catalog, node.record, vscode);
    } finally {
      launch.pending = false;
    }
  });
  command('install', async node => {
    const folder = await project.choose();
    if (!folder) return;
    refresh();
    const root = await fs.realpath(folder.uri.fsPath);
    const skill = getSkill(await catalog.read(), node.skill.id);
    const manifest = await readSkill(skill.origin.directory);
    if (manifest.problem) throw new Error(manifest.problem);
    const configured = configuredPath(folder);
    const destination = destinationFor(root, configured, skill.installationName || manifest.name);
    const action = await vscode.window.showInformationMessage(`Install “${node.title}” in ${folder.name}?`, {
      modal: true, detail: destination,
    }, 'Install');
    if (!action) return;
    try {
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Installing ${node.title}`, cancellable: true },
        (_, token) => install(catalog, root, configured, skill.id, destination, () => {
          if (token.isCancellationRequested) throw new vscode.CancellationError();
        }).catch(error => {
          if (!(error instanceof vscode.CancellationError)) throw error;
        }));
    } finally {
      refresh();
    }
  });
  command('withdraw', async node => {
    const selected = node.record ?? node.installation?.record;
    if (!selected) return;
    const state = await inspect(selected);
    if (state === 'available') {
      refresh();
      return;
    }
    if (state === 'conflict' || state === 'pending') throw new Error(`Could not verify the installation at ${selected.destination}.`);
    let backup;
    if (state === 'modified') {
      const action = await vscode.window.showWarningMessage(`“${selected.title}” has been modified in the project.`, {
        modal: true, detail: selected.destination,
      }, 'Back Up and Remove…');
      if (!action) return;
      const parent = await pickDirectory('Choose Backup Location');
      if (!parent) return;
      const name = await vscode.window.showInputBox({
        value: `${path.basename(selected.destination)}-backup`, prompt: 'Name of the new backup folder',
        validateInput: async value => {
          if (!portableSegment(value)) return 'Enter a valid folder name.';
          if (await entry(path.join(parent, value))) return 'A folder or file with that name already exists. Choose another name.';
        },
      });
      if (!name) return;
      const excluded = await Promise.all(localRoots().map(async folder =>
        skillsDirectory(await fs.realpath(folder.uri.fsPath), configuredPath(folder))));
      backup = { parent, name, excluded };
    }
    try {
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Removing ${selected.title}` },
        () => withdraw(catalog, selected, backup));
    } finally {
      refresh();
    }
  });
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => {
    if (event.affectsConfiguration('pluginSkills.installationPath')) refresh();
  }));
  return { updateContext, recover };
}

module.exports = { ProjectView, localRoots, registerProject, stateLabel };
