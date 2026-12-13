import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { FileSystemItem } from '../hooks/useFileSystem';
import type { CreateItem } from '../../../lib/workspaceUpload';
import { ExplorerPanel } from './ExplorerPanel';

const folder: FileSystemItem = {
  id: 'src', name: 'src', type: 'FOLDER', content: null, parentId: null,
  workspaceId: 'workspace', createdAt: '', updatedAt: '',
};
const file: FileSystemItem = {
  ...folder, id: 'main', name: 'main.ts', type: 'FILE', content: 'export {}', parentId: 'src',
};

function Harness({ initialExpanded = false, onCreateFile = vi.fn(), onSelectFile = vi.fn(), canModify = true }: {
  initialExpanded?: boolean;
  onCreateFile?: CreateItem;
  onSelectFile?: (item: FileSystemItem) => void;
  canModify?: boolean;
}) {
  const [expanded, setExpanded] = useState(new Set(initialExpanded ? ['src'] : []));
  return (
    <ExplorerPanel
      files={[folder, file]} filesLoading={false} activeFileId={file.id}
      expandedFolders={expanded} canModify={canModify} onSelectFile={onSelectFile}
      onToggleFolder={id => setExpanded(current => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
      })}
      onCreateFile={onCreateFile} onRenameFile={vi.fn()} onDeleteFile={vi.fn()}
    />
  );
}

describe('ExplorerPanel', () => {
  it.each([
    ['file', 'FILE', false], ['file', 'FILE', true],
    ['folder', 'FOLDER', false], ['folder', 'FOLDER', true],
  ] as const)('opens the new %s field for %s (initially expanded %s)', async (name, type, expanded) => {
    const create = vi.fn(async () => ({ id: 'new' }));
    render(<Harness initialExpanded={expanded} onCreateFile={create} />);
    const trigger = screen.getByRole('button', { name: 'New ' + name + ' in src' });
    fireEvent.click(trigger);
    const input = screen.getByRole('textbox', { name: 'New ' + name + ' name' });
    expect(input).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Folder src' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('main.ts')).toBeVisible();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(trigger).toHaveFocus();
    expect(create).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    const nextInput = screen.getByRole('textbox');
    fireEvent.change(nextInput, { target: { value: 'new' } });
    fireEvent.keyDown(nextInput, { key: 'Enter' });
    fireEvent.keyDown(nextInput, { key: 'Enter' });
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    expect(create).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledWith('new', type, 'src');
  });

  it('uses native, focusable buttons for disclosure and opening files, with sibling actions', async () => {
    const select = vi.fn();
    render(<Harness onSelectFile={select} />);
    const disclosure = screen.getByRole('button', { name: 'Folder src' });
    expect(disclosure).toBeInstanceOf(HTMLButtonElement);
    expect(disclosure.tabIndex).toBe(0);
    expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(disclosure, { detail: 0 });
    expect(disclosure).toHaveAttribute('aria-expanded', 'true');
    const button = screen.getByRole('button', { name: 'File main.ts' });
    expect(button).toBeInstanceOf(HTMLButtonElement);
    expect(button.tabIndex).toBe(0);
    expect(button).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(button, { detail: 0 });
    expect(select).toHaveBeenCalledWith(file);
    const rename = screen.getByRole('button', { name: 'Rename main.ts' });
    expect(button).not.toContainElement(rename);
    fireEvent.click(rename);
    const input = screen.getByRole('textbox', { name: 'Rename main.ts' });
    expect(input).toHaveFocus();
    expect(input.closest('button')).toBeNull();
    fireEvent.keyDown(input, { key: 'Escape' });
    await waitFor(() => expect(rename).toHaveFocus());
    expect(select).toHaveBeenCalledOnce();
  });

  it('reports completed, skipped and failed items, and retries only the failed file', async () => {
    const create = vi.fn(async (name: string) => ({ id: name }));
    create.mockRejectedValueOnce(new Error('Offline'));
    const { container } = render(<Harness onCreateFile={create} />);
    const items = ['retry.txt', 'ok.txt'].map(name => ({ getAsFile: () => new File(['text'], name) }));
    fireEvent.drop(container.querySelector('.ide-sidebar-body')!, { dataTransfer: { items: [...items, {}] } });
    const summary = await screen.findByRole('alert');
    expect(summary).toHaveTextContent('Imported 1 item. Skipped 1 unsupported item. 1 failed.');
    expect(summary).toHaveTextContent('retry.txt: Offline');
    fireEvent.click(screen.getByRole('button', { name: 'Retry retry.txt' }));
    await screen.findByText(/Imported 2 items/);
    expect(create.mock.calls.map(([name]) => name)).toEqual(['retry.txt', 'ok.txt', 'retry.txt']);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('prevents viewer uploads even through the drop target', () => {
    const create = vi.fn();
    const { container } = render(<Harness onCreateFile={create} canModify={false} />);
    const read = vi.fn();
    fireEvent.drop(container.querySelector('.ide-sidebar-body')!, { dataTransfer: { items: [{ webkitGetAsEntry: read }] } });
    expect(read).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
});
