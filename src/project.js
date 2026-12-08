const vscode = require('vscode');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { chatDisabledSetting, isChatAvailable, openSkillChat } = require('./chat');
const { compareInstallation, readComparisonDiff } = require('./comparison');
const { contains, entry, samePath, checkedDirectory, portableSegment } = require('./filesystem');
const { defaultSkillsPath, destinationFor, getVerifiedInstallation, inspect, install, previewInstallation, reconcile, saveInstallationAsFavorite, skillsDirectory, withdraw } = require('./installations');
const { validInstallationName } = require('./manifest');

const stateLabel = {
  installed: 'Installed', occupied: 'Destination occupied', conflict: 'Destination conflict',
  modified: 'Modified in project', updated: 'Library version updated', pending: 'Operation in progress',
  projectUnavailable: 'Project unavailable',
};

const standardTargets = [
  { id: 'claude', label: 'Claude Code', directory: '.claude/skills' },
  { id: 'codex', label: 'OpenAI Codex', directory: defaultSkillsPath },
  { id: 'copilot', label: 'GitHub Copilot', directory: '.github/skills' },
];

const portablePath = directory => directory.replaceAll('\\', '/');
const targetKey = folder => `installationTarget:${folder.uri.toString()}`;

function targetForPath(directory) {
  return standardTargets.find(target => samePath(target.directory, portablePath(directory)));
}

function localRoots() {
  return (vscode.workspace.workspaceFolders ?? []).filter(folder => folder.uri.scheme === 'file');
}

async function pickProjectRoot(roots) {
  if (roots.length === 0) {
    const action = await vscode.window.showInformationMessage('Open a folder to install this skill.', 'Open Folder…');
    if (action) await vscode.commands.executeCommand('vscode.openFolder');
    return;
  }
  const selection = await vscode.window.showQuickPick(roots.map(folder => ({
    label: folder.name, description: folder.uri.fsPath, folder,
  })), { placeHolder: 'Select the project root' });
  return selection?.folder;
}

function configuredDefaultPath(folder) {
  return vscode.workspace.getConfiguration('pluginSkills', folder.uri).get('installationPath', defaultSkillsPath);
}

async function workspaceSkillPaths() {
  const paths = await Promise.all(localRoots().map(async folder => {
    const { root } = await resolveWorkspaceRoot(folder);
    if (!root) return;
    const configured = configuredDefaultPath(folder);
    if (typeof configured !== 'string' || !configured.split(/[/\\]/u).every(portableSegment)) return;
    const directory = skillsDirectory(root, configured);
    const resolved = await fs.realpath(directory).catch(error => {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    });
    return resolved ? [directory, resolved] : [directory];
  }));
  return paths.flatMap(directories => directories ?? []);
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

async function pickInstallRoot() {
  const roots = await Promise.all(localRoots().map(async folder => ({ folder, ...await resolveWorkspaceRoot(folder) })));
  const available = roots.filter(({ root }) => root);
  if (!available.length && roots.length) throw new Error(roots[0].problem);
  const folder = await pickProjectRoot(available.map(selection => selection.folder));
  return available.find(selection => selection.folder === folder);
}

class ProjectView {
  changed = new vscode.EventEmitter();
  onDidChangeTreeData = this.changed.event;
  selected;
  chatAvailable = false;

  constructor(catalog, workspaceState) {
    this.catalog = catalog;
    this.workspaceState = workspaceState;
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
    if (roots.length === 1) return roots[0];
    const folder = await pickProjectRoot(roots);
    if (folder) this.selected = folder.uri.toString();
    return folder;
  }

  target(folder) {
    const selected = standardTargets.find(target => target.id === this.workspaceState.get(targetKey(folder)));
    if (selected) return selected;
    const directory = configuredDefaultPath(folder);
    return { label: targetForPath(directory)?.label ?? portablePath(directory), directory };
  }

  async isInTarget(file, alias) {
    const folder = this.active();
    if (!folder) return false;
    const candidates = alias ? [file, alias] : [file];
    try {
      const configured = this.target(folder).directory;
      const matches = root => {
        const parent = skillsDirectory(root, configured);
        // A save can create an unmanaged folder that occupies an installation destination.
        return candidates.some(candidate => {
          if (!contains(parent, candidate)) return false;
          const name = path.relative(parent, candidate).split(path.sep)[0];
          return validInstallationName(process.platform === 'win32' ? name.toLowerCase() : name);
        });
      };
      const workspacePath = folder.uri.fsPath;
      // The editor can open a canonical path while the workspace uses a link to the same root.
      return matches(workspacePath) || matches(await fs.realpath(workspacePath));
    } catch {
      return false;
    }
  }

  async chooseTarget() {
    const folder = this.active() ?? await this.choose();
    if (!folder) return false;
    const directory = configuredDefaultPath(folder);
    const defaultTarget = targetForPath(directory);
    const targets = [
      { label: defaultTarget ? `${defaultTarget.label} (Project Default)` : 'Project Default', directory },
      ...standardTargets.filter(target => target.id !== defaultTarget?.id),
    ];
    const current = this.target(folder);
    const selected = await vscode.window.showQuickPick(targets.map(target => ({
      label: target.label, description: portablePath(target.directory), target,
      detail: samePath(portablePath(target.directory), portablePath(current.directory)) ? 'Current target' : undefined,
    })), { placeHolder: `Choose the skill target for ${folder.name}` });
    if (!selected) return false;
    await this.workspaceState.update(targetKey(folder), selected.target.id);
    return true;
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
    const configured = this.target(folder).directory;
    let parent;
    try {
      parent = skillsDirectory(root, configured);
    } catch (error) {
      return { state: 'conflict', problem: error.message };
    }
    const managed = rows.find(row => row.record.skillId === skill.id && samePath(path.dirname(row.record.destination), parent));
    if (managed) return { ...managed, destination: managed.record.destination };
    const name = manifest.name;
    if (!name || manifest.problem) return { state: 'available' };
    let destination;
    try {
      destination = destinationFor(root, configured, name);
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
    const directory = path.relative(node.record.root, path.dirname(node.record.destination));
    item.description = `${stateLabel[node.state]} · ${targetForPath(directory)?.label ?? portablePath(directory)}`;
    item.tooltip = [node.record.destination, node.problem].filter(Boolean).join('\n');
    item.iconPath = new vscode.ThemeIcon('package');
    item.contextValue = `pluginSkillsProject_${node.state}`;
    if (['installed', 'modified', 'updated'].includes(node.state)) {
      const [command, title] = this.chatAvailable
        ? ['pluginSkills.openInChat', 'Open in Chat']
        : ['pluginSkills.openInstalledSkill', 'Open Installed SKILL.md'];
      item.command = { command, title, arguments: [node] };
    }
    return item;
  }
}

function pickComparisonFile({ record, source, added, removed, modified }) {
  const groups = [
    { label: 'Added to installed copy', files: added },
    { label: 'Removed from installed copy', files: removed },
    { label: 'Modified in installed copy', files: modified, canOpenDiff: true },
  ];
  const picker = vscode.window.createQuickPick();
  picker.title = `Compare ${record.title} with Library Source`;
  picker.placeholder = 'Filter by path or select a modified file to open its diff';
  picker.items = [
    { label: 'Library source (left)', detail: source, alwaysShow: true },
    { label: 'Installed copy (right)', detail: record.destination, alwaysShow: true },
    ...groups.filter(group => group.files.length > 0).flatMap(({ label, files, canOpenDiff }) => [
      { label, kind: vscode.QuickPickItemKind.Separator },
      ...files.map(relative => ({ label: relative, diffPath: canOpenDiff ? relative : undefined })),
    ]),
  ];
  return new Promise(resolve => {
    picker.onDidAccept(() => {
      const relative = picker.selectedItems[0]?.diffPath;
      if (!relative) return;
      resolve(relative);
      picker.hide();
    });
    picker.onDidHide(() => {
      picker.dispose();
      resolve(undefined);
    });
    picker.show();
  });
}

function registerComparisonFileSystem(context, scheme, documents) {
  const changed = new vscode.EventEmitter();
  function readFile(uri) {
    const contents = documents.get(uri.toString());
    if (!contents) throw vscode.FileSystemError.FileNotFound(uri);
    return contents;
  }
  function denyWrite(uri) {
    throw vscode.FileSystemError.NoPermissions(uri);
  }
  context.subscriptions.push(changed, vscode.workspace.registerFileSystemProvider(scheme, {
    onDidChangeFile: changed.event,
    watch: () => new vscode.Disposable(() => {}),
    stat: uri => ({ type: vscode.FileType.File, ctime: 0, mtime: 0, size: readFile(uri).length }),
    readFile,
    readDirectory: uri => { throw vscode.FileSystemError.FileNotFound(uri); },
    createDirectory: denyWrite,
    writeFile: denyWrite,
    delete: denyWrite,
    rename: denyWrite,
  }, { isCaseSensitive: true, isReadonly: true }));
}

function registerProject(context, catalog, project, tree, command, refresh, pickDirectory, pickCategory) {
  let lastChatOpen;
  let chatAvailabilityRequest = 0;
  const comparisonScheme = 'pluginskills-comparison';
  const comparisonDocuments = new Map();
  registerComparisonFileSystem(context, comparisonScheme, comparisonDocuments);

  function showUnavailableSource(source) {
    const message = source ? `The library source is unavailable at ${source}.` : 'This installation has no library source.';
    return vscode.window.showWarningMessage(message);
  }

  function updateContext() {
    const folder = project.active();
    tree.description = folder ? `${folder.name} · ${project.target(folder).label}` : undefined;
    return vscode.commands.executeCommand('setContext', 'pluginSkills.projectNeedsSelection', localRoots().length > 1 && !folder);
  }

  async function updateChatAvailability() {
    const request = ++chatAvailabilityRequest;
    const available = await isChatAvailable(vscode);
    if (request !== chatAvailabilityRequest || available === project.chatAvailable) return;
    project.chatAvailable = available;
    await vscode.commands.executeCommand('setContext', 'pluginSkills.chatAvailable', available);
    project.refresh();
  }

  async function selectedInstallation(node) {
    const { root } = await resolveWorkspaceRoot(project.active());
    if (!root || !node?.record || !samePath(root, node.record.root)) {
      throw new Error('Select an installation in the current project.');
    }
    return node.record;
  }

  async function verifiedInstalledSkillFile(node) {
    const selected = await selectedInstallation(node);
    const record = await getVerifiedInstallation(await catalog.read(), selected);
    const file = path.join(record.destination, 'SKILL.md');
    if (!(await entry(file))?.isFile() || !samePath(file, await fs.realpath(file))) {
      throw new Error('SKILL.md must be a regular file in the selected installation.');
    }
    return vscode.Uri.file(file);
  }

  async function openInstalledSkill(node) {
    const document = await vscode.workspace.openTextDocument(await verifiedInstalledSkillFile(node));
    await vscode.window.showTextDocument(document);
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
      await updateChatAvailability();
    }
  });
  command('selectProject', async () => {
    if (await project.choose()) refresh();
  });
  command('selectTarget', async () => {
    if (await project.chooseTarget()) refresh();
  });
  command('compareInstallation', async node => {
    const { root } = await resolveWorkspaceRoot(project.active());
    if (!root || !node?.record || !samePath(root, node.record.root)) {
      throw new Error('Select an installation in the current project to compare with its library source.');
    }
    const compared = await compareInstallation(catalog, node.record);
    if (compared.unavailable) {
      await showUnavailableSource(compared.source);
      return;
    }
    if (!compared.added.length && !compared.removed.length && !compared.modified.length) {
      await vscode.window.showInformationMessage('No file differences.', {
        modal: true, detail: `Library source: ${compared.source}\nInstalled copy: ${compared.record.destination}`,
      });
      return;
    }
    const relative = await pickComparisonFile(compared);
    if (!relative) return;
    const diff = await readComparisonDiff(catalog, compared, relative);
    if (diff.unavailable) {
      await showUnavailableSource(diff.source);
      return;
    }
    if (diff.library === undefined || diff.installed === undefined) {
      await vscode.window.showInformationMessage(`Cannot open a text diff for ${relative}. A file is binary or its encoding is unsupported.`);
      return;
    }

    // Keep snapshots for the window session so editor history can resolve closed diffs.
    // Repeated comparisons of the same contents reuse the same documents.
    const snapshot = createHash('sha256').update(compared.record.identity).update('\0')
      .update(diff.library).update('\0').update(diff.installed).digest('hex');
    const library = vscode.Uri.from({ scheme: comparisonScheme, authority: `library-${snapshot}`, path: `/${relative}` });
    const installed = library.with({ authority: `installed-${snapshot}` });
    // A BOM makes VS Code decode these snapshots as UTF-8 regardless of files.encoding.
    comparisonDocuments.set(library.toString(), Buffer.from(`\ufeff${diff.library}`));
    comparisonDocuments.set(installed.toString(), Buffer.from(`\ufeff${diff.installed}`));
    await vscode.commands.executeCommand('vscode.diff', library, installed, `${relative} (Library Source ↔ Installed Copy)`);
  });
  command('openInstalledSkill', openInstalledSkill);
  command('revealInstalledSkill', async node => {
    await vscode.commands.executeCommand('revealFileInOS', await verifiedInstalledSkillFile(node));
  });
  command('saveAsNewFavorite', async node => {
    const selected = await selectedInstallation(node);
    const data = await catalog.read();
    await getVerifiedInstallation(data, selected);
    const target = await pickCategory(data, { root: true, placeHolder: 'Choose a folder for the new favorite' });
    if (!target) return;
    await selectedInstallation(node);
    const saved = await vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification, title: `Saving ${selected.title} as a new favorite`, cancellable: true,
    }, async (_, token) => {
      const controller = new AbortController();
      const cancel = () => controller.abort(new vscode.CancellationError());
      const subscription = token.onCancellationRequested(cancel);
      try {
        if (token.isCancellationRequested) cancel();
        return await saveInstallationAsFavorite(catalog, selected, target.id, controller.signal);
      } catch (error) {
        if (!(error instanceof vscode.CancellationError)) throw error;
      } finally {
        subscription.dispose();
      }
    });
    if (saved) refresh();
  });
  command('openInChat', async node => {
    const selected = await selectedInstallation(node);
    const launch = { destination: selected.destination, startedAt: Date.now(), pending: true };
    // A double-click can fire both the single-click and double-click open events.
    if (lastChatOpen?.destination === launch.destination &&
      (lastChatOpen.pending || launch.startedAt - lastChatOpen.startedAt < 1_000)) return;
    lastChatOpen = launch;
    try {
      if (!await openSkillChat(catalog, selected, vscode)) {
        await updateChatAvailability();
        await openInstalledSkill(node);
      }
    } finally {
      launch.pending = false;
    }
  });
  command('install', async node => {
    const active = project.active();
    // A sole remaining root is shown automatically even when the explicit selection is stale.
    const selected = !project.selected || project.selected === active?.uri.toString() ? active : undefined;
    const { root: activeRoot } = await resolveWorkspaceRoot(selected);
    const initial = activeRoot ? { folder: selected, root: activeRoot } : await pickInstallRoot();
    for (let selection = initial; selection; selection = await pickInstallRoot()) {
      const { folder, root } = selection;
      const target = project.target(folder);
      const preview = await previewInstallation(catalog, root, target.directory, node.skill.id);
      const { destination, files, totalBytes } = preview;
      const detail = `Project root: ${root}\nDestination (${target.label}): ${destination}\n` +
        `${files.length.toLocaleString()} ${files.length === 1 ? 'file' : 'files'} · ${totalBytes.toLocaleString()} bytes`;
      let action;
      do {
        action = await vscode.window.showInformationMessage(`Install “${node.title}” in ${folder.name}?`, {
          modal: true, detail,
        }, 'Install', 'Review Files…', 'Change Project…');
        if (action === 'Review Files…') {
          const items = files.map(({ relative }) => ({
            // Quick Pick labels interpret theme icon syntax. Keep filenames literal.
            label: relative.replace(/\$\([A-Za-z0-9-]+(?:~[A-Za-z]+)?\)/gu, '\\$&'),
          }));
          await vscode.window.showQuickPick(items, {
            title: 'Files to Install', placeHolder: 'Filter by relative path or press Esc to return to confirmation',
          });
        }
      } while (action === 'Review Files…');
      if (action === 'Change Project…') continue;
      if (action !== 'Install') return;

      const { root: currentRoot } = await resolveWorkspaceRoot(folder);
      const uri = folder.uri.toString();
      if (!currentRoot || !samePath(root, currentRoot) || !localRoots().some(candidate => candidate.uri.toString() === uri)) {
        continue;
      }
      project.selected = uri;
      try {
        await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Installing ${node.title}`, cancellable: true },
          (_, token) => install(catalog, root, target.directory, node.skill.id, destination, () => {
            if (token.isCancellationRequested) throw new vscode.CancellationError();
          }, preview).catch(error => {
            if (!(error instanceof vscode.CancellationError)) throw error;
          }));
      } finally {
        refresh();
      }
      return;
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
        skillsDirectory(await fs.realpath(folder.uri.fsPath), configuredDefaultPath(folder))));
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
    if (event.affectsConfiguration(chatDisabledSetting)) void updateChatAvailability();
  }));
  return { updateContext, updateChatAvailability, recover };
}

module.exports = { ProjectView, localRoots, registerProject, stateLabel, workspaceSkillPaths };
