import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../app.js';
import { config } from '../config/index.js';
import prisma from '../lib/prisma.js';
import { forgetActiveFiles } from '../socket.js';

vi.mock('../lib/prisma.js', () => {
  const mockPrisma = {
    fileSystemItem: {
      findMany: vi.fn(),
      create: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    workspaceMember: {
      findUnique: vi.fn(),
    },
  };
  return {
    default: mockPrisma,
    prisma: mockPrisma,
  };
});

const app = createApp();

const mockUser = {
  id: 'user-123',
  email: 'user@example.com',
  name: 'User One',
};

const accessToken = jwt.sign(
  { userId: mockUser.id, email: mockUser.email, name: mockUser.name },
  config.jwt.accessSecret
);

describe('File System Routes', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  afterEach(() => forgetActiveFiles(['file-1']));

  describe('GET /api/workspaces/:workspaceId/files', () => {
    it('should return 401 if unauthorized', async () => {
      const res = await request(app).get('/api/workspaces/ws-123/files');
      expect(res.status).toBe(401);
    });

    it('should return 403 if not workspace member', async () => {
      vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue(null);

      const res = await request(app)
        .get('/api/workspaces/ws-123/files')
        .set('Authorization', `Bearer ${accessToken}`);

      expect(res.status).toBe(403);
      expect(res.body.error.message).toContain('not a member');
    });

    it('should return flat list of files/folders in workspace', async () => {
      vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue({
        id: 'member-1',
        workspaceId: 'ws-123',
        userId: 'user-123',
        role: 'VIEWER',
        joinedAt: new Date(),
      } as any);

      const mockItems = [
        { id: 'item-1', name: 'src', type: 'FOLDER', parentId: null, workspaceId: 'ws-123' },
        { id: 'item-2', name: 'index.js', type: 'FILE', parentId: 'item-1', content: 'console.log("hello")', workspaceId: 'ws-123' },
      ];

      vi.mocked(prisma.fileSystemItem.findMany).mockResolvedValue(mockItems as any);

      const res = await request(app)
        .get('/api/workspaces/ws-123/files')
        .set('Authorization', `Bearer ${accessToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toHaveLength(2);
      expect(res.body.data[0].name).toBe('src');
    });
  });

  describe('POST /api/workspaces/:workspaceId/files', () => {
    it.each([
      ['binary-base64', 'AAEC/w==', 4],
      ['binary-base64', '', 0],
      ['text', '🌍', 4],
      ['text', 'data:image/png;base64,AAEC/w==', 30],
    ] as const)('stores %s encoding and derives the original length of %j on the server', async (contentEncoding, content, originalByteLength) => {
      vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue({ role: 'EDITOR' } as any);
      vi.mocked(prisma.fileSystemItem.findFirst).mockResolvedValue(null);
      const stored = { id: 'file-1', contentEncoding, content, originalByteLength };
      vi.mocked(prisma.fileSystemItem.create).mockResolvedValue(stored as any);
      const response = await request(app).post('/api/workspaces/ws-123/files/encoded')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ name: 'model.onnx', type: 'FILE', contentEncoding, content, originalByteLength: 12345 });
      expect(response.status).toBe(201);
      expect(prisma.fileSystemItem.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ contentEncoding, content, originalByteLength }),
      });
      expect(response.body.data).toMatchObject({ contentEncoding, content, originalByteLength });
    });

    it.each([
      { type: 'FOLDER', contentEncoding: 'text' },
      { type: 'FILE', contentEncoding: 'binary-base64', content: null },
      { type: 'FILE', contentEncoding: 'binary-base64', content: 'AA!!' },
      { type: 'FILE', contentEncoding: 'binary-base64', content: 'AAAA====' },
      { type: 'FILE', contentEncoding: 'unknown', content: 'AAAA' },
    ])('rejects invalid encoding metadata %j', async metadata => {
      vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue({ role: 'EDITOR' } as any);
      const response = await request(app).post('/api/workspaces/ws-123/files')
        .set('Authorization', `Bearer ${accessToken}`).send({ name: 'file', ...metadata });
      expect(response.status).toBe(400);
      expect(prisma.fileSystemItem.create).not.toHaveBeenCalled();
    });

    it('should return 403 if viewer tries to create a file', async () => {
      vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue({
        id: 'member-1',
        role: 'VIEWER',
      } as any);

      const res = await request(app)
        .post('/api/workspaces/ws-123/files')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ name: 'index.js', type: 'FILE' });

      expect(res.status).toBe(403);
    });

    it('should create file successfully if editor/owner', async () => {
      vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue({
        id: 'member-1',
        role: 'EDITOR',
      } as any);

      vi.mocked(prisma.fileSystemItem.findFirst).mockResolvedValue(null);
      vi.mocked(prisma.fileSystemItem.create).mockResolvedValue({
        id: 'item-new',
        name: 'index.js',
        type: 'FILE',
        content: '',
        parentId: null,
        workspaceId: 'ws-123',
      } as any);

      const res = await request(app)
        .post('/api/workspaces/ws-123/files')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ name: 'index.js', type: 'FILE' });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.name).toBe('index.js');
    });

    it('should fail if name contains slashes', async () => {
      vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue({
        id: 'member-1',
        role: 'EDITOR',
      } as any);

      const res = await request(app)
        .post('/api/workspaces/ws-123/files')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ name: 'src/index.js', type: 'FILE' });

      expect(res.status).toBe(400);
      expect(res.body.error.message).toContain('Validation failed');
    });

    it('should fail if parentId belongs to another workspace or is a file', async () => {
      vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue({
        id: 'member-1',
        role: 'EDITOR',
      } as any);

      vi.mocked(prisma.fileSystemItem.findUnique).mockResolvedValue({
        id: 'parent-id',
        type: 'FILE',
        workspaceId: 'ws-123',
      } as any);

      const res = await request(app)
        .post('/api/workspaces/ws-123/files')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ name: 'child.js', type: 'FILE', parentId: 'parent-id' });

      expect(res.status).toBe(400);
      expect(res.body.error.message).toContain('not a folder');
    });
  });

  describe('PATCH /api/workspaces/:workspaceId/files/:id', () => {
    it('keeps binary contents read-only while allowing a rename and reload', async () => {
      const file = {
        id: 'file-1', name: 'model.onnx', workspaceId: 'ws-123', type: 'FILE', parentId: null,
        content: 'AAEC/w==', contentEncoding: 'binary-base64', originalByteLength: 4,
      };
      vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue({ role: 'OWNER' } as any);
      vi.mocked(prisma.fileSystemItem.findUnique).mockResolvedValue(file as any);
      const url = '/api/workspaces/ws-123/files/file-1';
      const auth = `Bearer ${accessToken}`;
      const edit = await request(app).patch(url).set('Authorization', auth).send({ content: 'source', name: 'file.txt' });
      expect(edit.status).toBe(409);
      expect(prisma.fileSystemItem.update).not.toHaveBeenCalled();

      const renamed = { ...file, name: 'file.txt' };
      vi.mocked(prisma.fileSystemItem.update).mockResolvedValue(renamed as any);
      const rename = await request(app).patch(url).set('Authorization', auth).send({ name: renamed.name });
      expect(rename.status).toBe(200);
      expect(prisma.fileSystemItem.update).toHaveBeenCalledWith({ where: { id: file.id }, data: { name: renamed.name } });
      vi.mocked(prisma.fileSystemItem.findMany).mockResolvedValue([renamed] as any);
      const reload = await request(app).get('/api/workspaces/ws-123/files').set('Authorization', auth);
      expect(reload.body.data).toEqual([renamed]);
    });

    it('should rename file successfully', async () => {
      vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue({
        id: 'member-1',
        role: 'EDITOR',
      } as any);

      vi.mocked(prisma.fileSystemItem.findUnique).mockResolvedValue({
        id: 'file-1',
        name: 'old.js',
        type: 'FILE',
        parentId: null,
        workspaceId: 'ws-123',
      } as any);

      vi.mocked(prisma.fileSystemItem.findFirst).mockResolvedValue(null);
      vi.mocked(prisma.fileSystemItem.update).mockResolvedValue({
        id: 'file-1',
        name: 'new.js',
        type: 'FILE',
        content: 'old content',
        parentId: null,
        workspaceId: 'ws-123',
      } as any);

      const res = await request(app)
        .patch('/api/workspaces/ws-123/files/file-1')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ name: 'new.js' });

      expect(res.status).toBe(200);
      expect(res.body.data.name).toBe('new.js');
      expect(prisma.fileSystemItem.update).toHaveBeenCalledWith({ where: { id: 'file-1' }, data: { name: 'new.js' } });
    });

    it('applies a case-only rename without rewriting file content', async () => {
      vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue({ role: 'EDITOR' } as any);
      vi.mocked(prisma.fileSystemItem.findUnique).mockResolvedValue({
        id: 'file-1', name: 'main.js', type: 'FILE', parentId: null, workspaceId: 'ws-123', content: 'stale read',
      } as any);
      vi.mocked(prisma.fileSystemItem.update).mockResolvedValue({ id: 'file-1', name: 'Main.js', content: 'latest edits' } as any);
      const res = await request(app)
        .patch('/api/workspaces/ws-123/files/file-1')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ name: 'Main.js' });
      expect(res.status).toBe(200);
      expect(prisma.fileSystemItem.update).toHaveBeenCalledWith({ where: { id: 'file-1' }, data: { name: 'Main.js' } });
      expect(res.body.data.content).toBe('latest edits');
    });

    it('should update file content successfully', async () => {
      vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue({
        id: 'member-1',
        role: 'EDITOR',
      } as any);

      vi.mocked(prisma.fileSystemItem.findUnique).mockResolvedValue({
        id: 'file-1',
        name: 'old.js',
        type: 'FILE',
        parentId: null,
        workspaceId: 'ws-123',
      } as any);

      vi.mocked(prisma.fileSystemItem.update).mockResolvedValue({
        id: 'file-1',
        name: 'old.js',
        type: 'FILE',
        content: 'console.log("new content")',
        parentId: null,
        workspaceId: 'ws-123',
      } as any);

      const res = await request(app)
        .patch('/api/workspaces/ws-123/files/file-1')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ content: 'console.log("new content")' });

      expect(res.status).toBe(200);
      expect(res.body.data.content).toBe('console.log("new content")');
    });
  });

  describe('DELETE /api/workspaces/:workspaceId/files/:id', () => {
    it('should delete file successfully', async () => {
      vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue({
        id: 'member-1',
        role: 'EDITOR',
      } as any);

      vi.mocked(prisma.fileSystemItem.findUnique).mockResolvedValue({
        id: 'file-1',
        workspaceId: 'ws-123',
      } as any);

      const res = await request(app)
        .delete('/api/workspaces/ws-123/files/file-1')
        .set('Authorization', `Bearer ${accessToken}`);

      expect(res.status).toBe(200);
      expect(prisma.fileSystemItem.delete).toHaveBeenCalledWith({ where: { id: 'file-1' } });
    });
  });
});
