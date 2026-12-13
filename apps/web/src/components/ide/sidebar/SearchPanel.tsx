import React, { useState, useMemo, useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import type { FileSystemItem } from '../hooks/useFileSystem';
import { getFilePath } from '../filePaths';
import { RESULT_LIMIT, emptySearch, searchableFiles, type SearchResults } from './workspaceSearch';
import { WorkspaceSearchRunner } from './WorkspaceSearchRunner';

interface SearchPanelProps {
  files: FileSystemItem[];
  onOpenFile: (file: FileSystemItem, lineNumber?: number) => void;
}

export const SearchPanel: React.FC<SearchPanelProps> = ({ files, onOpenFile }) => {
  const [query, setQuery] = useState('');
  const [useRegex, setUseRegex] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const [runner] = useState(() => new WorkspaceSearchRunner());
  const documents = useMemo(() => searchableFiles(files), [files]);
  const byId = useMemo(() => new Map(files.map(file => [file.id, file])), [files]);
  const request = useMemo(() => ({ documents, query, useRegex }), [documents, query, useRegex]);
  const [completed, setCompleted] = useState<{ request: typeof request; search: SearchResults }>();

  useEffect(() => () => runner.dispose(), [runner]);
  useEffect(() => {
    if (!request.query.trim()) {
      setCompleted(undefined);
      return;
    }
    return runner.run(request, search => setCompleted({ request, search }));
  }, [request, runner]);

  // Hide obsolete matches immediately, including when only the file contents
  // changed and a previous search has already finished.
  const pending = !!query.trim() && completed?.request !== request;
  const search = completed?.request === request ? completed.search : emptySearch;
  const results = useMemo(() => search.results.map(({ id, matches }) => {
    const file = byId.get(id)!;
    return { file, path: getFilePath(file, files), matches };
  }), [search, files, byId]);

  return (
    <>
      <div className="ide-sidebar-header"><span className="ide-sidebar-title">Search</span></div>
      <div className="ide-search-panel">
        <div className="ide-search-inputs">
          <div className="ide-search-row">
            <input ref={inputRef} autoFocus className="ide-input" aria-label="Search file contents" aria-invalid={!!search.error} aria-describedby="file-search-status" placeholder="Search file contents…" value={query} onChange={event => setQuery(event.target.value)} />
            {query && <button className="ide-icon-btn" aria-label="Clear search" onClick={() => { setQuery(''); inputRef.current?.focus(); }}><X size={14} /></button>}
            <button className="ide-icon-btn" title="Use regular expression" aria-label="Use regular expression" aria-pressed={useRegex} onClick={() => setUseRegex(value => !value)} style={{ color: useRegex ? 'var(--ide-accent)' : undefined }}>.*</button>
          </div>
          <p id="file-search-status" role={search.error ? 'alert' : 'status'} className="ide-help-text">
            {search.error || (!query.trim() ? 'Find text across this workspace. Select a result to jump to its line.' : pending ? 'Searching…' : search.count === 0 ? 'No results found. Try a different search.' : `${search.count}${search.count >= RESULT_LIMIT ? '+' : ''} matching ${search.count === 1 ? 'line' : 'lines'} in ${results.length} ${results.length === 1 ? 'file' : 'files'}${search.count >= RESULT_LIMIT ? ' · Narrow your search to see more.' : ''}`)}
          </p>
        </div>
        <div className="ide-search-results ide-sidebar-body" aria-busy={pending}>
          {results.map(({ file, path, matches }) => (
            <div key={file.id} className="ide-search-file-group">
              <button type="button" className="ide-search-file-name" onClick={() => onOpenFile(file)} title={path}>{path} ({matches.length})</button>
              {matches.map(match => (
                <button type="button" key={match.line} className="ide-search-match" onClick={() => onOpenFile(file, match.line)} title={match.text} aria-label={`${path}, line ${match.line}: ${match.text.substring(0, 120)}`}>
                  <span style={{ color: 'var(--ide-text-muted)', marginRight: 8 }}>{match.line}</span>{match.text.substring(0, 120) || '(empty line)'}
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>
    </>
  );
};
