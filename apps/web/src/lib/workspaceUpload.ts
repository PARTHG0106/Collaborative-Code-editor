import type { ContentEncoding, FileSystemItem } from '../components/ide/hooks/useFileSystem';

export type CreateItem = (
  name: string, type: FileSystemItem['type'], parentId: string | null, content?: string, encoding?: ContentEncoding,
) => Promise<Pick<FileSystemItem, 'id'> | null>;

export type UploadSource =
  | { name: string; file: () => Promise<File> }
  | { name: string; children: () => Promise<(UploadSource | null)[]> };

export interface UploadTask {
  source: UploadSource;
  parentId: string | null;
  path: string;
}

export interface UploadResult {
  completed: number;
  skipped: number;
  failures: Array<{ task: UploadTask; message: string }>;
}

// Leave room for base64 expansion and JSON fields within the API's 10 MiB limit.
export const MAX_BINARY_UPLOAD_BYTES = 7 * 1024 * 1024;
const TEXT_FILE_NAME = /\.(txt|md|json|[jt]sx?|html?|s?css|py|java|c|cpp|h|hpp|cs|go|rs|rb|php|sql|sh|ya?ml|xml|env|gitignore|ipynb)$/i;
const TEXT_FILE_BASENAME = /^(dockerfile|makefile|procfile|justfile|readme|license|copying|notice)(?:\.|$)/i;

export const fileSource = (file: File): UploadSource => ({ name: file.name, file: async () => file });

function droppedSource(entry: FileSystemEntry): UploadSource | null {
  if (entry.isFile) {
    return {
      name: entry.name,
      file: () => new Promise((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject)),
    };
  }
  if (!entry.isDirectory) return null;
  return {
    name: entry.name,
    children: async () => {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      const children: (UploadSource | null)[] = [];
      // Each call advances the same reader. Only an empty batch signals EOF.
      let batch: FileSystemEntry[];
      do {
        batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
        for (const child of batch) children.push(droppedSource(child));
      } while (batch.length > 0);
      return children;
    },
  };
}

export function droppedSources(transfer: DataTransfer): (UploadSource | null)[] {
  // The drag data store is only readable during the synchronous drop event.
  if (!transfer.items?.length) return Array.from(transfer.files ?? [], fileSource);
  return Array.from(transfer.items, item => {
    const entry = item.webkitGetAsEntry?.();
    if (entry) return droppedSource(entry);
    const file = item.getAsFile?.();
    return file ? fileSource(file) : null;
  });
}

interface DirectoryHandle {
  name: string;
  kind: 'directory';
  values(): AsyncIterable<DirectoryHandle | FileSystemFileHandle>;
}

export async function pickFolder(): Promise<UploadSource> {
  const browser = window as Window & { showDirectoryPicker?: () => Promise<DirectoryHandle> };
  if (!browser.showDirectoryPicker) throw new Error('Folder selection is unavailable. Drop a folder into Explorer instead.');
  function directory(handle: DirectoryHandle): UploadSource {
    return {
      name: handle.name,
      children: async () => {
        const children: UploadSource[] = [];
        for await (const child of handle.values()) {
          children.push(child.kind === 'directory' ? directory(child) : { name: child.name, file: () => child.getFile() });
        }
        return children;
      },
    };
  }
  return directory(await browser.showDirectoryPicker());
}

function readFile(file: File): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.onabort = () => reject(new Error('Reading the file was cancelled.'));
    reader.readAsArrayBuffer(file);
  });
}

function decodeText(bytes: Uint8Array): string | null {
  if (bytes.some(byte => (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13) || byte === 127)) return null;
  try {
    // Retain the UTF-8 BOM, and never replace invalid sequences with U+FFFD.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

async function readUpload(file: File): Promise<[string, ContentEncoding]> {
  const mime = file.type.toLowerCase();
  const textMime = mime.startsWith('text/') || /json|javascript|xml|yaml/.test(mime);
  const knownText = TEXT_FILE_NAME.test(file.name) || TEXT_FILE_BASENAME.test(file.name) || /^\.env(?:\.|$)/i.test(file.name);
  const tryText = !mime || textMime || knownText;
  const sizeError = 'Binary uploads are limited to 7 MiB.';
  if (!tryText && file.size > MAX_BINARY_UPLOAD_BYTES) throw new Error(sizeError);
  if (file.size > 10 * 1024 * 1024) throw new Error('The upload exceeds the 10 MiB request limit.');
  const bytes = new Uint8Array(await readFile(file));
  const text = tryText ? decodeText(bytes) : null;
  if (text !== null) return [text, 'text'];
  if (bytes.byteLength > MAX_BINARY_UPLOAD_BYTES) throw new Error(sizeError);
  return [encodeBase64(bytes), 'binary-base64'];
}

export async function uploadEntries(
  sources: (UploadSource | null)[], parentId: string | null, create: CreateItem,
  previous?: UploadResult, retry?: UploadTask,
): Promise<UploadResult> {
  const result: UploadResult = {
    completed: previous?.completed ?? 0, skipped: previous?.skipped ?? 0,
    failures: previous?.failures.filter(failure => failure.task !== retry) ?? [],
  };

  // Process one item at a time to bound file memory and outstanding requests.
  // Enumerate each folder before creating it, so retrying a failed read never
  // re-creates a folder or children that were already uploaded.
  async function visit(task: UploadTask) {
    const { source, parentId, path } = task;
    try {
      if ('file' in source) {
        const file = await source.file();
        const created = await create(file.name, 'FILE', parentId, ...await readUpload(file));
        if (!created) throw new Error('Could not create the file.');
        result.completed++;
      } else {
        const children = await source.children();
        const folder = await create(source.name, 'FOLDER', parentId);
        if (!folder) throw new Error('Could not create the folder.');
        result.completed++;
        await visitChildren(children, folder.id, path + '/');
      }
    } catch (error) {
      result.failures.push({ task, message: error instanceof Error ? error.message : 'Upload failed.' });
    }
  }

  async function visitChildren(children: (UploadSource | null)[], parentId: string | null, prefix: string) {
    for (const source of children) {
      if (source) await visit({ source, parentId, path: prefix + source.name });
      else result.skipped++;
    }
  }
  if (retry) await visit(retry);
  else await visitChildren(sources, parentId, '');
  return result;
}
