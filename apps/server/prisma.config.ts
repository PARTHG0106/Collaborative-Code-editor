import { defineConfig } from '@prisma/config';
import dotenv from 'dotenv';
import path from 'node:path';
import { resolvePrismaDatasourceUrl } from './src/lib/prismaDatabaseUrl.js';

// Prisma CLI does not load the monorepo-root .env on behalf of this workspace.
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: {
    url: resolvePrismaDatasourceUrl(),
  },
});
