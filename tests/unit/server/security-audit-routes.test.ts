import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ApiError } from '@/server/http/api';
import { ERROR_CODES } from '@/lib/types/errors';
import type { SessionUser } from '@/lib/types/session';
import type { SecuritySummary } from '@/server/services/admin/security-audit';

const SESSION_USER: SessionUser = {
  id: 'u-admin',
  employeeNo: 'admin',
  name: '管理员',
  email: 'admin@example.com',
  roleCode: 'ADMIN',
  permissions: [],
};

const SAMPLE_SUMMARY: SecuritySummary = {
  stats: { loginSuccess: 12, loginFail: 5, loginLocked: 2, rateLimited: 1 },
  topEmployees: [{ employeeNo: 'E001', userName: '张三', failCount: 5, ipCount: 2, lastAt: '2026-12-28T12:00:00.000Z' }],
  topIps: [{ ip: '1.2.3.4', failCount: 5, employeeCount: 1, firstAt: '2026-12-28T10:00:00.000Z', lastAt: '2026-12-28T12:00:00.000Z', multiAccountSuspect: false }],
  lockedUsers: [],
};

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(async (): Promise<SessionUser> => ({
    id: 'u-admin',
    employeeNo: 'admin',
    name: '管理员',
    email: 'admin@example.com',
    roleCode: 'ADMIN',
    permissions: [],
  })),
  getSecuritySummary: vi.fn(async (_user?: unknown, _params?: { from: Date; to: Date }): Promise<SecuritySummary> => ({
    stats: { loginSuccess: 12, loginFail: 5, loginLocked: 2, rateLimited: 1 },
    topEmployees: [{ employeeNo: 'E001', userName: '张三', failCount: 5, ipCount: 2, lastAt: '2026-12-28T12:00:00.000Z' }],
    topIps: [{ ip: '1.2.3.4', failCount: 5, employeeCount: 1, firstAt: '2026-12-28T10:00:00.000Z', lastAt: '2026-12-28T12:00:00.000Z', multiAccountSuspect: false }],
    lockedUsers: [],
  })),
  unlockAccount: vi.fn(async (_user?: unknown, _params?: { userId: string; clearIpLimit?: boolean }) => ({ unlocked: true as const })),
}));

vi.mock('@/server/auth/session', () => ({ requireSession: mocks.requireSession }));
vi.mock('@/server/services/admin/security-audit', () => ({
  getSecuritySummary: mocks.getSecuritySummary,
  unlockAccount: mocks.unlockAccount,
}));

import { GET as summaryGET } from '@/app/api/operation-logs/security-summary/route';
import { POST as unlockPOST } from '@/app/api/operation-logs/security-unlock/route';

const SUMMARY_URL = 'http://localhost/api/operation-logs/security-summary';
const UNLOCK_URL = 'http://localhost/api/operation-logs/security-unlock';

function postJson(body?: unknown, rawBody?: string): Request {
  return new Request(UNLOCK_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: rawBody !== undefined ? rawBody : JSON.stringify(body),
  });
}

describe('安全审计路由', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireSession.mockReset().mockResolvedValue(SESSION_USER);
    mocks.getSecuritySummary.mockReset().mockResolvedValue(SAMPLE_SUMMARY);
    mocks.unlockAccount.mockReset().mockResolvedValue({ unlocked: true });
  });

  describe('GET /api/operation-logs/security-summary', () => {
    it('无查询参数时默认 to=now、from=now-7天', async () => {
      const before = Date.now();
      const res = await summaryGET(new Request(SUMMARY_URL));
      const after = Date.now();

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toEqual({ code: 0, data: SAMPLE_SUMMARY });
      expect(mocks.getSecuritySummary).toHaveBeenCalledTimes(1);

      const call = mocks.getSecuritySummary.mock.calls[0];
      expect(call?.[0]).toEqual(SESSION_USER);
      const params = call?.[1];
      expect(params?.to).toBeInstanceOf(Date);
      expect(params?.from).toBeInstanceOf(Date);
      if (!params) throw new Error('getSecuritySummary 未收到时间参数');
      expect(params.to.getTime()).toBeGreaterThanOrEqual(before);
      expect(params.to.getTime()).toBeLessThanOrEqual(after);
      expect(params.to.getTime() - params.from.getTime()).toBe(7 * 86_400_000);
    });

    it('透传合法 ISO from/to；只传 from 时 to 默认当前时间', async () => {
      const fromIso = '2026-12-01T00:00:00.000Z';
      const toIso = '2026-12-10T12:30:00.000Z';
      const res1 = await summaryGET(new Request(`${SUMMARY_URL}?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}`));
      expect(res1.status).toBe(200);
      expect(mocks.getSecuritySummary).toHaveBeenNthCalledWith(1, SESSION_USER, {
        from: new Date(fromIso),
        to: new Date(toIso),
      });

      const before = Date.now();
      const res2 = await summaryGET(new Request(`${SUMMARY_URL}?from=${encodeURIComponent(fromIso)}`));
      const after = Date.now();
      expect(res2.status).toBe(200);
      const params = mocks.getSecuritySummary.mock.calls[1]?.[1];
      expect(params?.from.toISOString()).toBe(fromIso);
      if (!params) throw new Error('getSecuritySummary 第二次未收到参数');
      expect(params.to.getTime()).toBeGreaterThanOrEqual(before);
      expect(params.to.getTime()).toBeLessThanOrEqual(after);
    });

    it('非法 ISO from / to 返回 400 VALIDATION_FAILED，不调用 service', async () => {
      const badFrom = await summaryGET(new Request(`${SUMMARY_URL}?from=not-a-date`));
      expect(badFrom.status).toBe(400);
      const badFromBody = await badFrom.json();
      expect(badFromBody.code).toBe(400);
      expect(badFromBody.errorCode).toBe(ERROR_CODES.VALIDATION_FAILED);

      const badTo = await summaryGET(new Request(`${SUMMARY_URL}?to=2026-12-29`));
      expect(badTo.status).toBe(400);
      const badToBody = await badTo.json();
      expect(badToBody.errorCode).toBe(ERROR_CODES.VALIDATION_FAILED);

      expect(mocks.getSecuritySummary).not.toHaveBeenCalled();
    });

    it('未登录 401 与无权限 403 由 err 正确映射', async () => {
      mocks.requireSession.mockRejectedValueOnce(new ApiError(ERROR_CODES.UNAUTHORIZED, '请先登录', 401));
      const unauth = await summaryGET(new Request(SUMMARY_URL));
      expect(unauth.status).toBe(401);
      const unauthBody = await unauth.json();
      expect(unauthBody.errorCode).toBe(ERROR_CODES.UNAUTHORIZED);
      expect(mocks.getSecuritySummary).not.toHaveBeenCalled();

      mocks.getSecuritySummary.mockRejectedValueOnce(new ApiError(ERROR_CODES.FORBIDDEN, '角色无权访问', 403));
      const forbidden = await summaryGET(new Request(SUMMARY_URL));
      expect(forbidden.status).toBe(403);
      const forbiddenBody = await forbidden.json();
      expect(forbiddenBody).toMatchObject({ code: 403, errorCode: ERROR_CODES.FORBIDDEN, message: '角色无权访问' });
    });
  });

  describe('POST /api/operation-logs/security-unlock', () => {
    it('透传 userId 与 clearIpLimit 给 unlockAccount 并返回 { unlocked: true }', async () => {
      const res = await unlockPOST(postJson({ userId: 'u-9', clearIpLimit: false }));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toEqual({ code: 0, data: { unlocked: true } });
      expect(mocks.unlockAccount).toHaveBeenCalledTimes(1);
      expect(mocks.unlockAccount).toHaveBeenCalledWith(SESSION_USER, { userId: 'u-9', clearIpLimit: false });
    });

    it('省略 clearIpLimit 时保持可选（undefined）', async () => {
      const res = await unlockPOST(postJson({ userId: 'u-9' }));
      expect(res.status).toBe(200);
      expect(mocks.unlockAccount).toHaveBeenCalledTimes(1);
      const call = mocks.unlockAccount.mock.calls[0];
      expect(call?.[0]).toEqual(SESSION_USER);
      expect(call?.[1]?.userId).toBe('u-9');
      expect(call?.[1]?.clearIpLimit).toBeUndefined();
    });

    it('参数缺失、空 userId、超长 userId、类型错误或非法 JSON 均返回 400', async () => {
      const requests = [
        postJson({}),
        postJson({ userId: '' }),
        postJson({ userId: 'x'.repeat(65) }),
        postJson({ userId: 'u-1', clearIpLimit: 'yes' }),
        postJson(undefined, '{bad json'),
      ];
      for (const req of requests) {
        const res = await unlockPOST(req);
        expect(res.status).toBe(400);
        const body = await res.json();
        expect(body.code).toBe(400);
        expect(body.errorCode).toBe(ERROR_CODES.VALIDATION_FAILED);
      }
      expect(mocks.unlockAccount).not.toHaveBeenCalled();
    });

    it('service 抛出的 404 / 403 与未登录 401 均正确映射', async () => {
      mocks.unlockAccount.mockRejectedValueOnce(new ApiError(ERROR_CODES.NOT_FOUND, '账号不存在', 404));
      const notFound = await unlockPOST(postJson({ userId: 'missing' }));
      expect(notFound.status).toBe(404);
      const notFoundBody = await notFound.json();
      expect(notFoundBody).toMatchObject({ code: 404, errorCode: ERROR_CODES.NOT_FOUND, message: '账号不存在' });

      mocks.unlockAccount.mockRejectedValueOnce(new ApiError(ERROR_CODES.FORBIDDEN, '无 UPDATE 权限', 403));
      const forbidden = await unlockPOST(postJson({ userId: 'u-1' }));
      expect(forbidden.status).toBe(403);
      const forbiddenBody = await forbidden.json();
      expect(forbiddenBody.errorCode).toBe(ERROR_CODES.FORBIDDEN);

      mocks.requireSession.mockRejectedValueOnce(new ApiError(ERROR_CODES.UNAUTHORIZED, '请先登录', 401));
      mocks.unlockAccount.mockClear();
      const unauth = await unlockPOST(postJson({ userId: 'u-1' }));
      expect(unauth.status).toBe(401);
      expect(mocks.unlockAccount).not.toHaveBeenCalled();
    });
  });
});
