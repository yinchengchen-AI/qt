export type AnnouncementItem = {
  id: string;
  title: string;
  content: string;
  pinned: boolean;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  targetRoles: string[];
  publishUserId: string;
  publishAt: string;
  /** 当前用户已读时间; null = 未读 */
  readAt: string | null;
  /** 已读人数 / 应读人数 (按 targetRoles 计算, 空 = 全员) */
  readCount: number;
  readTotal: number;
};

export type AnnouncementReader = {
  userId: string;
  name: string;
  employeeNo: string;
  readAt: string;
};

export type AnnouncementReads = {
  total: number;
  readCount: number;
  unreadCount: number;
  readers: AnnouncementReader[];
};

export type AnnouncementListResponse = {
  list: AnnouncementItem[];
  total: number;
  page: number;
  pageSize: number;
};

export type AnnouncementSaveInput = {
  title: string;
  content: string;
  pinned: boolean;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  targetRoles: string[];
};
