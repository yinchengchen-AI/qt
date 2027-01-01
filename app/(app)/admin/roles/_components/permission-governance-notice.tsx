import { Alert } from "antd";

export function PermissionGovernanceNotice() {
  return (
    <Alert
      type="info"
      showIcon
      title="角色权限与业务硬门说明"
      style={{ marginBottom: 12 }}
      description={
        <div>
          <div>DB <code>Role.permissions</code> 是菜单/API 第一层运行时真源（进程缓存约 2 秒生效），本页勾选决定第一层放行。</div>
          <div>对账写操作、回款确认/对账/退款/退回/force 补录/分摊编辑、发票开具/驳回/作废/红冲/force 开票/DQ 重分类限 FINANCE/ADMIN；合同重开/强制发布/手动关闭后重开/负责人或签订人变更限 ADMIN。具体以后端 service 校验为准。</div>
          <div>客户/合同/发票/回款列表“读开放”（有 READ 可跨负责人浏览），写受负责人/归属与状态机约束；工作台、统计、回收站按归属收窄。</div>
          <div>勾选矩阵可收紧第一层 API 权限，但不能绕过 service 硬门与归属规则。</div>
        </div>
      }
    />
  );
}
