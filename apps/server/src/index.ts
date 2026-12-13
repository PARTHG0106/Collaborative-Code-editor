import { createServer } from 'http';
import pg from 'pg';
import { createApp } from './app.js';
import { config, validateConfig } from './config/index.js';
import prisma from './lib/prisma.js';
import { drainSocketServer, initSocketServer, unsavedRevisions } from './socket.js';
import { registerConfiguredGpuWorker } from './execution/gpuWorkerRegistry.js';
import { withStartupRetries } from './lib/startupRetry.js';

/**
 * Process-level error guards.
 *
 * Node terminates the process on an unhandled promise rejection, and Hugging
 * Face Docker Spaces do not restart a container that exits - the Space simply
 * enters the error state. Without these listeners a single dropped database
 * connection or one rejecting socket handler is a full outage with no crash
 * trace in the log, because the try/catch inside main() stops applying the
 * moment startup finishes.
 *
 * These deliberately do not exit. In this service the realistic causes are a
 * single bad request or a transient network failure, so staying up and serving
 * every other user is better than a hard outage requiring a manual restart.
 * Anything logged here is a real defect and should be fixed at the source -
 * repeated entries are the signal.
 */
function installProcessGuards(): void {
  process.on('unhandledRejection', (reason: unknown) => {
    console.error('⚠️  Unhandled promise rejection - server kept alive:', reason);
  });

  process.on('uncaughtException', (err: Error) => {
    console.error('⚠️  Uncaught exception - server kept alive:', err);
  });
}

/**
 * Server entry point with detailed checkpoint logging.
 */
async function main(): Promise<void> {
  try {
    // ──────────────────────────────────────────
    // CHECKPOINT 1: Environment variables
    // ──────────────────────────────────────────
    console.info('🔍 [CHECKPOINT 1] Validating environment variables...');
    validateConfig();
    console.info('✅ [CHECKPOINT 1] Configuration validated');
    console.info(`   PORT=${config.port}, NODE_ENV=${config.nodeEnv}`);
    console.info(`   DATABASE_URL set: ${!!config.databaseUrl}`);
    console.info(`   JWT secrets set: access=${!!config.jwt.accessSecret}, refresh=${!!config.jwt.refreshSecret}`);
    console.info(`   CORS origins: ${JSON.stringify(config.corsOrigins)}`);

    // ──────────────────────────────────────────
    // CHECKPOINT 2: Raw pg connection to Supabase
    // ──────────────────────────────────────────
    console.info('🔍 [CHECKPOINT 2] Testing raw pg connection to Supabase...');
    await withStartupRetries(async () => {
      const testPool = new pg.Pool({
        connectionString: config.databaseUrl,
        ...(config.databaseSsl ? { ssl: { rejectUnauthorized: false } } : {}),
        max: 1,
        connectionTimeoutMillis: 10000,
      });
      try {
        const client = await testPool.connect();
        try {
          const result = await client.query('SELECT NOW() AS now, current_database() AS db, current_schema() AS schema');
          console.info('✅ [CHECKPOINT 2] Supabase raw pg works!');
          console.info(`   DB: ${result.rows[0].db}, Schema: ${result.rows[0].schema}, Time: ${result.rows[0].now}`);
        } finally {
          client.release();
        }
      } finally {
        await testPool.end();
      }
    });

    // ──────────────────────────────────────────
    // CHECKPOINT 3: Prisma $connect
    // ──────────────────────────────────────────
    console.info('🔍 [CHECKPOINT 3] Initializing Prisma adapter...');
    await withStartupRetries(() => prisma.$connect());
    console.info('✅ [CHECKPOINT 3] Prisma $connect works!');

    // ──────────────────────────────────────────
    // CHECKPOINT 4: Prisma query (SELECT 1)
    // ──────────────────────────────────────────
    console.info('🔍 [CHECKPOINT 4] Testing Prisma $queryRaw...');
    const queryResult = await withStartupRetries(() => prisma.$queryRaw`SELECT 1 AS ok`);
    console.info('✅ [CHECKPOINT 4] Prisma $queryRaw works!', queryResult);
    await registerConfiguredGpuWorker(config.gpuWorkerUrl);

    // ──────────────────────────────────────────
    // CHECKPOINT 5: Prisma model query (users table)
    // ──────────────────────────────────────────
    console.info('🔍 [CHECKPOINT 5] Testing Prisma model query (user.count)...');
    try {
      const userCount = await prisma.user.count();
      console.info(`✅ [CHECKPOINT 5] Prisma model query works! User count: ${userCount}`);
    } catch (modelErr: any) {
      console.error('❌ [CHECKPOINT 5] Prisma model query FAILED:', modelErr.message);
      console.error('   Error name:', modelErr.name);
      console.error('   Error code:', modelErr.code);
      console.error('   Full error:', JSON.stringify(modelErr, null, 2));
      // Don't throw — continue to start the server anyway
    }

    // ──────────────────────────────────────────
    // CHECKPOINT 6: Express app creation
    // ──────────────────────────────────────────
    console.info('🔍 [CHECKPOINT 6] Creating Express app...');
    const app = createApp();
    console.info('✅ [CHECKPOINT 6] Express app created!');

    // ──────────────────────────────────────────
    // CHECKPOINT 7: Socket.IO + HTTP server
    // ──────────────────────────────────────────
    console.info('🔍 [CHECKPOINT 7] Initializing HTTP server + Socket.IO...');
    const server = createServer(app);
    const io = initSocketServer(server);
    console.info('✅ [CHECKPOINT 7] Socket.IO initialized!');

    // An HTTP server with no 'error' listener throws, which would take the
    // process down on something as ordinary as a port already in use.
    server.on('error', (err: Error) => {
      console.error('❌ HTTP server error:', err);
    });

    // ──────────────────────────────────────────
    // CHECKPOINT 8: Start listening
    // ──────────────────────────────────────────
    server.listen(config.port, '0.0.0.0', () => {
      console.info(`✅ [CHECKPOINT 8] Server listening on port ${config.port}!`);
      console.info(`
  ╔══════════════════════════════════════════════╗
  ║   Collaborative Code Editor API Server       ║
  ╠══════════════════════════════════════════════╣
  ║   🚀 Running on: http://localhost:${config.port}      ║
  ║   📋 Environment: ${config.nodeEnv.padEnd(23)}║
  ║   🔗 Health: http://localhost:${config.port}/api/health ║
  ╚══════════════════════════════════════════════╝
      `);
    });

    // Graceful shutdown
    let shuttingDown: Promise<void> | undefined;
    const shutdown = async (signal: string) => {
      if (shuttingDown) return shuttingDown;
      shuttingDown = (async () => {
        console.info(`\n${signal} received. Shutting down gracefully...`);
        const forceExit = setTimeout(() => {
          const pending = unsavedRevisions();
          console.error('Forced shutdown after timeout. Unsaved revisions:', JSON.stringify(pending));
          process.exit(1);
        }, 10_000);
        try {
          // Stop admitting new HTTP and WebSocket upgrade requests immediately.
          // The existing Socket.IO transports remain open until their accepted
          // edits have been flushed by drainSocketServer.
          const httpClosed = new Promise<void>((resolve, reject) => {
            server.close(error => error ? reject(error) : resolve());
          });
          await drainSocketServer(io);
          await httpClosed;
          await prisma.$disconnect();
          const unsaved = unsavedRevisions();
          if (unsaved.length > 0) {
            console.error('Shutdown completed with unsaved file revisions:', JSON.stringify(unsaved));
            process.exit(1);
          }
          console.info('👋 Server shut down');
          process.exit(0);
        } catch (error) {
          console.error('Graceful shutdown failed:', error instanceof Error ? error.message : 'Unknown error');
          await prisma.$disconnect().catch(() => undefined);
          process.exit(1);
        } finally {
          clearTimeout(forceExit);
        }
      })();
      return shuttingDown;
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
  } catch (error) {
    console.error('❌ Failed to start server:', error);
    try {
      await prisma.$disconnect();
    } catch {
      // Already disconnected or never connected; nothing to clean up.
    }
    process.exit(1);
  }
}

installProcessGuards();
main();
