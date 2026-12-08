const vscode = require('vscode');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { categoryBranch, categoryPath, classify, getCategory, getSkill, removeCategory, replaceMemberships, saveCategory } = require('./catalog');
const { readLibrarySkill, readSkill, skillTitle } = require('./manifest');
const { createDraft, deleteFavorite } = require('./managed');
const { ExistingGitHubImport, findGitHubImport, GitHub } = require('./github');
const { exportLibrary, restoreLibrary } = require('./library-backup');
const { entry, portableSegment } = require('./filesystem');
const { stateLabel, workspaceSkillPaths } = require('./project');

const compare = (a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' });
const normalized = value => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('es');

function originDetails(origin) {
  if (origin.kind !== 'github') return origin.directory ?? origin.previousDirectory;
  return `${origin.repository}/tree/${origin.revision}${origin.folder ? `/${origin.folder}` : ''}`;
}

class LibraryView {
  changed = new vscode.EventEmitter();
  onDidChangeTreeData = this.changed.event;
  query = '';

  constructor(catalog, project) {
    this.catalog = catalog;
    this.project = project;
  }

  refresh() {
    this.snapshot = undefined;
    this.changed.fire(undefined);
  }

  async load() {
    const data = await this.catalog.read();
    const folder = this.project.active();
    const projectSnapshot = await this.project.snapshot(data, folder);
    const rows = await Promise.all(data.skills.map(async skill => {
      let manifest = await readLibrarySkill(skill).catch(error => ({
        name: '', description: '', problem: error.message, unavailable: true,
      }));
      if (manifest.unavailable) manifest = { ...manifest, description: skill.description || '' };
      const installation = await this.project.status(projectSnapshot, folder, skill, manifest);
      return { skill, manifest, installation, title: skillTitle(skill, manifest) };
    }));
    return { data, rows };
  }

  async getChildren(parent) {
    if (parent && parent.kind !== 'category') return [];
    const { data, rows } = await (this.snapshot ??= this.load());
    const id = parent?.id ?? null;
    const query = normalized(this.query);
    const matches = rows.filter(({ title, manifest, skill }) =>
      normalized([title, manifest.description, skill.privateNote].join('\n')).includes(query));
    if (!parent && query && !matches.length) return [{ kind: 'message' }];
    const folders = data.categories.filter(category => category.parent === id).filter(category => {
      if (!query) return true;
      const branch = categoryBranch(data, category.id);
      return matches.some(row => row.skill.categories.some(member => branch.has(member)));
    }).sort((a, b) => compare(a.name, b.name));
    const skills = matches.filter(row => id === null ? !row.skill.categories.length : row.skill.categories.includes(id));
    return [
      ...folders.map(category => ({ kind: 'category', id: category.id, name: category.name })),
      ...skills.sort((a, b) => compare(a.title, b.title)).map(row => ({ kind: 'skill', category: id, ...row })),
    ];
  }

  getTreeItem(node) {
    if (node.kind === 'message') return new vscode.TreeItem('No skills match this search.');
    if (node.kind === 'category') {
      const item = new vscode.TreeItem(node.name, this.query ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
      item.id = node.id;
      item.iconPath = new vscode.ThemeIcon('folder');
      item.contextValue = 'pluginSkillsCategory';
      return item;
    }
    const { skill, manifest, installation, title, category } = node;
    const item = new vscode.TreeItem(title);
    item.id = `${skill.id}/${category ?? ''}`;
    const source = manifest.unavailable ? (skill.origin.kind === 'linked' ? 'unavailable' : 'missing') : manifest.problem ? 'draft' : 'ready';
    item.contextValue = `pluginSkillsFavorite_${source}_${installation.state}`;
    item.description = [stateLabel[installation.state], manifest.unavailable ? 'Source unavailable' : source === 'draft' ? 'Draft' : ''].filter(Boolean).join(' · ');
    item.tooltip = [title, manifest.description, originDetails(skill.origin), manifest.name || skill.installationName,
      manifest.problem, installation.destination, installation.problem, skill.privateNote && `Private note: ${skill.privateNote}`]
      .filter(Boolean).join('\n');
    item.iconPath = new vscode.ThemeIcon('book');
    item.command = { command: 'pluginSkills.details', title: 'View Details', arguments: [node] };
    return item;
  }
}

async function pickDirectory(label) {
  const [uri] = await vscode.window.showOpenDialog({
    canSelectFiles: false, canSelectFolders: true, canSelectMany: false, openLabel: label,
  }) ?? [];
  if (!uri) return;
  if (uri.scheme !== 'file') throw new Error('Select a local folder.');
  return fs.realpath(uri.fsPath);
}

function categoryChoices(data, ids) {
  return ids.map(id => ({ label: categoryPath(data, id), id })).sort((a, b) => compare(a.label, b.label));
}

async function pickCategory(data, { exclude = new Set(), root = false, placeHolder } = {}) {
  const items = categoryChoices(data, data.categories.map(category => category.id).filter(id => !exclude.has(id)));
  if (root) items.unshift({ label: 'Library Root', id: null });
  if (!items.length) {
    await vscode.window.showInformationMessage('There are no other folders available in the library.');
    return;
  }
  return vscode.window.showQuickPick(items, { placeHolder });
}

async function selectLocalSkill(label) {
  const directory = await pickDirectory(label);
  if (!directory) return;
  const manifest = await readSkill(directory);
  if (manifest.unavailable || manifest.problem === 'SKILL.md is missing.' || manifest.problem === 'SKILL.md must be a regular file in the folder.') {
    throw new Error('Select a folder that contains a SKILL.md file.');
  }
  return { directory, manifest };
}

function libraryProgress(title, run) {
  return vscode.window.withProgress({
    location: vscode.ProgressLocation.Notification, title, cancellable: true,
  }, async (_, token) => {
    const abort = new AbortController();
    const subscription = token.onCancellationRequested(() => abort.abort());
    if (token.isCancellationRequested) abort.abort();
    try {
      return await run(abort.signal);
    } catch (error) {
      if (error.name !== 'AbortError' || !abort.signal.aborted) throw error;
    } finally {
      subscription.dispose();
    }
  });
}

function registerLibrary(context, catalog, library, view, refresh) {
  function command(id, run) {
    context.subscriptions.push(vscode.commands.registerCommand(`pluginSkills.${id}`, async (...args) => {
      try {
        await run(...args);
      } catch (error) {
        void vscode.window.showErrorMessage(`PluginSkills · ${error.message ?? error}`);
      }
    }));
  }

  command('exportLibrary', async () => {
    const parent = await pickDirectory('Choose Library Backup Location');
    if (!parent) return;
    const name = await vscode.window.showInputBox({
      value: 'PluginSkills-library',
      prompt: 'Name of the new backup folder. The backup includes private notes.',
      validateInput: async value => {
        if (!portableSegment(value)) return 'Enter a valid folder name.';
        if (await entry(path.join(parent, value))) return 'A file or folder with that name already exists.';
      },
    });
    if (!name) return;
    const excluded = await workspaceSkillPaths();
    const folder = await libraryProgress('Exporting My Library', signal => exportLibrary(catalog, parent, name, excluded, signal));
    if (folder) void vscode.window.showInformationMessage('Library backup saved to ' + folder);
  });
  command('restoreLibrary', async () => {
    const directory = await pickDirectory('Choose Library Backup Folder');
    if (!directory) return;
    const action = await vscode.window.showInformationMessage('Restore My Library from this backup?', {
      modal: true,
      detail: 'Restore writes to a fresh library in this profile. Use Relink Folder to reconnect linked sources after restore.',
    }, 'Restore Library');
    if (!action) return;
    const restored = await libraryProgress('Restoring My Library', signal => restoreLibrary(catalog, directory, signal));
    if (restored === undefined) return;
    view.description = undefined;
    library.query = '';
    refresh();
    void vscode.window.showInformationMessage('Library backup restored.');
  });

  command('search', async () => {
    const value = await vscode.window.showInputBox({ prompt: 'Search by title, description, or private note', value: library.query });
    if (value === undefined) return;
    library.query = value.trim();
    view.description = library.query || undefined;
    library.refresh();
  });
  command('clearSearch', () => {
    library.query = '';
    view.description = undefined;
    library.refresh();
  });
  async function createCategory(parent, prompt) {
    const name = (await vscode.window.showInputBox({ prompt }))?.trim();
    if (!name) return;
    await catalog.update(data => saveCategory(data, { id: randomUUID(), parent, name }));
    refresh();
  }

  command('newCategory', () => createCategory(null, 'Folder name'));
  command('newSubcategory', node => createCategory(node.id, `Name of the subfolder in “${node.name}”`));
  command('renameCategory', async node => {
    const name = (await vscode.window.showInputBox({ prompt: 'Folder name', value: node.name }))?.trim();
    if (!name) return;
    await catalog.update(data => saveCategory(data, { ...getCategory(data, node.id), name }));
    refresh();
  });
  command('moveCategory', async node => {
    const data = await catalog.read();
    const category = getCategory(data, node.id);
    const exclude = categoryBranch(data, category.id);
    if (category.parent) exclude.add(category.parent);
    const target = await pickCategory(data, { exclude, root: category.parent !== null, placeHolder: 'Move folder to…' });
    if (!target) return;
    await catalog.update(current => saveCategory(current, { ...getCategory(current, node.id), parent: target.id }));
    refresh();
  });
  command('deleteCategory', async node => {
    const action = await vscode.window.showWarningMessage(`Delete “${node.name}” and its subfolders?`, {
      modal: true, detail: 'Skills with no other folders will appear at the top level of the library.',
    }, 'Delete Folder');
    if (!action) return;
    await catalog.update(data => removeCategory(data, node.id));
    refresh();
  });
  command('addSkill', async node => {
    const choices = [
      { label: 'Create Locally', id: 'create' }, { label: 'Link Local Folder', id: 'link' },
      { label: 'Import from GitHub', id: 'importGitHub' },
    ];
    const choice = await vscode.window.showQuickPick(choices, { placeHolder: 'Add Skill' });
    if (choice) await vscode.commands.executeCommand(`pluginSkills.${choice.id}`, node);
  });
  command('create', async node => {
    const title = await vscode.window.showInputBox({ prompt: 'Title of the new skill' });
    if (!title?.trim()) return;
    const skill = await createDraft(catalog, node?.kind === 'category' ? node.id : null, title);
    refresh();
    await vscode.window.showTextDocument(vscode.Uri.file(path.join(skill.origin.directory, 'SKILL.md')));
  });
  async function offerExistingImport(data, skill, category) {
    const open = 'Open Existing';
    const available = data.categories.filter(folder => !skill.categories.includes(folder.id));
    const addHere = available.some(folder => folder.id === category);
    const add = addHere ? 'Add to This Folder' : 'Also Add to…';
    const action = await vscode.window.showInformationMessage('This GitHub skill revision is already in your library.', {
      modal: true, detail: originDetails(skill.origin),
    }, open, ...(available.length ? [add] : []));
    if (action === open) await vscode.commands.executeCommand('pluginSkills.edit', { skill });
    if (action === add) {
      if (!addHere) {
        await vscode.commands.executeCommand('pluginSkills.addMembership', { skill });
        return;
      }
      await catalog.update(current => classify(current, skill.id, category));
      refresh();
    }
  }
  command('importGitHub', async node => {
    const url = (await vscode.window.showInputBox({ prompt: 'URL of a public GitHub repository or folder' }))?.trim();
    if (!url) return;
    const github = new GitHub();
    const source = await libraryProgress('Searching GitHub for skills', signal => github.scan(url, signal));
    if (!source) return;
    const folder = source.folders.length === 1 ? source.folders[0] : (await vscode.window.showQuickPick(source.folders.map(directory => ({
      label: directory || 'Repository root', directory,
    })), { placeHolder: 'Choose the folder containing the skill to import' }))?.directory;
    if (folder === undefined) return;
    const destination = node?.kind === 'category' ? node.id : null;
    const data = await catalog.read();
    const existing = findGitHubImport(data, source, folder);
    if (existing) {
      await offerExistingImport(data, existing, destination);
      return;
    }
    const manifest = await libraryProgress('Reading SKILL.md', signal => github.preview(source, folder, signal));
    if (!manifest) return;
    let category = destination;
    if (!category && data.categories.length) {
      const target = await pickCategory(data, { root: true, placeHolder: 'Where do you want to save the skill?' });
      if (!target) return;
      category = target.id;
    }
    const origin = `https://github.com/${source.owner}/${source.repo}/tree/${source.revision}${folder ? `/${folder}` : ''}`;
    const action = await vscode.window.showInformationMessage(`Import “${manifest.name}”?`, {
      modal: true, detail: `${manifest.description}\n${origin}`,
    }, 'Import');
    if (!action) return;
    try {
      const saved = await libraryProgress(`Importing ${manifest.name}`, signal => github.save(catalog, category, source, folder, manifest, signal));
      if (saved) refresh();
    } catch (error) {
      if (!(error instanceof ExistingGitHubImport)) throw error;
      const current = await catalog.read();
      const imported = findGitHubImport(current, source, folder);
      if (!imported) throw new Error('The existing import was removed. Try importing the skill again.');
      await offerExistingImport(current, imported, category);
    }
  });
  command('link', async node => {
    const selected = await selectLocalSkill('Link Local Folder');
    if (!selected) return;
    await catalog.update(data => {
      const category = node?.kind === 'category' ? getCategory(data, node.id).id : null;
      const existing = data.skills.find(skill => skill.origin.kind === 'linked' && skill.origin.directory === selected.directory);
      if (existing) {
        if (category !== null) classify(data, existing.id, category);
        return;
      }
      data.skills.push({ id: randomUUID(), origin: { kind: 'linked', directory: selected.directory }, categories: category ? [category] : [],
        manifestTitle: selected.manifest.name, description: selected.manifest.description,
        installationName: selected.manifest.problem ? undefined : selected.manifest.name });
    });
    refresh();
  });
  command('relink', async node => {
    const selected = await selectLocalSkill('Relink Folder');
    if (!selected) return;
    await catalog.update(data => {
      if (data.skills.some(skill => skill.id !== node.skill.id && skill.origin.directory === selected.directory)) {
        throw new Error('That folder is already linked to another library entry.');
      }
      const skill = getSkill(data, node.skill.id);
      if (skill.origin.kind !== 'linked') throw new Error('Only linked local folders can be relinked.');
      skill.origin = { kind: 'linked', directory: selected.directory };
      skill.manifestTitle = selected.manifest.name;
      skill.description = selected.manifest.description;
      if (!selected.manifest.problem) skill.installationName ??= selected.manifest.name;
    });
    refresh();
  });
  command('details', async node => {
    const data = await catalog.read();
    const skill = getSkill(data, node.skill.id);
    const choices = [];
    if (!node.manifest.unavailable) choices.push({ label: 'Edit', id: 'edit' }, { label: 'Show Skill Folder', id: 'reveal' });
    else if (node.skill.origin.kind === 'linked') choices.push({ label: 'Relink Folder', id: 'relink' });
    choices.push({ label: 'Edit Private Note', id: 'editPrivateNote' });
    if (!node.manifest.problem && node.installation.state === 'available') choices.push({ label: 'Install', id: 'install' });
    if (['installed', 'modified', 'updated'].includes(node.installation.state)) choices.push({ label: 'Remove from Project', id: 'withdraw' });
    choices.push({ label: 'Edit Folder Memberships…', id: 'editMemberships' });
    const detail = [node.manifest.description, originDetails(node.skill.origin), node.manifest.name || node.skill.installationName,
      stateLabel[node.installation.state], node.installation.destination, node.manifest.problem,
      skill.privateNote && `Private note: ${skill.privateNote}`].filter(Boolean).join(' · ');
    const folders = categoryChoices(data, skill.categories);
    const choice = await vscode.window.showQuickPick([
      ...choices.map(item => ({ ...item, detail })),
      { label: 'Folder Memberships', kind: vscode.QuickPickItemKind.Separator },
      ...(folders.length ? folders : [{ label: 'Library Root' }]).map(({ label }) => ({ label, id: 'editMemberships' })),
    ], { title: node.title });
    if (choice?.id) await vscode.commands.executeCommand(`pluginSkills.${choice.id}`, node);
  });
  command('reveal', async node => {
    const skill = getSkill(await catalog.read(), node.skill.id);
    if (skill.origin.directory === null) throw new Error('Use Relink Folder to select the local source.');
    await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(path.join(skill.origin.directory, 'SKILL.md')));
  });
  command('edit', async node => {
    const skill = getSkill(await catalog.read(), node.skill.id);
    const manifest = await readLibrarySkill(skill);
    if (manifest.unavailable) throw new Error(manifest.problem);
    const file = path.join(skill.origin.directory, 'SKILL.md');
    const entry = await fs.lstat(file);
    if (!entry.isFile() || entry.isSymbolicLink()) throw new Error('SKILL.md must be a regular file in the folder.');
    await vscode.window.showTextDocument(vscode.Uri.file(file));
  });
  command('renameSkill', async node => {
    const title = (await vscode.window.showInputBox({ prompt: 'Title in the library', value: node.title }))?.trim();
    if (!title) return;
    await catalog.update(data => { getSkill(data, node.skill.id).title = title; });
    refresh();
  });
  command('editPrivateNote', async node => {
    const { id } = node.skill;
    const skill = getSkill(await catalog.read(), id);
    const value = await vscode.window.showInputBox({
      title: 'Edit Private Note',
      prompt: 'Stored only in My Library. Clear the field to remove the note.',
      value: skill.privateNote ?? '',
    });
    if (value === undefined) return;
    const note = value.trim();
    await catalog.update(data => {
      const current = getSkill(data, id);
      if (note) current.privateNote = note;
      else delete current.privateNote;
    });
    refresh();
  });
  command('editMemberships', async node => {
    const data = await catalog.read();
    const skill = getSkill(data, node.skill.id);
    if (!data.categories.length) {
      await vscode.window.showInformationMessage('Create a folder in My Library to change folder memberships.');
      return;
    }
    const items = categoryChoices(data, data.categories.map(category => category.id)).map(item => ({
      ...item, picked: skill.categories.includes(item.id),
    }));
    const selected = await vscode.window.showQuickPick(items, {
      title: 'Edit Folder Memberships',
      placeHolder: 'Select folders. Clear all selections for Library Root.',
      canPickMany: true,
    });
    if (selected === undefined) return;
    await catalog.update(current => replaceMemberships(current, skill.id, selected.map(item => item.id), skill.categories));
    refresh();
  });
  for (const [id, moving] of [['addMembership', false], ['moveMembership', true]]) {
    command(id, async node => {
      const data = await catalog.read();
      const skill = getSkill(data, node.skill.id);
      const target = await pickCategory(data, {
        exclude: new Set(skill.categories), root: moving && !!node.category && skill.categories.length === 1,
        placeHolder: moving ? 'Move this entry to…' : 'Also add to…',
      });
      if (!target) return;
      await catalog.update(current => classify(current, skill.id, target.id, moving ? node.category : undefined));
      refresh();
    });
  }
  command('removeMembership', async node => {
    await catalog.update(data => classify(data, node.skill.id, null, node.category));
    refresh();
  });
  command('deleteSkill', async node => {
    const skill = getSkill(await catalog.read(), node.skill.id);
    const detail = skill.origin.kind === 'linked'
      ? 'The library entry will be removed. Files in the original folder will be kept.'
      : `This will delete ${skill.origin.directory}, including its supporting files and edits.`;
    const action = await vscode.window.showWarningMessage(`Delete “${node.title}” from the library?`, {
      modal: true, detail,
    }, 'Delete from Library');
    if (!action) return;
    await deleteFavorite(catalog, skill);
    refresh();
  });
  return command;
}

async function rememberSavedSkill(catalog, data, file) {
  if (path.basename(file) !== 'SKILL.md') return;
  const directory = path.dirname(file);
  const matches = skill => skill.origin.directory && path.relative(skill.origin.directory, directory) === '';
  if (!data.skills.some(matches)) return;
  const manifest = await readSkill(directory);
  if (manifest.unavailable) return;
  await catalog.update(data => {
    for (const skill of data.skills.filter(matches)) {
      skill.manifestTitle = manifest.name;
      skill.description = manifest.description;
      if (!manifest.problem) skill.installationName ??= manifest.name;
    }
  });
}

module.exports = { LibraryView, pickCategory, pickDirectory, registerLibrary, rememberSavedSkill };
