export function aiTaskStatusMeta(status: string): { text: string; color: string } {
  switch (status) {
    case 'PENDING':
      return { text: '排队中', color: 'blue' };
    case 'RUNNING':
      return { text: '执行中', color: 'processing' };
    case 'SUCCEEDED':
      return { text: '已成功', color: 'green' };
    case 'FAILED':
      return { text: '已失败', color: 'red' };
    default:
      return { text: status, color: 'default' };
  }
}

export const AI_TASK_KIND_LABELS: Record<string, string> = {
  CONTRACT_PREFILL: '合同预填',
  CONTRACT_REVIEW: '合同研判',
};
