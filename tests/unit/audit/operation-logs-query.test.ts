import dayjs from 'dayjs';
import { describe, expect, it } from 'vitest';
import { buildQuery } from '@/lib/shared/operation-log-query';

describe('buildQuery (operation-log shared query builder)', () => {
  it('始终包含分页参数，空条件不拼接', () => {
    const qs = buildQuery({}, 2, 50);
    expect(qs.get('page')).toBe('2');
    expect(qs.get('pageSize')).toBe('50');
    expect([...qs.keys()].sort()).toEqual(['page', 'pageSize']);
  });

  it('非空 requestId 拼接到查询串并正确编码', () => {
    const qs = buildQuery({ requestId: 'req-20261229-abcdef' }, 1, 20);
    expect(qs.get('requestId')).toBe('req-20261229-abcdef');

    const empty = buildQuery({ requestId: '' }, 1, 20);
    expect(empty.has('requestId')).toBe(false);

    const missing = buildQuery({}, 1, 20);
    expect(missing.has('requestId')).toBe(false);
  });

  it('preset 为 all / undefined / 空串时不拼接，其它预设值拼接', () => {
    for (const preset of ['all', undefined, '']) {
      const qs = buildQuery({ preset }, 1, 20);
      expect(qs.has('preset')).toBe(false);
    }
    for (const preset of ['failure', 'auth', 'delete', 'role', 'dict']) {
      const qs = buildQuery({ preset }, 1, 20);
      expect(qs.get('preset')).toBe(preset);
    }
  });

  it('requestId + preset 与 entity/keyword/from/to/分页/排序合并时不丢字段', () => {
    const qs = buildQuery(
      {
        requestId: 'req-combo-1',
        preset: 'failure',
        entity: 'Contract',
        action: 'contract.submit',
        actorId: 'user-9',
        ip: '10.20.0.',
        status: 'FAILURE',
        keyword: 'HT-2026-001',
        from: '2026-12-01T00:00:00.000Z',
        to: '2026-12-29T23:59:59.000Z',
      },
      3,
      100,
      { sortBy: 'at', sortOrder: 'desc' },
    );
    expect(Object.fromEntries(qs.entries())).toEqual({
      page: '3',
      pageSize: '100',
      entity: 'Contract',
      action: 'contract.submit',
      actorId: 'user-9',
      ip: '10.20.0.',
      status: 'FAILURE',
      keyword: 'HT-2026-001',
      requestId: 'req-combo-1',
      preset: 'failure',
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-29T23:59:59.000Z',
      sortBy: 'at',
      sortOrder: 'desc',
    });
  });

  it('requestId + preset 与 entity/keyword/status 同时传入时五个参数全部保留', () => {
    const qs = buildQuery(
      {
        requestId: 'req-five-1',
        preset: 'auth',
        entity: 'Auth',
        keyword: 'E001',
        status: 'FAILURE',
      },
      1,
      20,
    );
    expect(qs.get('requestId')).toBe('req-five-1');
    expect(qs.get('preset')).toBe('auth');
    expect(qs.get('entity')).toBe('Auth');
    expect(qs.get('keyword')).toBe('E001');
    expect(qs.get('status')).toBe('FAILURE');
  });

  it('特殊字符与中文经 URL 编码后可无损 round-trip', () => {
    const requestId = 'req a&b=c+d%e#f/中文字';
    const keyword = '合同 & 发票=100% + 测试#1';
    const ip = '10.0.0.1&status=SUCCESS';
    const qs = buildQuery(
      { requestId, keyword, ip, entity: '客户/供应商', preset: 'auth' },
      1,
      20,
    );

    expect(qs.get('requestId')).toBe(requestId);
    expect(qs.get('keyword')).toBe(keyword);
    expect(qs.get('ip')).toBe(ip);
    expect(qs.get('entity')).toBe('客户/供应商');
    expect(qs.get('status')).toBeNull();
    expect(qs.get('preset')).toBe('auth');

    // 原始序列化串不能直接裸露 & 或 = 分隔注入，且重新解析后仍一致
    const serialized = qs.toString();
    expect(serialized).not.toContain(' ');
    const reparsed = new URLSearchParams(serialized);
    expect(reparsed.get('requestId')).toBe(requestId);
    expect(reparsed.get('keyword')).toBe(keyword);
    expect(reparsed.get('ip')).toBe(ip);
    expect(reparsed.get('status')).toBeNull();
  });

  it('from/to 与原页面 toIso 语义一致：支持 dayjs 对象、Date、非法值忽略', () => {
    const start = dayjs('2026-12-10T08:30:00+08:00');
    const end = new Date('2026-12-11T00:00:00.000Z');
    const qs = buildQuery({ from: start, to: end }, 1, 20);
    expect(qs.get('from')).toBe(start.toISOString());
    expect(qs.get('to')).toBe(end.toISOString());

    const invalid = buildQuery(
      { from: 'not-a-date', to: null },
      1,
      20,
    );
    expect(invalid.has('from')).toBe(false);
    expect(invalid.has('to')).toBe(false);
  });

  it('sort 缺省或部分字段时不写入空排序参数', () => {
    expect(buildQuery({}, 1, 20).has('sortBy')).toBe(false);
    const onlyBy = buildQuery({}, 1, 20, { sortBy: 'entity' });
    expect(onlyBy.get('sortBy')).toBe('entity');
    expect(onlyBy.has('sortOrder')).toBe(false);
    const onlyOrder = buildQuery({}, 1, 20, { sortOrder: 'asc' });
    expect(onlyOrder.get('sortOrder')).toBe('asc');
    expect(onlyOrder.has('sortBy')).toBe(false);
  });
});
