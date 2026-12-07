import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Catalog, CatalogData, Skill } from './catalog';
import { portableSegment } from './filesystem';
import { addManaged } from './managed';
import { Manifest, parseManifest } from './manifest';

interface TreeEntry {
  path: string;
  type: 'blob' | 'tree' | 'commit';
  mode: string;
  sha: string;
  size?: number;
}

export interface GitHubSource {
  owner: string;
  repo: string;
  revision: string;
  folders: string[];
  entries: TreeEntry[];
}

interface GitHubLocation {
  owner: string;
  repo: string;
  tree: string[];
}

const gitSha = /^[a-f0-9]{40}$/u;

function repositoryUrl(source: GitHubSource): string {
  return `https://github.com/${source.owner}/${source.repo}`.toLowerCase();
}

export function findGitHubImport(data: CatalogData, source: GitHubSource, folder: string): Skill | undefined {
  const repository = repositoryUrl(source);
  return data.skills.find(({ origin }) => origin.kind === 'github' &&
    origin.repository.toLowerCase() === repository && origin.folder === folder && origin.revision === source.revision);
}

export class ExistingGitHubImport extends Error {
  constructor() {
    super('This GitHub skill revision is already in your library.');
  }
}

export function parseGitHubUrl(input: string): GitHubLocation {
  let url: URL;
  let parts: string[];
  const invalid = new Error('Enter the HTTPS URL of a public GitHub repository or a folder inside it.');
  try {
    url = new URL(input);
    parts = url.pathname.replace(/^\/|\/$/gu, '').split('/').map(segment => decodeURIComponent(segment));
  } catch {
    throw invalid;
  }
  const [owner, rawRepo, kind, ...tree] = parts;
  const repo = rawRepo?.replace(/\.git$/u, '');
  if (url.origin !== 'https://github.com' || url.username || url.password || !/^[a-z0-9-]+$/iu.test(owner) ||
    !repo || !/^[a-z0-9_.-]+$/iu.test(repo) || !portableSegment(repo) ||
    (parts.length > 2 && (kind !== 'tree' || !tree.length || tree.some(part => !part || /[\\\u0000-\u001f]/u.test(part))))) {
    throw invalid;
  }
  return { owner, repo, tree };
}

class GitHubError extends Error {
  constructor(readonly status: number) {
    super(status === 403 || status === 429 ? 'GitHub rate-limited the request. Try again later.' :
      `GitHub returned HTTP ${status}. Check the repository, revision, and folder.`);
  }
}

function gitFile(entry: TreeEntry): boolean {
  return entry.type === 'blob' && ['100644', '100755'].includes(entry.mode);
}

export class GitHub {
  constructor(private readonly request: typeof fetch = fetch) {}

  private async get(url: string, signal?: AbortSignal): Promise<Response> {
    const timeout = AbortSignal.timeout(25_000);
    let response: Response;
    try {
      response = await this.request(url, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        redirect: 'error',
        headers: { 'User-Agent': 'PluginSkills' },
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new Error('Could not connect to GitHub. Check your connection and try again.', { cause: error });
    }
    if (!response.ok) throw new GitHubError(response.status);
    return response;
  }

  async scan(input: string, signal?: AbortSignal): Promise<GitHubSource> {
    const { owner, repo, tree } = parseGitHubUrl(input);
    const repository = `https://api.github.com/repos/${owner}/${repo}`;
    const api = async <T>(suffix = ''): Promise<T> => (await this.get(`${repository}${suffix}`, signal)).json() as Promise<T>;
    const commit = async (ref: string) => {
      const result = await api<{ sha: string; commit: { tree: { sha: string } } }>(`/commits/${encodeURIComponent(ref)}`);
      if (!gitSha.test(result.sha) || !gitSha.test(result.commit?.tree?.sha)) throw new Error('GitHub returned an invalid revision.');
      return result;
    };
    let revision: string | undefined;
    let root: string | undefined;
    let folder = '';
    if (tree.length === 0) {
      const repositoryInfo = await api<{ default_branch: string; private: boolean }>();
      if (repositoryInfo.private || !repositoryInfo.default_branch) throw new Error('Select a public repository with files.');
      const result = await commit(repositoryInfo.default_branch);
      revision = result.sha;
      root = result.commit.tree.sha;
    } else {
      for (let length = tree.length; length > 0; length--) {
        try {
          const result = await commit(tree.slice(0, length).join('/'));
          revision = result.sha;
          root = result.commit.tree.sha;
          folder = tree.slice(length).join('/');
          break;
        } catch (error) {
          if (!(error instanceof GitHubError) || ![404, 422].includes(error.status)) throw error;
        }
      }
    }
    if (!revision || !root) throw new Error('Could not find the revision specified in the URL.');
    const getTree = (sha: string, recursive: boolean) =>
      api<{ tree: TreeEntry[]; truncated: boolean }>(`/git/trees/${sha}${recursive ? '?recursive=1' : ''}`);
    // A folder URL narrows the listing even if the full repository tree is too large.
    let selectedTree = root;
    if (folder) {
      for (const segment of folder.split('/')) {
        const listing = await getTree(selectedTree, false);
        const child = listing.tree.find(item => item.path === segment && item.type === 'tree');
        if (!child || !gitSha.test(child.sha)) throw new Error('Could not find the folder specified in the URL.');
        selectedTree = child.sha;
      }
    }
    const listing = await getTree(selectedTree, true);
    if (listing.truncated) throw new Error('GitHub returned an incomplete file list. Try using a URL for a more specific folder.');
    const entries = listing.tree.map(item => ({ ...item, path: folder ? `${folder}/${item.path}` : item.path }));
    const folders = entries.filter(item => path.posix.basename(item.path) === 'SKILL.md' && gitFile(item))
      .map(item => path.posix.dirname(item.path)).map(item => item === '.' ? '' : item).sort();
    if (!folders.length) throw new Error('No folder with a SKILL.md file was found at that location.');
    return { owner, repo, revision, folders, entries };
  }

  private async file(source: GitHubSource, item: TreeEntry, signal?: AbortSignal): Promise<Buffer> {
    if (!gitFile(item) || !gitSha.test(item.sha) || !Number.isSafeInteger(item.size) || item.size! < 0) {
      throw new Error(`GitHub returned an unsupported file. ${item.path}`);
    }
    const key = item.path.split('/').map(encodeURIComponent).join('/');
    const response = await this.get(`https://raw.githubusercontent.com/${source.owner}/${source.repo}/${source.revision}/${key}`, signal);
    const buffer = Buffer.from(await response.arrayBuffer());
    const sha = createHash('sha1').update(`blob ${buffer.length}\0`).update(buffer).digest('hex');
    if (sha !== item.sha || buffer.length !== item.size) throw new Error(`The file does not match the selected revision. ${item.path}`);
    return buffer;
  }

  async preview(source: GitHubSource, folder: string, signal?: AbortSignal): Promise<Manifest> {
    const manifestPath = folder ? `${folder}/SKILL.md` : 'SKILL.md';
    const item = source.entries.find(entry => entry.path === manifestPath);
    if (!source.folders.includes(folder) || !item) throw new Error('Select a folder with a SKILL.md file.');
    const manifest = parseManifest((await this.file(source, item, signal)).toString('utf8'));
    if (manifest.problem) throw new Error(manifest.problem);
    return manifest;
  }

  async save(
    catalog: Catalog, category: string | null, source: GitHubSource, folder: string, manifest: Manifest, signal?: AbortSignal,
  ): Promise<Skill> {
    if (!source.folders.includes(folder) || manifest.problem) throw new Error('Select a valid skill.');
    const repository = repositoryUrl(source);
    const requireNewImport = (data: CatalogData) => {
      if (findGitHubImport(data, source, folder)) throw new ExistingGitHubImport();
    };
    signal?.throwIfAborted();
    requireNewImport(await catalog.read());
    return addManaged(catalog, category, directory => ({ installationName: manifest.name,
      manifestTitle: manifest.name, description: manifest.description,
      origin: { kind: 'github', directory, repository, folder, revision: source.revision },
    }), async directory => {
      const prefix = folder ? `${folder}/` : '';
      const entries = source.entries.filter(item => item.path.startsWith(prefix));
      const names = new Set<string>();
      for (const item of entries) {
        const relative = item.path.slice(prefix.length);
        const segments = relative.split('/');
        const normalized = relative.normalize('NFC').toLowerCase();
        if (segments.some(segment => !portableSegment(segment) || segment.toLowerCase() === '.git') || names.has(normalized)) {
          throw new Error(`Unsupported GitHub path. ${relative}`);
        }
        if (item.type !== 'tree' && !gitFile(item)) throw new Error(`The folder contains a link or submodule. ${relative}`);
        names.add(normalized);
      }
      for (const item of entries) {
        signal?.throwIfAborted();
        const target = path.join(directory, ...item.path.slice(prefix.length).split('/'));
        if (item.type === 'tree') await fs.mkdir(target, { recursive: true });
        else {
          await fs.mkdir(path.dirname(target), { recursive: true });
          const file = await this.file(source, item, signal);
          await fs.writeFile(target, file, { flag: 'wx', mode: item.mode === '100755' ? 0o755 : 0o644 });
        }
      }
      signal?.throwIfAborted();
    }, signal, requireNewImport);
  }
}
