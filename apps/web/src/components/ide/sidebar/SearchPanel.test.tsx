import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SearchPanel } from './SearchPanel';
import type { FileSystemItem } from '../hooks/useFileSystem';
import { SearchIndex, type SearchRequest, type SearchResults } from './workspaceSearch';

const item = (id: string, name: string, content: string | null, parentId: string | null = null, type: FileSystemItem['type'] = 'FILE'): FileSystemItem => ({ id, name, content, parentId, type, workspaceId: 'workspace', createdAt: '', updatedAt: '' });
const files = [
  item('src', 'src', null, null, 'FOLDER'),
  item('tests', 'tests', null, null, 'FOLDER'),
  item('source', 'index.ts', 'first line\n  const target = 1;\nlast line', 'src'),
  item('test', 'index.ts', 'test TARGET\nsecond target', 'tests'),
];

function mockWorkers() {
  vi.useFakeTimers();
  const workers: SearchWorker[] = [];
  class SearchWorker {
    constructor() { workers.push(this); }
    private index = new SearchIndex();
    onmessage?: (response: { data: SearchResults }) => void;
    terminate = vi.fn();
    respond = () => {};
    postMessage = vi.fn((request: SearchRequest) => {
      if (request.type === 'update') {
        this.index.update(request.documents);
      } else {
        const deliver = this.onmessage!;
        this.respond = () => deliver({ data: this.index.search(request) });
      }
    });
  }
  vi.stubGlobal('Worker', SearchWorker);
  return workers;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const advance = (ms = 100) => act(() => { vi.advanceTimersByTime(ms); });

describe('SearchPanel', () => {
  it('cancels obsolete queries and rejects late replies after a new query or clear', () => {
    const workers = mockWorkers();
    const panel = render(<SearchPanel files={files} onOpenFile={vi.fn()} />);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 't' } });
    fireEvent.change(input, { target: { value: 'target' } });
    advance();
    expect(workers).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent('Searching');
    fireEvent.change(input, { target: { value: 'first' } });
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    advance();
    act(() => workers[1].respond());
    act(() => workers[0].respond());
    expect(screen.getByRole('status')).toHaveTextContent('1 matching line in 1 file');
    expect(screen.getByRole('button', { name: 'src/index.ts, line 1: first line' })).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'last' } });
    expect(screen.queryByRole('button', { name: /first line/ })).not.toBeInTheDocument();
    advance();
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    act(() => workers[1].respond());
    expect(screen.getByRole('status')).toHaveTextContent('Find text across this workspace');
    expect(workers[1].terminate).toHaveBeenCalledOnce();
    panel.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('indexes only changed text and navigates to the latest buffer, even when timestamps match', () => {
    const workers = mockWorkers();
    const onOpenFile = vi.fn();
    const binary = { ...item('image', 'image.bin', 'target'), contentEncoding: 'binary-base64' as const };
    const panel = render(<SearchPanel files={[...files, binary]} onOpenFile={onOpenFile} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'target' } });
    advance();
    const worker = workers[0];
    act(() => worker.respond());
    expect(screen.getByRole('status')).toHaveTextContent('3 matching lines in 2 files');
    expect(worker.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ ids: ['source', 'test'] }));
    worker.postMessage.mockClear();

    const draft = { ...files[2], name: 'renamed.ts', content: 'unsaved TARGET' };
    panel.rerender(<SearchPanel files={[files[0], draft]} onOpenFile={onOpenFile} />);
    expect(screen.queryByRole('button', { name: /index.ts/ })).not.toBeInTheDocument();
    advance();
    expect(workers).toHaveLength(1);
    expect(worker.postMessage).toHaveBeenCalledWith({
      type: 'update', documents: [{ id: draft.id, content: draft.content }],
    });
    act(() => worker.respond());
    fireEvent.click(screen.getByRole('button', { name: 'src/renamed.ts, line 1: unsaved TARGET' }));
    expect(onOpenFile).toHaveBeenCalledWith(draft, 1);
    worker.postMessage.mockClear();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'missing' } });
    advance();
    expect(worker.postMessage).toHaveBeenCalledOnce();
    act(() => worker.respond());
    expect(screen.getByRole('status')).toHaveTextContent('No results found');
    panel.unmount();
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it('terminates a stalled worker and can search again', () => {
    const workers = mockWorkers();
    render(<SearchPanel files={files} onOpenFile={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Use regular expression' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'target' } });
    advance(5100);
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    expect(screen.getByRole('alert')).toHaveTextContent('Search timed out');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '^first' } });
    advance();
    act(() => workers[1].respond());
    expect(screen.getByRole('status')).toHaveTextContent('1 matching line in 1 file');
  });

  it('labels duplicate files by their paths and sends the matching one-based line to the editor', () => {
    const onOpenFile = vi.fn();
    render(<SearchPanel files={files} onOpenFile={onOpenFile} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Search file contents' }), { target: { value: 'target' } });
    expect(screen.getByRole('status')).toHaveTextContent('3 matching lines in 2 files');
    fireEvent.click(screen.getByRole('button', { name: 'src/index.ts, line 2: const target = 1;' }));
    expect(onOpenFile).toHaveBeenLastCalledWith(files[2], 2);
    fireEvent.click(screen.getByRole('button', { name: 'tests/index.ts, line 1: test TARGET' }));
    expect(onOpenFile).toHaveBeenLastCalledWith(files[3], 1);
    fireEvent.click(screen.getByRole('button', { name: 'src/index.ts (1)' }));
    expect(onOpenFile).toHaveBeenLastCalledWith(files[2]);
  });

  it('keeps text search available if browser workers are blocked', () => {
    vi.stubGlobal('Worker', undefined);
    render(<SearchPanel files={files} onOpenFile={vi.fn()} />);
    const toggle = screen.getByRole('button', { name: 'Use regular expression' });
    fireEvent.click(toggle);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'target' } });
    expect(screen.getByRole('alert')).toHaveTextContent('require a background worker');
    fireEvent.click(toggle);
    expect(screen.getByRole('status')).toHaveTextContent('3 matching lines in 2 files');
  });

  it('announces invalid regular expressions and recovers when the pattern is corrected or cleared', () => {
    const workers = mockWorkers();
    render(<SearchPanel files={files} onOpenFile={vi.fn()} />);
    const input = screen.getByRole('textbox', { name: 'Search file contents' });
    const toggle = screen.getByRole('button', { name: 'Use regular expression' });
    fireEvent.change(input, { target: { value: '[' } });
    fireEvent.click(toggle);
    advance();
    act(() => workers[0].respond());
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('Invalid regular expression');
    fireEvent.change(input, { target: { value: '^test target$' } });
    advance();
    act(() => workers[0].respond());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('1 matching line in 1 file');
    expect(screen.getByRole('button', { name: 'tests/index.ts, line 1: test TARGET' })).toBeInTheDocument();

    const clear = screen.getByRole('button', { name: 'Clear search' });
    clear.focus();
    fireEvent.click(clear);
    expect(input).toHaveFocus();
    expect(input).toHaveValue('');
    expect(input).toHaveAttribute('aria-invalid', 'false');
    expect(screen.getByRole('status')).toHaveTextContent('Find text across this workspace');
  });

  it('caps broad searches with guidance and still lets the last displayed result open', () => {
    const manyLines = item('many', 'large.txt', Array.from({ length: 205 }, (_, index) => `target ${index + 1}`).join('\n'));
    const onOpenFile = vi.fn();
    render(<SearchPanel files={[manyLines]} onOpenFile={onOpenFile} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'target' } });
    expect(screen.getByRole('status')).toHaveTextContent('200+ matching lines');
    expect(screen.getByRole('status')).toHaveTextContent('Narrow your search');
    expect(screen.queryByRole('button', { name: 'large.txt, line 201: target 201' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'large.txt, line 200: target 200' }));
    expect(onOpenFile).toHaveBeenCalledWith(manyLines, 200);
  });
});
