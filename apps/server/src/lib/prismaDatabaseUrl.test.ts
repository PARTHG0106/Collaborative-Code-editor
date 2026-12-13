import { describe, expect, it } from 'vitest';
import { LOCAL_DATABASE_URL, resolvePrismaDatasourceUrl } from './prismaDatabaseUrl.js';

describe('Prisma CLI database target', () => {
  it('uses the Compose database for a local setup with no override', () => {
    expect(resolvePrismaDatasourceUrl({})).toBe(LOCAL_DATABASE_URL);
  });

  it('prefers the direct migration URL and otherwise uses DATABASE_URL', () => {
    expect(resolvePrismaDatasourceUrl({
      DATABASE_URL: 'postgresql://app:secret@pooler.example.test/app?schema=public',
      DIRECT_URL: 'postgresql://app:secret@db.example.test/app?schema=public',
    })).toBe('postgresql://app:secret@db.example.test/app?schema=public');
    expect(resolvePrismaDatasourceUrl({
      DATABASE_URL: 'postgresql://app:secret@db.example.test/app?schema=public',
    })).toBe('postgresql://app:secret@db.example.test/app?schema=public');
  });

  it.each([
    ['malformed URL', 'not a URL'],
    ['missing database', 'postgresql://localhost:5432'],
    ['wrong provider', 'mysql://localhost:3306/app'],
    ['wrong schema', 'postgresql://localhost:5432/app?schema=private'],
  ])('rejects %s before Prisma can target it', (_label, value) => {
    expect(() => resolvePrismaDatasourceUrl({ DATABASE_URL: value })).toThrow();
  });
});
