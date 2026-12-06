const vscode = require('vscode');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { categoryBranch, categoryPath, classify, getCategory, getSkill, removeCategory, saveCategory } = require('./catalog');
const { readSkill, skillTitle } = require('./manifest');
const { createDraft, deleteFavorite } = require('./managed');
const { GitHub } = require('./github');
const { stateLabel } = require('./project');

const compare = (a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' });
const normalized = value => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('es');

function originDetails(origin) {
  if (origin.kind !== 'github') return origin.directory;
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
    const installed = await this.project.snapshot(data, folder);
    const rows = await Promise.all(data.skills.map(async skill => {
      let manifest = await readSkill(skill.origin.directory).catch(error => ({
        name: '', description: '', problem: error.message, unavailable: true,
      }));
      if (manifest.unavailable) manifest = { ...manifest, description: skill.description || '' };
      const installation = await this.project.status(installed, folder, skill, manifest);
      return { skill, manifest, installation, title: skillTitle(skill, manifest) };
    }));
    return { data, rows };
  }

  async getChildren(parent) {
    if (parent && parent.kind !== 'category') return [];
    const { data, rows } = await (this.snapshot ??= this.load());
    const id = parent?.id ?? null;
    const query = normalized(this.query);
    const matches = rows.filter(row => normalized(`${row.title}\n${row.manifest.description}`).includes(query));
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
    if (node.kind === 'message') return new vscode.TreeItem('No se encontraron skills para esta búsqueda.');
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
    item.description = [stateLabel[installation.state], manifest.unavailable ? 'Origen no disponible' : source === 'draft' ? 'Borrador' : ''].filter(Boolean).join(' · ');
    item.tooltip = [title, manifest.description, originDetails(skill.origin), skill.installationName || manifest.name, manifest.problem, installation.destination, installation.problem]
      .filter(Boolean).join('\n');
    item.iconPath = new vscode.ThemeIcon('book');
    item.command = { command: 'pluginSkills.details', title: 'Ver detalles', arguments: [node] };
    return item;
  }
}

async function pickDirectory(label) {
  const [uri] = await vscode.window.showOpenDialog({
    canSelectFiles: false, canSelectFolders: true, canSelectMany: false, openLabel: label,
  }) ?? [];
  if (!uri) return;
  if (uri.scheme !== 'file') throw new Error('Selecciona una carpeta del equipo.');
  return fs.realpath(uri.fsPath);
}

async function pickCategory(data, { exclude = new Set(), root = false, placeHolder } = {}) {
  const items = data.categories.filter(category => !exclude.has(category.id)).map(category => ({
    label: categoryPath(data, category.id), id: category.id,
  })).sort((a, b) => compare(a.label, b.label));
  if (root) items.unshift({ label: 'Raíz de Mi biblioteca', id: null });
  if (!items.length) {
    await vscode.window.showInformationMessage('No hay otra carpeta disponible en la biblioteca.');
    return;
  }
  return vscode.window.showQuickPick(items, { placeHolder });
}

async function selectLocalSkill(label) {
  const directory = await pickDirectory(label);
  if (!directory) return;
  const manifest = await readSkill(directory);
  if (manifest.unavailable || manifest.problem === 'Falta SKILL.md.' || manifest.problem === 'SKILL.md debe ser un archivo de la carpeta.') {
    throw new Error('Selecciona una carpeta que contenga un archivo SKILL.md.');
  }
  return { directory, manifest };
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

  command('search', async () => {
    const value = await vscode.window.showInputBox({ prompt: 'Buscar por título o descripción', value: library.query });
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

  command('newCategory', () => createCategory(null, 'Nombre de la carpeta en la raíz de Mi biblioteca'));
  command('newSubcategory', node => createCategory(node.id, `Nombre de la subcarpeta dentro de «${node.name}»`));
  command('renameCategory', async node => {
    const name = (await vscode.window.showInputBox({ prompt: 'Nombre de la carpeta', value: node.name }))?.trim();
    if (!name) return;
    await catalog.update(data => saveCategory(data, { ...getCategory(data, node.id), name }));
    refresh();
  });
  command('moveCategory', async node => {
    const data = await catalog.read();
    const category = getCategory(data, node.id);
    const exclude = categoryBranch(data, category.id);
    if (category.parent) exclude.add(category.parent);
    const target = await pickCategory(data, { exclude, root: category.parent !== null, placeHolder: 'Mover carpeta a…' });
    if (!target) return;
    await catalog.update(current => saveCategory(current, { ...getCategory(current, node.id), parent: target.id }));
    refresh();
  });
  command('deleteCategory', async node => {
    const action = await vscode.window.showWarningMessage(`¿Eliminar la carpeta «${node.name}» y sus subcarpetas?`, {
      modal: true, detail: 'Las skills sin otra categoría volverán a la raíz de la biblioteca.',
    }, 'Eliminar carpeta');
    if (!action) return;
    await catalog.update(data => removeCategory(data, node.id));
    refresh();
  });
  command('addSkill', async node => {
    const choices = [
      { label: 'Crear localmente', id: 'create' }, { label: 'Vincular carpeta local', id: 'link' },
      { label: 'Importar desde GitHub', id: 'importGitHub' },
    ];
    const choice = await vscode.window.showQuickPick(choices, { placeHolder: 'Añadir skill' });
    if (choice) await vscode.commands.executeCommand(`pluginSkills.${choice.id}`, node);
  });
  command('create', async node => {
    const title = await vscode.window.showInputBox({ prompt: 'Título de la nueva skill' });
    if (!title?.trim()) return;
    const skill = await createDraft(catalog, node?.kind === 'category' ? node.id : null, title);
    refresh();
    await vscode.window.showTextDocument(vscode.Uri.file(path.join(skill.origin.directory, 'SKILL.md')));
  });
  command('importGitHub', async node => {
    const url = (await vscode.window.showInputBox({ prompt: 'URL pública del repositorio o la carpeta de GitHub' }))?.trim();
    if (!url) return;
    const github = new GitHub();
    const progress = (title, run) => vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification, title, cancellable: true,
    }, async (_, token) => {
      const abort = new AbortController();
      const subscription = token.onCancellationRequested(() => abort.abort());
      if (token.isCancellationRequested) abort.abort();
      try {
        return await run(abort.signal);
      } catch (error) {
        if (!abort.signal.aborted) throw error;
      } finally {
        subscription.dispose();
      }
    });
    const source = await progress('Buscando skills en GitHub', signal => github.scan(url, signal));
    if (!source) return;
    const folder = source.folders.length === 1 ? source.folders[0] : (await vscode.window.showQuickPick(source.folders.map(directory => ({
      label: directory || 'Raíz del repositorio', directory,
    })), { placeHolder: 'Elige la carpeta con la skill que quieres importar' }))?.directory;
    if (folder === undefined) return;
    const manifest = await progress('Leyendo SKILL.md', signal => github.preview(source, folder, signal));
    if (!manifest) return;
    const data = await catalog.read();
    let category = node?.kind === 'category' ? node.id : null;
    if (!category && data.categories.length) {
      const target = await pickCategory(data, { root: true, placeHolder: '¿Dónde quieres guardar la skill?' });
      if (!target) return;
      category = target.id;
    }
    const origin = `https://github.com/${source.owner}/${source.repo}/tree/${source.revision}${folder ? `/${folder}` : ''}`;
    const action = await vscode.window.showInformationMessage(`¿Importar «${manifest.name}»?`, {
      modal: true, detail: `${manifest.description}\n${origin}`,
    }, 'Importar');
    if (!action) return;
    const saved = await progress(`Importando ${manifest.name}`, signal => github.save(catalog, category, source, folder, manifest, signal));
    if (saved) refresh();
  });
  command('link', async node => {
    const selected = await selectLocalSkill('Vincular carpeta local');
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
    const selected = await selectLocalSkill('Volver a vincular');
    if (!selected) return;
    await catalog.update(data => {
      if (data.skills.some(skill => skill.id !== node.skill.id && skill.origin.directory === selected.directory)) {
        throw new Error('Esa carpeta ya está vinculada a otra favorita.');
      }
      const skill = getSkill(data, node.skill.id);
      if (skill.origin.kind !== 'linked') throw new Error('Solo se pueden volver a vincular las referencias locales.');
      skill.origin.directory = selected.directory;
      skill.manifestTitle = selected.manifest.name;
      skill.description = selected.manifest.description;
      if (!selected.manifest.problem) skill.installationName ??= selected.manifest.name;
    });
    refresh();
  });
  command('details', async node => {
    const choices = [];
    if (!node.manifest.unavailable) choices.push({ label: 'Editar', id: 'edit' }, { label: 'Mostrar carpeta de la skill', id: 'reveal' });
    else if (node.skill.origin.kind === 'linked') choices.push({ label: 'Volver a vincular', id: 'relink' });
    if (!node.manifest.problem && node.installation.state === 'available') choices.push({ label: 'Instalar', id: 'install' });
    if (['installed', 'modified', 'updated'].includes(node.installation.state)) choices.push({ label: 'Retirar del proyecto', id: 'withdraw' });
    const detail = [node.manifest.description, originDetails(node.skill.origin), node.skill.installationName || node.manifest.name,
      stateLabel[node.installation.state], node.installation.destination, node.manifest.problem].filter(Boolean).join(' · ');
    if (!choices.length) {
      await vscode.window.showInformationMessage(detail, { modal: true });
      return;
    }
    const choice = await vscode.window.showQuickPick(choices.map(item => ({ ...item, detail })), { title: node.title });
    if (choice) await vscode.commands.executeCommand(`pluginSkills.${choice.id}`, node);
  });
  command('reveal', async node => {
    const skill = getSkill(await catalog.read(), node.skill.id);
    await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(path.join(skill.origin.directory, 'SKILL.md')));
  });
  command('edit', async node => {
    const skill = getSkill(await catalog.read(), node.skill.id);
    const manifest = await readSkill(skill.origin.directory);
    if (manifest.unavailable) throw new Error(manifest.problem);
    const file = path.join(skill.origin.directory, 'SKILL.md');
    const entry = await fs.lstat(file);
    if (!entry.isFile() || entry.isSymbolicLink()) throw new Error('SKILL.md debe ser un archivo de la carpeta.');
    await vscode.window.showTextDocument(vscode.Uri.file(file));
  });
  command('renameSkill', async node => {
    const title = (await vscode.window.showInputBox({ prompt: 'Título en la biblioteca', value: node.title }))?.trim();
    if (!title) return;
    await catalog.update(data => { getSkill(data, node.skill.id).title = title; });
    refresh();
  });
  for (const [id, moving] of [['addMembership', false], ['moveMembership', true]]) {
    command(id, async node => {
      const data = await catalog.read();
      const skill = getSkill(data, node.skill.id);
      const target = await pickCategory(data, {
        exclude: new Set(skill.categories), root: moving && !!node.category && skill.categories.length === 1,
        placeHolder: moving ? 'Mover esta aparición a…' : 'Añadir también a…',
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
      ? `Se quitará la referencia a ${skill.origin.directory}.`
      : `Se borrará el directorio ${skill.origin.directory}, incluidos sus archivos de apoyo y ediciones.`;
    const action = await vscode.window.showWarningMessage(`¿Eliminar «${node.title}» de la biblioteca?`, {
      modal: true, detail,
    }, 'Eliminar de la biblioteca');
    if (!action) return;
    await deleteFavorite(catalog, skill);
    refresh();
  });
  return command;
}

async function rememberSavedSkill(catalog, document) {
  if (document.uri.scheme !== 'file' || path.basename(document.uri.fsPath) !== 'SKILL.md') return;
  const directory = path.dirname(document.uri.fsPath);
  const matches = skill => path.relative(skill.origin.directory, directory) === '';
  if (!(await catalog.read()).skills.some(matches)) return;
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

module.exports = { LibraryView, pickDirectory, registerLibrary, rememberSavedSkill };
