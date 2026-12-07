import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Catalog, Installation } from './catalog';
import { checkedDirectory, fileFingerprint, openRegularFile, portableSegment, samePath, skillEntries } from './filesystem';
import { getVerifiedInstallation, verifyInstallation } from './installations';

type ComparisonSides = { record: Installation; source: string };
type UnavailableSource = { unavailable: true; source?: string };

async function comparisonSides(catalog: Catalog, selected: Installation): Promise<ComparisonSides | UnavailableSource> {
  const data = await catalog.read();
  const record = await getVerifiedInstallation(data, selected);
  const source = data.skills.find(skill => skill.id === record.skillId)?.origin.directory;
  if (!source) return { unavailable: true };
  try {
    if (!samePath(source, await fs.realpath(source))) return { unavailable: true, source };
    const directory = await fs.opendir(source);
    await directory.close();
  } catch {
    return { unavailable: true, source };
  }
  return { record, source };
}

async function filesIn(directory: string): Promise<Set<string>> {
  const files = new Set<string>();
  for await (const { relative, kind } of skillEntries(directory)) {
    if (kind === 'f') files.add(relative);
  }
  return files;
}

async function comparisonFile(directory: string, relative: string): Promise<string> {
  if (!relative.split('/').every(portableSegment)) throw new Error('The comparison path is invalid.');
  const file = path.join(directory, relative);
  await checkedDirectory(directory, path.dirname(file));
  return file;
}

export async function compareInstallation(catalog: Catalog, selected: Installation) {
  const sides = await comparisonSides(catalog, selected);
  if ('unavailable' in sides) return sides;
  const { source, record } = sides;
  const [library, installed] = await Promise.all([filesIn(source), filesIn(record.destination)]);
  const added = [...installed].filter(relative => !library.has(relative)).sort();
  const removed = [...library].filter(relative => !installed.has(relative)).sort();
  const modified: string[] = [];
  for (const relative of [...library].sort()) {
    if (!installed.has(relative)) continue;
    const [left, right] = await Promise.all([source, record.destination].map(async directory =>
      fileFingerprint(await comparisonFile(directory, relative))));
    if (left !== right) modified.push(relative);
  }
  await verifyInstallation(record);
  return { ...sides, added, removed, modified };
}

async function readText(directory: string, relative: string): Promise<string | undefined> {
  const file = await openRegularFile(await comparisonFile(directory, relative));
  try {
    const parts: string[] = [];
    let decoder: TextDecoder | undefined;
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      if (!decoder) {
        const encoding = chunk[0] === 0xff && chunk[1] === 0xfe ? 'utf-16le' :
          chunk[0] === 0xfe && chunk[1] === 0xff ? 'utf-16be' : 'utf-8';
        decoder = new TextDecoder(encoding, { fatal: true });
      }
      let text: string;
      try {
        text = decoder.decode(chunk, { stream: true });
      } catch {
        return;
      }
      if (/[\x00-\x08\x0b\x0e-\x1f\x7f]/u.test(text)) return;
      parts.push(text);
    }
    try {
      parts.push(decoder?.decode() ?? '');
    } catch {
      return;
    }
    return parts.join('');
  } finally {
    await file.close();
  }
}

export async function readComparisonDiff(catalog: Catalog, compared: ComparisonSides, relative: string) {
  const sides = await comparisonSides(catalog, compared.record);
  if ('unavailable' in sides) return sides;
  if (!samePath(sides.source, compared.source)) {
    throw new Error('The library source changed. Run the comparison again.');
  }
  const [library, installed] = await Promise.all([
    readText(sides.source, relative), readText(sides.record.destination, relative),
  ]);
  await verifyInstallation(sides.record);
  return { library, installed };
}
