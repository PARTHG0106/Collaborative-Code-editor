import {
  emptySearch, scanDocuments, type SearchDocument, type SearchQuery, type SearchRequest, type SearchResults,
} from './workspaceSearch';

type Request = SearchQuery & { documents: SearchDocument[] };

/** One panel owns one worker. Only an idle worker can be reused. */
export class WorkspaceSearchRunner {
  private worker?: Worker;
  private indexed = new Map<string, string>();

  dispose() {
    this.worker?.terminate();
    this.worker = undefined;
    this.indexed.clear();
  }

  run({ documents, query, useRegex }: Request, publish: (result: SearchResults) => void) {
    let active = true;
    let scheduled: ReturnType<typeof setTimeout>;
    let deadline: ReturnType<typeof setTimeout>;
    const finish = (result: SearchResults) => {
      if (!active) return;
      active = false;
      clearTimeout(deadline);
      clearTimeout(scheduled);
      if (this.worker) this.worker.onmessage = this.worker.onerror = this.worker.onmessageerror = null;
      publish(result);
    };

    // Literal scans can yield between slices. A single RegExp.test cannot be
    // interrupted on the main thread, so never retry a worker's regex there.
    const fallback = () => {
      if (!active) return;
      this.dispose();
      clearTimeout(scheduled);
      if (useRegex) {
        return finish({ ...emptySearch, error: 'Regular expressions require a background worker. Turn off regular expressions to search for text.' });
      }
      const scan = scanDocuments(documents, { query, useRegex });
      const step = () => {
        if (!active) return;
        const until = performance.now() + 4;
        do {
          const next = scan.next();
          if (next.done) return finish(next.value);
        } while (performance.now() < until);
        scheduled = setTimeout(step, 0);
      };
      step();
    };

    const start = () => {
      // Kill even a worker stuck inside a single slow regular expression.
      deadline = setTimeout(() => {
        this.dispose();
        finish({ ...emptySearch, error: 'Search timed out. Try a simpler search.' });
      }, 5_000);
      if (typeof Worker === 'undefined') return fallback();
      try {
        this.worker ??= new Worker(new URL('./workspaceSearch.worker.ts', import.meta.url), { type: 'module' });
      } catch {
        return fallback();
      }
      const worker = this.worker;
      worker.onmessage = ({ data }: MessageEvent<SearchResults>) => finish(data);
      worker.onerror = worker.onmessageerror = fallback;

      // Compare actual text because a local edit can precede its server revision.
      // Batch transfers so structured cloning never copies the entire workspace
      // in one operation. Subsequent queries post only changed files and IDs.
      const next = new Map<string, string>();
      let offset = 0;
      const post = (message: SearchRequest) => worker.postMessage(message);
      const transfer = () => {
        const until = performance.now() + 4;
        try {
          do {
            const changes: SearchDocument[] = [];
            let size = 0;
            const batchEnd = Math.min(offset + 128, documents.length);
            while (offset < batchEnd && size < 256 * 1024) {
              const doc = documents[offset++];
              next.set(doc.id, doc.content);
              if (this.indexed.get(doc.id) !== doc.content) {
                changes.push(doc);
                size += doc.content.length;
              }
            }
            if (changes.length) post({ type: 'update', documents: changes });
          } while (offset < documents.length && performance.now() < until);
          if (offset < documents.length) {
            scheduled = setTimeout(transfer, 0);
            return;
          }
          this.indexed = next;
          post({ type: 'search', ids: [...next.keys()], query, useRegex });
        } catch {
          fallback();
        }
      };
      transfer();
    };

    if (typeof Worker === 'undefined') start();
    else scheduled = setTimeout(start, 100);
    return () => {
      if (!active) return;
      active = false;
      clearTimeout(scheduled);
      clearTimeout(deadline);
      // Termination interrupts both a scan and any queued updates. If we
      // were still debouncing, the previous completed index remains valid.
      if (this.worker?.onmessage) this.dispose();
    };
  }
}
