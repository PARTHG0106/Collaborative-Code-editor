import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { io as connect, type Socket as ClientSocket } from 'socket.io-client';
import type { Server as SocketServer } from 'socket.io';
import jwt from 'jsonwebtoken';
import prisma from './lib/prisma.js';
import { config } from './config/index.js';
import { connectedRuntime } from './execution/workspaceRuntime.js';
import { drainSocketServer, forgetActiveFiles, getActiveFileContent, initSocketServer, unsavedRevisions } from './socket.js';
import { operationFromSplices } from '../../../packages/text-ot/index.js';

vi.mock('./execution/executionSocket.js', () => ({ registerExecutionHandlers: vi.fn() }));
vi.mock('./execution/workspaceRuntime.js', async importOriginal => ({
  ...await importOriginal<typeof import('./execution/workspaceRuntime.js')>(),
  connectedRuntime: vi.fn(),
}));
vi.mock('./lib/prisma.js', () => {
  const client = {
    fileSystemItem: { findUnique: vi.fn(), update: vi.fn(), findMany: vi.fn() },
    workspaceMember: { findUnique: vi.fn() },
    fileVersion: { count: vi.fn(), create: vi.fn() },
    chatMessage: { create: vi.fn() },
  };
  return { default: client, prisma: client };
});

let server: Server;
let io: SocketServer;
let url: string;
let row: { id: string; workspaceId: string; type: string; name: string; content: string };
const clients: ClientSocket[] = [];

function event(socket: ClientSocket, name: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${name}`)), 5000);
    socket.once(name, value => { clearTimeout(timer); resolve(value); });
  });
}

beforeEach(async () => {
  vi.resetAllMocks();
  row = { id: 'drain-file', workspaceId: 'drain-workspace', type: 'FILE', name: 'main.txt', content: 'abcdef' };
  vi.mocked(prisma.fileSystemItem.findUnique).mockResolvedValue({ ...row } as any);
  vi.mocked(prisma.fileSystemItem.update).mockImplementation((async ({ data }: any) => {
    Object.assign(row, data);
    return { ...row };
  }) as any);
  vi.mocked(prisma.fileSystemItem.findMany).mockResolvedValue([]);
  vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue({ role: 'EDITOR' } as any);
  vi.mocked(prisma.fileVersion.count).mockResolvedValue(0);
  vi.mocked(prisma.fileVersion.create).mockResolvedValue({} as any);
  server = createServer();
  io = initSocketServer(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test server address');
  url = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  clients.splice(0).forEach(socket => socket.disconnect());
  forgetActiveFiles(['drain-file']);
  await new Promise<void>(resolve => io.close(() => resolve()));
});

describe('collaboration socket shutdown', () => {
  it('releases an explicit save waiting for the runtime mirror before joining handlers', async () => {
    const request = vi.fn(() => new Promise<void>(() => {}));
    vi.mocked(connectedRuntime).mockReturnValue({ request } as unknown as ReturnType<typeof connectedRuntime>);
    vi.mocked(prisma.fileSystemItem.findMany).mockResolvedValue([{ ...row, parentId: null }] as any);
    const socket = connect(url, {
      transports: ['websocket'],
      forceNew: true,
      auth: { token: jwt.sign({ userId: 'editor', email: 'editor@example.test', name: 'Editor' }, config.jwt.accessSecret) },
    });
    clients.push(socket);
    await event(socket, 'connect');
    const initialized = event(socket, 'file_init');
    socket.emit('join_file', { fileId: row.id });
    await initialized;
    socket.emit('save_file', { fileId: row.id });
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    await drainSocketServer(io);
    expect(unsavedRevisions()).toEqual([]);
  });

  it('waits for accepted writes and flushes the latest acknowledged revision before closing sockets', async () => {
    const socket = connect(url, {
      transports: ['websocket'],
      forceNew: true,
      auth: { token: jwt.sign({ userId: 'editor', email: 'editor@example.test', name: 'Editor' }, config.jwt.accessSecret) },
    });
    clients.push(socket);
    await event(socket, 'connect');
    const initialized = event(socket, 'file_init');
    socket.emit('join_file', { fileId: row.id });
    await initialized;

    const accepted = event(socket, 'file_edit_ack');
    socket.emit('edit_file', {
      fileId: row.id,
      baseVersion: 0,
      operation: operationFromSplices(6, [{ offset: 6, length: 0, text: '!' }]),
    });
    expect(await accepted).toMatchObject({ content: 'abcdef!', version: 1 });

    let releaseWrite!: () => void;
    const writeGate = new Promise<void>(resolve => { releaseWrite = resolve; });
    vi.mocked(prisma.fileSystemItem.update).mockImplementationOnce((async ({ data }: any) => {
      await writeGate;
      Object.assign(row, data);
      return { ...row };
    }) as any);
    const saved = event(socket, 'file_saved');
    socket.emit('save_file', { fileId: row.id });
    await vi.waitFor(() => expect(prisma.fileSystemItem.update).toHaveBeenCalledTimes(1));

    const draining = event(socket, 'server_draining');
    const close = drainSocketServer(io);
    expect(await draining).toEqual({ reconnect: true });
    expect(getActiveFileContent(row.id)).toBe('abcdef!');
    expect(unsavedRevisions()).toEqual([{ fileId: row.id, version: 1 }]);
    releaseWrite();

    expect(await saved).toMatchObject({ fileId: row.id, version: 1 });
    await expect(close).resolves.toBeUndefined();
    expect(row.content).toBe('abcdef!');
    expect(unsavedRevisions()).toEqual([]);
  });

  it('reports revisions that remain unsaved when the final persistence attempt fails', async () => {
    const socket = connect(url, {
      transports: ['websocket'],
      forceNew: true,
      auth: { token: jwt.sign({ userId: 'editor', email: 'editor@example.test', name: 'Editor' }, config.jwt.accessSecret) },
    });
    clients.push(socket);
    await event(socket, 'connect');
    const initialized = event(socket, 'file_init');
    socket.emit('join_file', { fileId: row.id });
    await initialized;
    const accepted = event(socket, 'file_edit_ack');
    socket.emit('edit_file', {
      fileId: row.id,
      baseVersion: 0,
      operation: operationFromSplices(6, [{ offset: 6, length: 0, text: '?' }]),
    });
    await accepted;

    vi.mocked(prisma.fileSystemItem.update)
      .mockRejectedValueOnce(new Error('Storage unavailable'))
      .mockRejectedValueOnce(new Error('Storage unavailable'));
    const failed = event(socket, 'file_save_error');
    socket.emit('save_file', { fileId: row.id });
    await failed;
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await drainSocketServer(io);

    expect(log).toHaveBeenCalledWith(`Shutdown could not flush file ${row.id} revision 1.`);
    expect(unsavedRevisions()).toEqual([{ fileId: row.id, version: 1 }]);
    expect(row.content).toBe('abcdef');
    log.mockRestore();
  });
});
