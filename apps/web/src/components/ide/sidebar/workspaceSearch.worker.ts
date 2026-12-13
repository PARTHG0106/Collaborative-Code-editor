import { SearchIndex, type SearchRequest } from './workspaceSearch';

const index = new SearchIndex();
self.onmessage = ({ data }: MessageEvent<SearchRequest>) => {
  if (data.type === 'update') index.update(data.documents);
  else self.postMessage(index.search(data));
};
