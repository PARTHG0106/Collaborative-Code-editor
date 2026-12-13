import type { FileSystemItem } from '../hooks/useFileSystem';

export const RESULT_LIMIT = 200;
export type SearchDocument = { id: string; content: string };
export type SearchQuery = { query: string; useRegex: boolean };
export type SearchResults = {
  results: { id: string; matches: { line: number; text: string }[] }[];
  count: number;
  error: string;
};

export const emptySearch: SearchResults = { results: [], count: 0, error: '' };

export function searchableFiles(files: FileSystemItem[]): SearchDocument[] {
  const documents: SearchDocument[] = [];
  for (const file of files) {
    if (file.type !== 'FILE' || !file.content || file.contentEncoding === 'binary-base64') continue;
    documents.push({ id: file.id, content: file.content });
  }
  return documents;
}

// The worker keeps a folded copy of each revision it has searched. A miss
// needs no line allocations, and editing a document drops only its own copy.
type IndexedDocument = SearchDocument & { folded?: string };

export type SearchRequest =
  | { type: 'update'; documents: SearchDocument[] }
  | { type: 'search'; ids: string[]; query: string; useRegex: boolean };

export class SearchIndex {
  private documents = new Map<string, IndexedDocument>();

  update(changes: SearchDocument[]) {
    for (const document of changes) this.documents.set(document.id, { ...document });
  }

  search({ ids, query, useRegex }: Extract<SearchRequest, { type: 'search' }>) {
    const keep = new Set(ids);
    for (const id of this.documents.keys()) {
      if (!keep.has(id)) this.documents.delete(id);
    }
    const scan = scanDocuments(ids.map(id => this.documents.get(id)!), { query, useRegex }, true);
    let step = scan.next();
    while (!step.done) step = scan.next();
    return step.value;
  }
}

// Browsers without worker support can pause the same scan between slices.
// Do not split the whole document into lines up front, even on a broad match.
export function* scanDocuments(
  documents: IndexedDocument[], { query, useRegex }: SearchQuery, index = false,
): Generator<void, SearchResults> {
  let pattern: RegExp | undefined;
  try {
    if (useRegex) pattern = new RegExp(query, 'i');
  } catch {
    return { ...emptySearch, error: 'Invalid regular expression. Check brackets and special characters.' };
  }
  const needle = query.toLowerCase();
  const search: SearchResults = { ...emptySearch, results: [] };
  let budget = 32_768;
  for (const doc of documents) {
    const { id, content } = doc;
    if (index && !pattern) {
      doc.folded ??= content.toLowerCase();
      if (!doc.folded.includes(needle)) continue;
    }
    const matches: { line: number; text: string }[] = [];
    let start = 0;
    let line = 1;
    while (start <= content.length) {
      const newline = content.indexOf('\n', start);
      const end = newline === -1 ? content.length : newline;
      const text = content.slice(start, end);
      if (pattern ? pattern.test(text) : text.toLowerCase().includes(needle)) {
        matches.push({ line, text: text.trim().slice(0, 512) });
        search.count++;
        if (search.count === RESULT_LIMIT) break;
      }
      budget -= end - start + 1;
      if (budget <= 0) {
        yield;
        budget = 32_768;
      }
      start = end + 1;
      line++;
    }
    if (matches.length) search.results.push({ id, matches });
    if (search.count === RESULT_LIMIT) break;
  }
  return search;
}
