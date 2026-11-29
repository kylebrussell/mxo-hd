/**
 * The install from `<input type="file" webkitdirectory>`, for browsers without showDirectoryPicker (Firefox, Safari):
 * the chosen folder arrives as a flat list of lazy File objects with `webkitRelativePath`s; File.slice() reads byte
 * ranges without loading whole packs, as with the directory handle. Permission lasts for the page only.
 *
 *   const fs = await pickInstallFolder();      // opens the folder chooser (needs a user gesture)
 *   const fs = new FileListFS(input.files!);   // or from an input you made
 */
import type { ByteSource, InstallFS } from '../vfs';

export interface FileLike { readonly name: string; readonly size: number; readonly webkitRelativePath?: string; slice(start?: number, end?: number): Blob }

export class FileListFS implements InstallFS {
  private files = new Map<string, FileLike>();
  label = '';

  /**
   * From a FileList (webkitRelativePath), or from [path inside the install, file] pairs: what a worker gets, since
   * File objects clone to workers but their webkitRelativePath does not.
   */
  constructor(list: ArrayLike<FileLike> | Iterable<FileLike> | [string, FileLike][]) {
    const arr = Array.from(list as ArrayLike<FileLike | [string, FileLike]>);
    if (arr.length && Array.isArray(arr[0])) {
      for (const [p, f] of arr as [string, FileLike][]) this.files.set(norm(p), f);
      this.label = `chosen folder (${this.files.size} files)`;
      return;
    }
    this.fromList(arr as FileLike[]);
  }

  /** [path, file] pairs for a worker. */
  entries(): [string, FileLike][] { return [...this.files]; }

  private fromList(arr: FileLike[]): void {
    // webkitRelativePath is "<chosen folder>/<path inside it>". If the user chose the folder above MxO (or the
    // install has a nested MxO folder), the root is where rezmap.ltb is.
    const rel = (f: FileLike) => (f.webkitRelativePath || f.name).replace(/\\/g, '/');
    const rez = arr.map(rel).filter((p) => /(^|\/)rezmap\.ltb$/i.test(p)).sort((a, b) => a.length - b.length)[0];
    const prefix = rez ? rez.slice(0, rez.length - 'rezmap.ltb'.length) : (rel(arr[0] ?? { name: '' } as FileLike).split('/')[0] + '/');
    for (const f of arr) {
      const p = rel(f);
      if (!p.toLowerCase().startsWith(prefix.toLowerCase())) continue;
      this.files.set(p.slice(prefix.length).toLowerCase(), f);
    }
    this.label = `${prefix.replace(/\/$/, '') || 'folder'} (chosen folder, ${this.files.size} files)`;
  }

  get size(): number { return this.files.size; }
  has(path: string): boolean { return this.files.has(norm(path)); }

  async open(path: string): Promise<ByteSource> {
    const f = this.files.get(norm(path));
    if (!f) throw new Error(`not found: ${path}`);
    return {
      size: f.size,
      async read(offset, length) { return new Uint8Array(await f.slice(offset, offset + length).arrayBuffer()); },
    };
  }
}

const norm = (p: string) => p.replace(/\\/g, '/').split('/').filter(Boolean).join('/').toLowerCase();

/** Does this browser have the File System Access directory picker? */
export const hasDirectoryPicker = () => typeof window !== 'undefined' && 'showDirectoryPicker' in window;

/**
 * The folder chooser that works here: showDirectoryPicker where it exists (unless `forceInput`), else a hidden
 * `<input webkitdirectory>`. Resolves with the files, or null if the user cancelled.
 */
export async function pickInstallFolder(opts: { forceInput?: boolean; directoryHandle?: (dir: FileSystemDirectoryHandle) => InstallFS } = {}): Promise<InstallFS | null> {
  if (hasDirectoryPicker() && !opts.forceInput && opts.directoryHandle) {
    try { return opts.directoryHandle(await (window as any).showDirectoryPicker({ mode: 'read' })); } catch (e) { if ((e as Error).name === 'AbortError') return null; throw e; }
  }
  const input = document.createElement('input');
  input.type = 'file';
  (input as any).webkitdirectory = true;
  input.setAttribute('webkitdirectory', ''); input.setAttribute('directory', '');
  input.multiple = true;
  input.style.display = 'none';
  document.body.append(input);
  try {
    const files = await new Promise<FileList | null>((resolve) => {
      input.addEventListener('change', () => resolve(input.files), { once: true });
      input.addEventListener('cancel', () => resolve(null), { once: true });
      input.click();
    });
    if (!files || !files.length) return null;
    const fs = new FileListFS(files);
    if (!fs.has('rezmap.ltb')) throw new Error('that folder has no rezmap.ltb: choose the MxO folder of your install');
    return fs;
  } finally { input.remove(); }
}
