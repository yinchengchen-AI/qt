// 下载归档包（OPERATION_LOG.EXPORT）——直接返回 gzip 二进制流，不走 ok 包装
import { ACTION, RESOURCE } from '@/lib/shared/permissions';
import { requirePermission } from '@/server/auth/permissions';
import { requireSession } from '@/server/auth/session';
import { err } from '@/server/http/api';
import { runWithRequestContext } from '@/server/http/request-context';
import { openArchiveDownload } from '@/server/services/system/archive';
import { attachmentHeader } from '@/server/services/export/excel';

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      requirePermission(user.roleCode, RESOURCE.OPERATION_LOG, ACTION.EXPORT);
      const { id } = await params;
      const file = await openArchiveDownload(user, id);
      return new Response(file.body as unknown as BodyInit, {
        status: 200,
        headers: {
          'Content-Type': 'application/gzip',
          'Content-Disposition': attachmentHeader(file.fileName),
          'Content-Length': String(file.size),
          'Cache-Control': 'private, no-store',
        },
      });
    } catch (e) {
      return err(e);
    }
  });
}
