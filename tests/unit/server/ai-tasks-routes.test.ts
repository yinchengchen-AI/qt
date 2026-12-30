import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '@/lib/types/errors';
import type { SessionUser } from '@/lib/types/session';
import { ApiError } from '@/server/http/api';

type ListParams = {
  page: number;
  pageSize: number;
  status?: string;
  bucket?: 'pendingNow' | 'pendingRetry';
  kind?: string;
  userKeyword?: string;
  keyword?: string;
  from?: Date;
  to?: Date;
};

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn<() => Promise<SessionUser>>(),
  listAdminAiTasks: vi.fn<(user: SessionUser, params: ListParams) => Promise<unknown>>(),
  retryAdminAiTask: vi.fn<
    (user: SessionUser, taskId: string) => Promise<{ taskId: string; status: string }>
  >(),
  wakeAiQueue: vi.fn<(user: SessionUser) => Promise<{ started: number }>>(),
}));

vi.mock('@/server/auth/session', () => ({
  requireSession: mocks.requireSession,
}));

vi.mock('@/server/services/ai/admin-tasks', () => ({
  listAdminAiTasks: mocks.listAdminAiTasks,
  retryAdminAiTask: mocks.retryAdminAiTask,
  wakeAiQueue: mocks.wakeAiQueue,
}));

import { GET as listGET } from '@/app/api/admin/ai-tasks/route';
import { POST as retryPOST } from '@/app/api/admin/ai-tasks/[id]/retry/route';
import { POST as wakePOST } from '@/app/api/admin/ai-tasks/wake/route';

const USER: SessionUser = {
  id: 'user-1',
  employeeNo: 'E001',
  name: '管理员',
  email: 'admin@example.com',
  roleCode: 'ADMIN',
  permissions: [],
};

const EMPTY_COUNTS = {
  pendingNow: 0,
  pendingRetry: 0,
  running: 0,
  stalled: 0,
  failedToday: 0,
  succeededToday: 0,
};

describe('AI 任务队列薄壳路由', () => {
  beforeEach(() => {
    mocks.requireSession.mockReset();
    mocks.listAdminAiTasks.mockReset();
    mocks.retryAdminAiTask.mockReset();
    mocks.wakeAiQueue.mockReset();
    mocks.requireSession.mockResolvedValue(USER);
    mocks.listAdminAiTasks.mockResolvedValue({
      list: [],
      total: 0,
      page: 1,
      pageSize: 20,
      counts: EMPTY_COUNTS,
    });
    mocks.retryAdminAiTask.mockResolvedValue({ taskId: 'task-9', status: 'PENDING' });
    mocks.wakeAiQueue.mockResolvedValue({ started: 4 });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('GET 解析 bucket/status/kind/关键词/时间与分页并透传给 service', async () => {
    const serviceResult = {
      list: [{ id: 'task-1' }],
      total: 1,
      page: 2,
      pageSize: 50,
      counts: { ...EMPTY_COUNTS, failedToday: 1 },
    };
    mocks.listAdminAiTasks.mockResolvedValueOnce(serviceResult);
    const qs = new URLSearchParams({
      page: '2',
      pageSize: '50',
      status: 'FAILED',
      bucket: 'pendingRetry',
      kind: 'CONTRACT_REVIEW',
      userKeyword: '  张三  ',
      keyword: ' HT-1 ',
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-31T23:59:59.999Z',
    });

    const res = await listGET(new Request(`http://localhost/api/admin/ai-tasks?${qs}`));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ code: 0, data: serviceResult });
    expect(mocks.listAdminAiTasks).toHaveBeenCalledTimes(1);
    expect(mocks.listAdminAiTasks).toHaveBeenCalledWith(USER, {
      page: 2,
      pageSize: 50,
      status: 'FAILED',
      bucket: 'pendingRetry',
      kind: 'CONTRACT_REVIEW',
      userKeyword: '张三',
      keyword: 'HT-1',
      from: new Date('2026-12-01T00:00:00.000Z'),
      to: new Date('2026-12-31T23:59:59.999Z'),
    });
  });

  it('GET 默认分页并省略空关键词，非法 bucket/status/分页/日期经 err 返回 400', async () => {
    const defaultRes = await listGET(new Request('http://localhost/api/admin/ai-tasks'));
    expect(defaultRes.status).toBe(200);
    expect(await defaultRes.json()).toEqual({
      code: 0,
      data: { list: [], total: 0, page: 1, pageSize: 20, counts: EMPTY_COUNTS },
    });

    const blankRes = await listGET(
      new Request('http://localhost/api/admin/ai-tasks?userKeyword=%20%20&keyword='),
    );
    expect(blankRes.status).toBe(200);
    expect(mocks.listAdminAiTasks).toHaveBeenNthCalledWith(1, USER, { page: 1, pageSize: 20 });
    expect(mocks.listAdminAiTasks).toHaveBeenNthCalledWith(2, USER, { page: 1, pageSize: 20 });

    const invalidUrls = [
      'http://localhost/api/admin/ai-tasks?bucket=invalid',
      'http://localhost/api/admin/ai-tasks?status=UNKNOWN',
      'http://localhost/api/admin/ai-tasks?kind=OTHER',
      'http://localhost/api/admin/ai-tasks?page=0',
      'http://localhost/api/admin/ai-tasks?pageSize=101',
      'http://localhost/api/admin/ai-tasks?from=not-a-date',
    ];
    for (const url of invalidUrls) {
      const res = await listGET(new Request(url));
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({
        code: 400,
        errorCode: ERROR_CODES.VALIDATION_FAILED,
      });
    }
    expect(mocks.listAdminAiTasks).toHaveBeenCalledTimes(2);
  });

  it('retry POST await Promise params 取 id 并返回 service 结果', async () => {
    const res = await retryPOST(
      new Request('http://localhost/api/admin/ai-tasks/task-9/retry', { method: 'POST' }),
      { params: Promise.resolve({ id: 'task-9' }) },
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      code: 0,
      data: { taskId: 'task-9', status: 'PENDING' },
    });
    expect(mocks.retryAdminAiTask).toHaveBeenCalledTimes(1);
    expect(mocks.retryAdminAiTask).toHaveBeenCalledWith(USER, 'task-9');
  });

  it('wake POST 调 service 并返回 started', async () => {
    const res = await wakePOST(
      new Request('http://localhost/api/admin/ai-tasks/wake', { method: 'POST' }),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ code: 0, data: { started: 4 } });
    expect(mocks.wakeAiQueue).toHaveBeenCalledTimes(1);
    expect(mocks.wakeAiQueue).toHaveBeenCalledWith(USER);
    expect(mocks.retryAdminAiTask).not.toHaveBeenCalled();
  });

  it('3 个路由将 service 的 ApiError 经 err 映射，未登录经 err 返回 401 且不进 service', async () => {
    mocks.listAdminAiTasks.mockRejectedValueOnce(
      new ApiError(ERROR_CODES.FORBIDDEN, '无列表权限', 403),
    );
    const listRes = await listGET(new Request('http://localhost/api/admin/ai-tasks'));
    expect(listRes.status).toBe(403);
    expect(await listRes.json()).toMatchObject({
      code: 403,
      errorCode: ERROR_CODES.FORBIDDEN,
      message: '无列表权限',
    });

    mocks.retryAdminAiTask.mockRejectedValueOnce(
      new ApiError(ERROR_CODES.CONFLICT, '任务已被重试，请刷新查看', 409),
    );
    const retryRes = await retryPOST(
      new Request('http://localhost/api/admin/ai-tasks/task-9/retry', { method: 'POST' }),
      { params: Promise.resolve({ id: 'task-9' }) },
    );
    expect(retryRes.status).toBe(409);
    expect(await retryRes.json()).toMatchObject({
      code: 409,
      errorCode: ERROR_CODES.CONFLICT,
      message: '任务已被重试，请刷新查看',
    });

    mocks.wakeAiQueue.mockRejectedValueOnce(
      new ApiError(ERROR_CODES.FORBIDDEN, '无唤醒权限', 403),
    );
    const wakeRes = await wakePOST(
      new Request('http://localhost/api/admin/ai-tasks/wake', { method: 'POST' }),
    );
    expect(wakeRes.status).toBe(403);
    expect(await wakeRes.json()).toMatchObject({
      code: 403,
      errorCode: ERROR_CODES.FORBIDDEN,
      message: '无唤醒权限',
    });

    mocks.requireSession.mockRejectedValueOnce(
      new ApiError(ERROR_CODES.UNAUTHORIZED, '请先登录', 401),
    );
    const unauthRes = await listGET(new Request('http://localhost/api/admin/ai-tasks'));
    expect(unauthRes.status).toBe(401);
    expect(await unauthRes.json()).toMatchObject({
      code: 401,
      errorCode: ERROR_CODES.UNAUTHORIZED,
    });
    expect(mocks.listAdminAiTasks).toHaveBeenCalledTimes(1);
  });
});
