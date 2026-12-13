export const LOCAL_DATABASE_URL = 'postgresql://postgres:postgres@localhost:5432/collab_editor?schema=public';

interface PrismaDatasourceEnvironment {
  DATABASE_URL?: string;
  DIRECT_URL?: string;
}

/** Resolve and validate the URL Prisma CLI commands will actually use. */
export function resolvePrismaDatasourceUrl(
  env: PrismaDatasourceEnvironment = process.env,
): string {
  const value = env.DIRECT_URL || env.DATABASE_URL || LOCAL_DATABASE_URL;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Prisma requires a valid DATABASE_URL or DIRECT_URL PostgreSQL connection URL.');
  }

  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error('Prisma schema changes require a PostgreSQL database URL.');
  }
  if (!url.pathname || url.pathname === '/') {
    throw new Error('Prisma database URL must name its target database.');
  }
  const schema = url.searchParams.get('schema');
  if (schema && schema !== 'public') {
    throw new Error('This project’s committed migrations target the public PostgreSQL schema.');
  }

  return value;
}
