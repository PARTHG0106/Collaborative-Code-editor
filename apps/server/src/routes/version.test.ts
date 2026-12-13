import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../app.js';
import { config } from '../config/index.js';
import prisma from '../lib/prisma.js';
import { forgetActiveFiles } from '../socket.js';

vi.mock('../lib/prisma.js', () => {
  const mockPrisma = {
    fileVersion: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      count: vi.fn(),
    },
    fileSystemItem: {
      findUnique: vi.fn(),
      update: vi.fn(),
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

describe('Workspace File Version Routes', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  afterEach(() => forgetActiveFiles(['file-1']));

  it.each(['', '/v-1/restore'])('keeps binary files out of snapshot writes at versions%s', async suffix => {
    vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue({ role: 'EDITOR' } as any);
    vi.mocked(prisma.fileSystemItem.findUnique).mockResolvedValue({
      id: 'file-1', workspaceId: 'ws-123', type: 'FILE', contentEncoding: 'binary-base64',
    } as any);
    const response = await request(app).post('/api/workspaces/ws-123/files/file-1/versions' + suffix)
      .set('Authorization', `Bearer ${accessToken}`);
    expect(response.status).toBe(409);
    expect(prisma.fileVersion.create).not.toHaveBeenCalled();
    expect(prisma.fileSystemItem.update).not.toHaveBeenCalled();
  });

  describe('GET /api/workspaces/:workspaceId/files/:fileId/versions', () => {
    it('should return 401 if unauthorized', async () => {
      const res = await request(app).get('/api/workspaces/ws-123/files/file-1/versions');
      expect(res.status).toBe(401);
    });

    it('should return 403 if not workspace member', async () => {
      vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue(null);

      const res = await request(app)
        .get('/api/workspaces/ws-123/files/file-1/versions')
        .set('Authorization', `Bearer ${accessToken}`);

      expect(res.status).toBe(403);
    });

    it('should return versions successfully', async () => {
      vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue({
        id: 'member-1',
        role: 'EDITOR',
      } as any);

      vi.mocked(prisma.fileSystemItem.findUnique).mockResolvedValue({
        id: 'file-1',
        workspaceId: 'ws-123',
        type: 'FILE',
      } as any);

      const mockVersions = [
        {
          id: 'v-1',
          version: 1,
          content: 'console.log("hello")',
          fileId: 'file-1',
          userId: 'user-123',
          createdAt: new Date(),
          user: { id: 'user-123', name: 'User One' },
        },
      ];

      vi.mocked(prisma.fileVersion.findMany).mockResolvedValue(mockVersions as any);

      const res = await request(app)
        .get('/api/workspaces/ws-123/files/file-1/versions')
        .set('Authorization', `Bearer ${accessToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].version).toBe(1);
    });
  });

  describe('POST /api/workspaces/:workspaceId/files/:fileId/versions', () => {
    it('should commit new version checkpoint', async () => {
      vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue({
        id: 'member-1',
        role: 'EDITOR',
      } as any);

      vi.mocked(prisma.fileSystemItem.findUnique).mockResolvedValue({
        id: 'file-1',
        workspaceId: 'ws-123',
        type: 'FILE',
        content: 'new code content',
      } as any);

      vi.mocked(prisma.fileVersion.count).mockResolvedValue(0);

      vi.mocked(prisma.fileVersion.create).mockResolvedValue({
        id: 'v-2',
        version: 1,
        content: 'new code content',
        fileId: 'file-1',
        userId: 'user-123',
        createdAt: new Date(),
        user: { id: 'user-123', name: 'User One' },
      } as any);

      const res = await request(app)
        .post('/api/workspaces/ws-123/files/file-1/versions')
        .set('Authorization', `Bearer ${accessToken}`);

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.content).toBe('new code content');
      expect(res.body.data.version).toBe(1);
    });
  });

  describe('POST /api/workspaces/:workspaceId/files/:fileId/versions/:versionId/restore', () => {
    it('rejects a viewer attempting to restore workspace content', async () => {
      vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue({ role: 'VIEWER' } as any);
      vi.mocked(prisma.fileSystemItem.findUnique).mockResolvedValue({ id: 'file-1', workspaceId: 'ws-123', type: 'FILE' } as any);
      const res = await request(app)
        .post('/api/workspaces/ws-123/files/file-1/versions/v-1/restore')
        .set('Authorization', `Bearer ${accessToken}`);
      expect(res.status).toBe(403);
      expect(prisma.fileSystemItem.update).not.toHaveBeenCalled();
    });

    it('rejects a file belonging to a different workspace', async () => {
      vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue({ role: 'EDITOR' } as any);
      vi.mocked(prisma.fileSystemItem.findUnique).mockResolvedValue({ id: 'file-1', workspaceId: 'other-workspace', type: 'FILE' } as any);
      const res = await request(app)
        .post('/api/workspaces/ws-123/files/file-1/versions/v-1/restore')
        .set('Authorization', `Bearer ${accessToken}`);
      expect(res.status).toBe(404);
      expect(prisma.fileSystemItem.update).not.toHaveBeenCalled();
    });

    it('rejects a missing or outdated preview revision without writing', async () => {
      vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue({ role: 'EDITOR' } as any);
      const file = { id: 'file-1', workspaceId: 'ws-123', type: 'FILE', content: 'first' };
      vi.mocked(prisma.fileSystemItem.findUnique).mockResolvedValue(file as any);
      vi.mocked(prisma.fileVersion.findUnique).mockResolvedValue({ id: 'v-1', fileId: file.id, content: 'old' } as any);
      const url = '/api/workspaces/ws-123/files/file-1/versions/v-1';
      const auth = `Bearer ${accessToken}`;
      await request(app).post(url + '/restore').set('Authorization', auth).expect(428);
      const preview = await request(app).get(url).set('Authorization', auth).expect(200);
      file.content = 'saved by a collaborator';
      await request(app).post(url + '/restore').set('Authorization', auth)
        .send({ currentRevision: preview.body.currentRevision }).expect(409);
      expect(prisma.fileSystemItem.update).not.toHaveBeenCalled();
    });

    it('should restore version content back to file', async () => {
      vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue({
        id: 'member-1',
        role: 'EDITOR',
      } as any);

      vi.mocked(prisma.fileSystemItem.findUnique).mockResolvedValue({
        id: 'file-1',
        workspaceId: 'ws-123',
        type: 'FILE',
      } as any);

      vi.mocked(prisma.fileVersion.findUnique).mockResolvedValue({
        id: 'v-1',
        content: 'restored code content',
        fileId: 'file-1',
      } as any);

      vi.mocked(prisma.fileSystemItem.update).mockResolvedValue({
        id: 'file-1',
        content: 'restored code content',
      } as any);

      const url = '/api/workspaces/ws-123/files/file-1/versions/v-1';
      const auth = `Bearer ${accessToken}`;
      const preview = await request(app).get(url).set('Authorization', auth).expect(200);
      const body = { currentRevision: preview.body.currentRevision };
      const res = await request(app).post(url + '/restore').set('Authorization', auth).send(body);
      expect(res.status).toBe(200);
      await request(app).post(url + '/restore').set('Authorization', auth).send(body).expect(409);
      expect(prisma.fileSystemItem.update).toHaveBeenCalledTimes(1);
      expect(res.body.success).toBe(true);
      expect(res.body.data.content).toBe('restored code content');
    });
  });
});
