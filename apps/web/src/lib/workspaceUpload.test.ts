import { afterEach, describe, expect, it, vi } from 'vitest';
import { droppedSources, fileSource, MAX_BINARY_UPLOAD_BYTES, uploadEntries, type UploadSource } from './workspaceUpload';

afterEach(() => { vi.restoreAllMocks(); });

function fileEntry(file: File) {
  return {
    name: file.name,
    isFile: true,
    isDirectory: false,
    file: (success: (value: File) => void) => success(file),
  } as unknown as FileSystemFileEntry;
}

function directoryEntry(name: string, batches: FileSystemEntry[][]) {
  const readEntries = vi.fn((success: (entries: FileSystemEntry[]) => void) => success(batches.shift() ?? []));
  const entry = {
    name,
    isFile: false,
    isDirectory: true,
    createReader: () => ({ readEntries }),
  } as unknown as FileSystemDirectoryEntry;
  return { entry, readEntries };
}

describe('workspace uploads', () => {
  it('drains every readEntries batch recursively and imports each file once', async () => {
    const first = fileEntry(new File(['first'], 'first.txt', { type: 'text/plain' }));
    const second = fileEntry(new File([Uint8Array.from([0, 1, 2, 255])], 'model.onnx', { type: 'application/octet-stream' }));
    const inner = directoryEntry('nested', [[second], []]);
    const root = directoryEntry('source', [[first], [inner.entry], []]);
    const transfer = {
      items: [{ webkitGetAsEntry: () => root.entry }],
      files: [],
    } as unknown as DataTransfer;
    const create = vi.fn(async (name: string) => ({ id: name }));

    const result = await uploadEntries(droppedSources(transfer), null, create);

    expect(root.readEntries).toHaveBeenCalledTimes(3);
    expect(inner.readEntries).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ completed: 4, skipped: 0, failures: [] });
    expect(create.mock.calls).toEqual([
      ['source', 'FOLDER', null],
      ['first.txt', 'FILE', 'source', 'first', 'text'],
      ['nested', 'FOLDER', 'source'],
      ['model.onnx', 'FILE', 'nested', 'AAEC/w==', 'binary-base64'],
    ]);
  });

  it('restarts a failed directory read without duplicating earlier batches or successful siblings', async () => {
    const one = fileEntry(new File(['1'], 'one.txt'));
    const two = fileEntry(new File(['2'], 'two.txt'));
    const readEntries = vi.fn()
      .mockImplementationOnce(success => success([one]))
      .mockImplementationOnce((_success, reject) => reject(new Error('Read interrupted')));
    const createReader = vi.fn()
      .mockReturnValueOnce({ readEntries })
      .mockReturnValueOnce({ readEntries: directoryEntry('dir', [[one], [two], []]).readEntries });
    const dir = { name: 'dir', isDirectory: true, createReader };
    const sources = droppedSources({ items: [{ webkitGetAsEntry: () => dir }] } as unknown as DataTransfer);
    const create = vi.fn(async (name: string) => ({ id: name }));
    const first = await uploadEntries([...sources, fileSource(new File(['other'], 'other.txt'))], 'parent', create);
    expect(first.completed).toBe(1);
    expect(first.failures).toMatchObject([{ task: { path: 'dir' }, message: 'Read interrupted' }]);
    const retried = await uploadEntries([], null, create, first, first.failures[0].task);
    expect(retried).toEqual({ completed: 4, skipped: 0, failures: [] });
    expect(create.mock.calls).toEqual([
      ['other.txt', 'FILE', 'parent', 'other', 'text'],
      ['dir', 'FOLDER', 'parent'],
      ['one.txt', 'FILE', 'dir', '1', 'text'],
      ['two.txt', 'FILE', 'dir', '2', 'text'],
    ]);
  });

  it('reports a binary upload beyond the API limit before reading it or sending a request', async () => {
    const large = new File([], 'weights.onnx', { type: 'application/octet-stream' });
    Object.defineProperty(large, 'size', { value: MAX_BINARY_UPLOAD_BYTES + 1 });
    const read = vi.spyOn(FileReader.prototype, 'readAsArrayBuffer');
    const create = vi.fn();
    const result = await uploadEntries([fileSource(large)], null, create);
    expect(result.failures).toMatchObject([{ task: { path: 'weights.onnx' }, message: 'Binary uploads are limited to 7 MiB.' }]);
    expect(read).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('retains unknown-extension binary bytes in explicit base64 form', async () => {
    const file = new File([Uint8Array.from([0, 1, 2, 255])], 'weights.unknown', { type: 'application/octet-stream' });
    const create = vi.fn(async () => ({ id: 'binary' }));
    await uploadEntries([{ name: file.name, file: async () => file }], null, create);
    expect(create).toHaveBeenCalledWith('weights.unknown', 'FILE', null, 'AAEC/w==', 'binary-base64');
  });

  it('preserves a text file containing literal data URL syntax as ordinary text', async () => {
    const content = 'data:image/png;base64,AAECA/8=';
    const file = new File([content], 'notes.txt', { type: 'text/plain' });
    const create = vi.fn(async () => ({ id: 'text' }));
    await uploadEntries([{ name: file.name, file: async () => file }], null, create);
    expect(create).toHaveBeenCalledWith('notes.txt', 'FILE', null, content, 'text');
  });

  it('reports a failed item and retries only that item without recreating its parent folder', async () => {
    const file = new File(['contents'], 'retry.txt', { type: 'text/plain' });
    const source: UploadSource = {
      name: 'src',
      children: async () => [{ name: file.name, file: async () => file }],
    };
    let fail = true;
    const create = vi.fn(async (name: string, type: string) => {
      if (name === file.name && fail) {
        fail = false;
        throw new Error('temporary failure');
      }
      return { id: type === 'FOLDER' ? 'folder-id' : 'file-id' };
    });

    const first = await uploadEntries([source], null, create);
    expect(first.completed).toBe(1);
    expect(first.failures).toHaveLength(1);
    expect(first.failures[0].task.path).toBe('src/retry.txt');
    const retried = await uploadEntries([], null, create, first, first.failures[0].task);

    expect(retried).toMatchObject({ completed: 2, skipped: 0, failures: [] });
    expect(create.mock.calls.filter(([name]) => name === 'src')).toHaveLength(1);
    expect(create.mock.calls.filter(([name]) => name === 'retry.txt')).toHaveLength(2);
  });
});
