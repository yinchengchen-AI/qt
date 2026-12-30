import { describe, it, expect } from 'vitest';
import { AI_TASK_KIND_LABELS, aiTaskStatusMeta } from '@/lib/shared/ai-task-labels';

describe('AI 任务状态文案', () => {
  it('状态中文与颜色映射正确', () => {
    expect(aiTaskStatusMeta('PENDING')).toMatchObject({ text: expect.stringContaining('排队') });
    expect(aiTaskStatusMeta('FAILED').color).toBe('red');
    expect(aiTaskStatusMeta('SUCCEEDED').color).toBe('green');
  });

  it('执行中与未知状态映射符合约定，任务类型文案完整', () => {
    expect(aiTaskStatusMeta('PENDING')).toEqual({ text: '排队中', color: 'blue' });
    expect(aiTaskStatusMeta('RUNNING')).toEqual({ text: '执行中', color: 'processing' });
    expect(aiTaskStatusMeta('SUCCEEDED')).toEqual({ text: '已成功', color: 'green' });
    expect(aiTaskStatusMeta('FAILED')).toEqual({ text: '已失败', color: 'red' });
    expect(aiTaskStatusMeta('STALLED')).toEqual({ text: 'STALLED', color: 'default' });
    expect(aiTaskStatusMeta('UNKNOWN')).toEqual({ text: 'UNKNOWN', color: 'default' });
    expect(AI_TASK_KIND_LABELS).toEqual({
      CONTRACT_PREFILL: '合同预填',
      CONTRACT_REVIEW: '合同研判',
    });
  });
});
