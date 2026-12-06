const vscode = require('vscode');
const fs = require('node:fs/promises');
const path = require('node:path');
const { getSkill } = require('./catalog');
const { entry, samePath, checkedDirectory, portableSegment } = require('./filesystem');
const { defaultSkillsPath, destinationFor, inspect, install, reconcile, skillsDirectory, withdraw } = require('./installations');
const { readSkill } = require('./manifest');

const stateLabel = {
  installed: 'Instalada', occupied: 'Destino ocupado', conflict: 'Destino en conflicto',
  modified: 'Modificada en el proyecto', updated: 'Biblioteca actualizada', pending: 'Instalación en curso',
};

function localRoots() {
  return (vscode.workspace.workspaceFolders ?? []).filter(folder => folder.uri.scheme === 'file');
}

function configuredPath(folder) {
  return vscode.workspace.getConfiguration('pluginSkills', folder.uri).get('installationPath', defaultSkillsPath);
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
      const action = await vscode.window.showInformationMessage('Abre una carpeta para instalar aquí la skill.', 'Abrir carpeta…');
      if (action) await vscode.commands.executeCommand('vscode.openFolder');
      return;
    }
    if (roots.length === 1) return roots[0];
    const root = await vscode.window.showQuickPick(roots.map(folder => ({
      label: folder.name, description: folder.uri.fsPath, folder,
    })), { placeHolder: 'Selecciona la raíz de proyecto' });
    if (root) this.selected = root.folder.uri.toString();
    return root?.folder;
  }

  async snapshot(data, folder) {
    if (!folder) return [];
    const root = await fs.realpath(folder.uri.fsPath);
    const rows = await Promise.all((data.installations ?? []).filter(record => samePath(record.root, root)).map(async record => ({
      record, state: await inspect(record, data.skills.find(skill => skill.id === record.skillId)),
    })));
    return rows.filter(row => row.state !== 'available');
  }

  async status(rows, folder, skill, manifest) {
    if (!folder) return { state: 'available' };
    const managed = rows.find(row => row.record.skillId === skill.id);
    if (managed) return { ...managed, destination: managed.record.destination };
    const name = skill.installationName || manifest.name;
    if (!name || manifest.problem) return { state: 'available' };
    let destination;
    try {
      const root = await fs.realpath(folder.uri.fsPath);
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
    return (await this.snapshot(data, this.active())).sort((a, b) => a.record.title.localeCompare(b.record.title, 'es'));
  }

  getTreeItem(node) {
    const item = new vscode.TreeItem(node.record.title);
    item.id = node.record.destination;
    item.description = stateLabel[node.state];
    item.tooltip = node.record.destination;
    item.iconPath = new vscode.ThemeIcon('package');
    item.contextValue = `pluginSkillsProject_${node.state}`;
    return item;
  }
}

function registerProject(context, catalog, project, tree, command, refresh, pickDirectory) {
  function updateContext() {
    tree.description = project.active()?.name;
    return vscode.commands.executeCommand('setContext', 'pluginSkills.projectNeedsSelection', localRoots().length > 1 && !project.active());
  }

  const recover = async () => {
    for (const folder of localRoots()) {
      await reconcile(catalog, await fs.realpath(folder.uri.fsPath));
    }
  };

  command('refresh', async () => {
    await recover();
    refresh();
  });
  command('selectProject', async () => {
    if (await project.choose()) refresh();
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
    const action = await vscode.window.showInformationMessage(`¿Instalar «${node.title}» en ${folder.name}?`, {
      modal: true, detail: destination,
    }, 'Instalar');
    if (!action) return;
    try {
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Instalando ${node.title}`, cancellable: true },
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
    if (state === 'conflict' || state === 'pending') throw new Error(`No se puede comprobar la instalación en ${selected.destination}.`);
    let backup;
    if (state === 'modified') {
      const action = await vscode.window.showWarningMessage(`«${selected.title}» contiene cambios en el proyecto.`, {
        modal: true, detail: selected.destination,
      }, 'Guardar copia y retirar…');
      if (!action) return;
      const parent = await pickDirectory('Elegir ubicación del respaldo');
      if (!parent) return;
      const name = await vscode.window.showInputBox({
        value: `${path.basename(selected.destination)}-respaldo`, prompt: 'Nombre de la carpeta nueva para el respaldo',
        validateInput: async value => {
          if (!portableSegment(value)) return 'Escribe un nombre válido para la carpeta.';
          if (await entry(path.join(parent, value))) return 'Ese nombre está ocupado. Elige otro.';
        },
      });
      if (!name) return;
      const excluded = await Promise.all(localRoots().map(async folder =>
        skillsDirectory(await fs.realpath(folder.uri.fsPath), configuredPath(folder))));
      backup = { parent, name, excluded };
    }
    try {
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Retirando ${selected.title}` },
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
