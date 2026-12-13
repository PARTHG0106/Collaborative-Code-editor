import React, { useEffect, useRef, useState } from 'react';
import {
  Folder, File, FilePlus, FolderPlus, ChevronDown, ChevronRight,
  Edit2, Trash2, Upload, FolderUp, Download, Loader2
} from 'lucide-react';
import type { FileSystemItem } from '../hooks/useFileSystem';
import {
  droppedSources, fileSource, pickFolder, uploadEntries,
  type CreateItem, type UploadResult, type UploadSource, type UploadTask,
} from '../../../lib/workspaceUpload';
import './ExplorerPanel.css';

interface ExplorerPanelProps {
  files: FileSystemItem[];
  filesLoading: boolean;
  activeFileId: string | null;
  expandedFolders: Set<string>;
  canModify: boolean;
  onSelectFile: (file: FileSystemItem) => void;
  onToggleFolder: (id: string) => void;
  onCreateFile: CreateItem;
  onRenameFile: (id: string, name: string) => void;
  onDeleteFile: (id: string) => void;
  onDownloadWorkspace?: () => void;
  onDownloadFile?: (id: string) => void;
  downloading?: string | null;
}

export const ExplorerPanel: React.FC<ExplorerPanelProps> = ({
  files, filesLoading, activeFileId, expandedFolders, canModify,
  onSelectFile, onToggleFolder, onCreateFile, onRenameFile, onDeleteFile,
  onDownloadWorkspace, onDownloadFile, downloading = null
}) => {
  const [isDragging, setIsDragging] = useState(false);
  const [newItemType, setNewItemType] = useState<'FILE' | 'FOLDER' | null>(null);
  const [newItemParentId, setNewItemParentId] = useState<string | null>(null);
  const [newItemName, setNewItemName] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadResult, setUploadResult] = useState<UploadResult | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renamingName, setRenamingName] = useState('');
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const createInputRef = useRef<HTMLInputElement>(null);
  const createTriggerRef = useRef<HTMLButtonElement | null>(null);
  const createRequestRef = useRef(false);
  const uploadRequestRef = useRef(false);
  const renameReturnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (newItemType && !creating) createInputRef.current?.focus();
  }, [newItemType, newItemParentId, creating]);

  const runUpload = async (sources: (UploadSource | null)[], parentId: string | null, retry?: UploadTask) => {
    if (!canModify || uploadRequestRef.current || (!sources.length && !retry)) return;
    uploadRequestRef.current = true;
    setUploading(true);
    setUploadError(null);
    if (!retry) setUploadResult(null);
    try {
      const next = await uploadEntries(sources, parentId, onCreateFile, retry ? uploadResult ?? undefined : undefined, retry);
      setUploadResult(next);
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : 'Import failed. Try the upload again.');
    } finally {
      uploadRequestRef.current = false;
      setUploading(false);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files;
    if (!selected || !canModify) return;
    const sources = Array.from(selected, fileSource);
    void runUpload(sources, getActiveFolderId());
    e.target.value = '';
  };

  const getActiveFolderId = () => {
    const activeItem = files.find(f => f.id === activeFileId);
    if (activeItem) {
      return activeItem.type === 'FOLDER' ? activeItem.id : activeItem.parentId;
    }
    return null;
  };

  const handleFolderUpload = async () => {
    if (!canModify || uploadRequestRef.current) return;
    const parentId = getActiveFolderId();
    try {
      const source = await pickFolder();
      await runUpload([source], parentId);
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setUploadError(err instanceof Error ? err.message : 'Could not open the folder.');
      }
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    if (canModify && !uploadRequestRef.current) setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    // Capture directory entries synchronously before the browser clears the
    // drag data store, then enumerate all nested readEntries batches.
    if (!canModify || uploadRequestRef.current) return;
    try {
      const sources = droppedSources(e.dataTransfer);
      void runUpload(sources, getActiveFolderId());
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : 'Could not read the dropped files.');
    }
  };

  const startCreate = (type: 'FILE' | 'FOLDER', parentId: string | null, trigger: HTMLButtonElement) => {
    if (createRequestRef.current) return;
    if (parentId && !expandedFolders.has(parentId)) onToggleFolder(parentId);
    createTriggerRef.current = trigger;
    createInputRef.current?.focus();
    setCreateError(null);
    setNewItemType(type);
    setNewItemParentId(parentId);
    setNewItemName('');
  };

  const cancelCreate = () => {
    setNewItemType(null);
    setCreateError(null);
    createTriggerRef.current?.focus();
  };

  const commitCreate = async () => {
    if (!canModify || createRequestRef.current || !newItemName.trim() || !newItemType) return;
    createRequestRef.current = true;
    setCreating(true);
    try {
      const item = await onCreateFile(newItemName.trim(), newItemType, newItemParentId);
      if (!item) throw new Error('Could not create item.');
      setNewItemType(null);
      setCreateError(null);
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : 'Could not create item.');
    } finally {
      createRequestRef.current = false;
      setCreating(false);
    }
  };

  const renderInlineInput = () => (
    <div className="ide-tree-node" style={{ paddingLeft: 12 }}>
      <div className="ide-tree-node-info">
        {newItemType === 'FILE' ? <File size={14} style={{ color: 'var(--ide-accent)' }} /> : <Folder size={14} style={{ color: 'var(--ide-warning)' }} />}
        <input
          ref={createInputRef}
          className="ide-tree-inline-input"
          aria-label={newItemType === 'FILE' ? 'New file name' : 'New folder name'}
          value={newItemName}
          onChange={e => setNewItemName(e.target.value)}
          placeholder={newItemType === 'FILE' ? 'file.txt' : 'folder_name'}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || creating) return;
            if (e.key === 'Enter' || e.key === 'Escape') {
              e.stopPropagation();
              e.preventDefault();
              if (e.key === 'Enter') void commitCreate();
              else cancelCreate();
            }
          }}
          readOnly={creating}
          onBlur={() => { if (!createRequestRef.current) { setNewItemType(null); setCreateError(null); } }}
        />
      </div>
    </div>
  );

  const renderTree = (parentId: string | null, depth: number): React.ReactNode => {
    const items = files.filter(f => f.parentId === parentId);
    return items.map(item => {
      const isFolder = item.type === 'FOLDER';
      const isExpanded = expandedFolders.has(item.id);
      const isSelected = activeFileId === item.id;

      return (
        <div key={item.id}>
          <div
            className={`ide-tree-node ${isSelected ? 'selected' : ''}`}
            style={{ paddingLeft: `${depth * 16 + 8}px` }}
          >
            <button
              type="button"
              className="ide-tree-node-main"
              aria-label={`${isFolder ? 'Folder' : 'File'} ${item.name}`}
              aria-expanded={isFolder ? isExpanded : undefined}
              aria-pressed={!isFolder ? isSelected : undefined}
              hidden={renamingId === item.id}
              title={item.name}
              onClick={() => isFolder ? onToggleFolder(item.id) : onSelectFile(item)}
            >
              {isFolder ? (
                <>
                  {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  <Folder size={14} style={{ color: 'var(--ide-warning)' }} />
                </>
              ) : (
                <File size={14} style={{ color: 'var(--ide-accent)', marginLeft: 14 }} />
              )}
              <span className="ide-tree-node-name">{item.name}</span>
            </button>
            {canModify && renamingId === item.id && (
              <input
                className="ide-tree-inline-input"
                aria-label={`Rename ${item.name}`}
                value={renamingName}
                onChange={e => setRenamingName(e.target.value)}
                autoFocus
                onKeyDown={e => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === 'Enter' && renamingName.trim()) {
                    void Promise.resolve(onRenameFile(item.id, renamingName.trim()))
                      .catch(error => setCreateError(error instanceof Error ? error.message : 'Could not rename item.'));
                  } else if (e.key !== 'Escape') return;
                  e.stopPropagation();
                  e.preventDefault();
                  setRenamingId(null);
                  const trigger = renameReturnRef.current;
                  queueMicrotask(() => trigger?.focus());
                }}
                onBlur={() => setRenamingId(null)}
              />
            )}

            {(canModify || (!isFolder && onDownloadFile)) && (
              <div className="ide-tree-node-actions" hidden={renamingId === item.id}>
                {!isFolder && onDownloadFile && (
                  <button type="button" className="ide-icon-btn" title={`Download ${item.name}`} aria-label={`Download ${item.name}`} disabled={!!downloading || filesLoading || uploading} onClick={() => onDownloadFile(item.id)}>
                    {downloading === item.id ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : <Download size={12} aria-hidden="true" />}
                  </button>
                )}
                {canModify && isFolder && (
                  <>
                    <button type="button" className="ide-icon-btn" title="New File" aria-label={`New file in ${item.name}`} onClick={e => startCreate('FILE', item.id, e.currentTarget)}>
                      <FilePlus size={12} />
                    </button>
                    <button type="button" className="ide-icon-btn" title="New Folder" aria-label={`New folder in ${item.name}`} onClick={e => startCreate('FOLDER', item.id, e.currentTarget)}>
                      <FolderPlus size={12} />
                    </button>
                  </>
                )}
                {canModify && <button type="button" className="ide-icon-btn" title="Rename" aria-label={`Rename ${item.name}`} onClick={e => {
                  renameReturnRef.current = e.currentTarget;
                  setCreateError(null);
                  setRenamingId(item.id);
                  setRenamingName(item.name);
                }}>
                  <Edit2 size={12} />
                </button>}
                {canModify && <button className="ide-icon-btn danger" title="Delete" aria-label={`Delete ${item.name}`} onClick={() => { if (window.confirm('Delete this item?')) onDeleteFile(item.id); }}>
                  <Trash2 size={12} />
                </button>}
              </div>
            )}
          </div>

          {canModify && isFolder && isExpanded && newItemType && newItemParentId === item.id && (
            <div style={{ paddingLeft: `${(depth + 1) * 16 + 8}px` }}>
              {renderInlineInput()}
            </div>
          )}
          {isFolder && isExpanded && renderTree(item.id, depth + 1)}
        </div>
      );
    });
  };

  return (
    <>
      <div className="ide-sidebar-header">
        <span className="ide-sidebar-title">Explorer</span>
        <div className="ide-sidebar-actions">
          {canModify && <>
            <button className="ide-icon-btn" title="New File" onClick={e => startCreate('FILE', null, e.currentTarget)}>
              <FilePlus size={14} />
            </button>
            <button className="ide-icon-btn" title="New Folder" onClick={e => startCreate('FOLDER', null, e.currentTarget)}>
              <FolderPlus size={14} />
            </button>
            <button className="ide-icon-btn" title="Upload Files" disabled={uploading} onClick={() => fileInputRef.current?.click()}>
              <Upload size={14} />
            </button>
            <button className="ide-icon-btn" title="Upload Folder" disabled={uploading} onClick={handleFolderUpload}>
              <FolderUp size={14} />
            </button>
          </>}
          {onDownloadWorkspace && <button type="button" className="ide-icon-btn" title="Download workspace ZIP, including current editor changes" aria-label="Download workspace ZIP" disabled={!!downloading || filesLoading || uploading} onClick={onDownloadWorkspace}>
            {downloading === 'workspace' ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Download size={14} aria-hidden="true" />}
          </button>}
        </div>
      </div>
      <input
        type="file"
        multiple
        ref={fileInputRef}
        hidden
        disabled={!canModify || uploading}
        onChange={handleFileUpload}
      />
      <div
        className="ide-sidebar-body"
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        style={{
          border: isDragging ? '2px dashed var(--ide-accent)' : 'none',
          backgroundColor: isDragging ? 'var(--ide-hover)' : 'transparent'
        }}
      >
        {(uploading || uploadResult || uploadError || createError) && (
          <div className="ide-upload-status" role={uploadResult?.failures.length || uploadError || createError ? 'alert' : 'status'} aria-live="polite">
            {uploading ? <div>Importing files…</div> : null}
            {uploadResult && !uploading && (
              <div>
                Imported {uploadResult.completed} item{uploadResult.completed === 1 ? '' : 's'}.
                {uploadResult.skipped > 0 ? ` Skipped ${uploadResult.skipped} unsupported item${uploadResult.skipped === 1 ? '' : 's'}.` : ''}
                {uploadResult.failures.length > 0 ? ` ${uploadResult.failures.length} failed.` : ''}
              </div>
            )}
            {createError && <div>{createError}</div>}
            {uploadError && <div>{uploadError}</div>}
            {uploadResult?.failures.map(({ task, message }, index) => (
              <div className="ide-upload-failure" key={task.path + index}>
                <span>{task.path}: {message}</span>
                <button type="button" className="ide-upload-retry" aria-label={`Retry ${task.path}`} disabled={uploading || !canModify} onClick={() => void runUpload([], task.parentId, task)}>
                  Retry
                </button>
              </div>
            ))}
            {!uploading && <button type="button" className="ide-upload-retry" onClick={() => {
              setUploadResult(null);
              setUploadError(null);
              setCreateError(null);
            }}>Dismiss</button>}
          </div>
        )}
        {filesLoading && !files.length && !newItemType ? (
          <div className="ide-tree-empty">Loading files...</div>
        ) : (
          <>
            {canModify && newItemType && newItemParentId === null && renderInlineInput()}
            {files.length === 0 && !newItemType ? (
              <div className="ide-tree-empty">
                No files yet. Create a file to start coding.
              </div>
            ) : (
              renderTree(null, 0)
            )}
          </>
        )}
      </div>
    </>
  );
};
