// 浏览器端上传工具 - 通过 Next.js 同源代理上传到 MinIO（非浏览器直连 MinIO）
// 用法:
//   const res = await uploadFileToMinIO(file, { contractId });
//   const res = await uploadFileToMinIO(file, { invoiceId });
//   ProFormUploadButton 的 customRequest 里用 proCustomRequest({ message }) 包一下即可
export type UploadedAttachment = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  uploadedBy: string;
  uploadedAt: string;
};

export type AttachmentCategory = "GENERAL" | "AVATAR" | "ID_CARD_FRONT" | "ID_CARD_BACK" | "CERTIFICATE";

export type UploadOpts = {
  contractId?: string | null;
  invoiceId?: string | null;
  employeeProfileId?: string | null;
  // 合同交付物附件标记 (true = 这是合同详情"交付物"tab 的实际交付文件);
  // 详情页"交付物"tab 走这个, 写权限仅 admin / 合同签订人 / 合同负责人
  isDeliverable?: boolean;
  // P0-10: 附件分类。头像传 AVATAR,身份证正反传 ID_CARD_FRONT/BACK,证书扫描件传 CERTIFICATE,其他传 GENERAL(默认)
  category?: AttachmentCategory;
};

export async function uploadFileToMinIO(file: File, opts: UploadOpts = {}): Promise<UploadedAttachment> {
  // 1. 调后端拿 PUT URL
  const presignRes = await fetch("/api/files/presign-upload", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "include",
    body: JSON.stringify({
      filename: file.name,
      mimeType: file.type || "application/octet-stream",
      size: file.size,
      contractId: opts.contractId ?? null,
      invoiceId: opts.invoiceId ?? null,
      employeeProfileId: opts.employeeProfileId ?? null,
      isDeliverable: opts.isDeliverable === true,
      category: opts.category ?? "GENERAL"
    })
  });
  if (!presignRes.ok) {
    const t = await presignRes.text();
    throw new Error(`presign 失败: ${presignRes.status} ${t.slice(0, 200)}`);
  }
  const presign = (await presignRes.json()) as {
    code: number;
    data: { attachmentId: string; url: string; objectKey: string; expiresAt: string };
  };
  if (presign.code !== 0) {
    throw new Error("presign 返回非成功 code");
  }
  const { attachmentId, url } = presign.data;

  // 2. PUT 到同源 Next.js 上传代理(由服务端鉴权后写 MinIO)
  // 注意:url 走的是 Next.js 同源代理 /api/files/upload/{id},不是 MinIO 直连,
  // 所以需要 credentials: "include" 把 next-auth 的 session cookie 带上,
  // 否则服务端 requireSession() 会 401。
  const putRes = await fetch(url, {
    method: "PUT",
    body: file,
    credentials: "include"
  });
  if (!putRes.ok) {
    throw new Error(`上传到 MinIO 失败: ${putRes.status} ${putRes.statusText}`);
  }

  return {
    id: attachmentId,
    name: file.name,
    mimeType: file.type || "application/octet-stream",
    size: file.size,
    uploadedBy: "self", // 服务端实际是登录用户;这里仅供表单占位
    uploadedAt: new Date().toISOString()
  };
}

// antd Upload 组件的 customRequest 适配:
//   1) 调 uploadFileToMinIO
//   2) 成功:onSuccess({ status: "done", response: { id, name, mimeType, size, uploadedBy, uploadedAt } })
//      (ProForm 会把这个对象序列化进表单字段值)
//   3) 失败:onError(err) + antd message 弹错
// 用 any 适配 antd 内部 UploadRequestOption 的复杂类型(antd 的 xhr 形参
// 是 XMLHttpRequest | UploadRequestFile 联合类型,这里只需要一个占位 XHR;
// 自定义 customRequest 永远不读它)。
export function proCustomRequest(opts: UploadOpts = {}) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- antd UploadRequestOption 的 onSuccess 签名是 (response, xhr)，调用方依赖 antd 类型拉进来会拆不完
  return (options: any): void => {
    const file = options.file as File | undefined;
    if (!file) {
      options.onError?.(new Error("空文件"));
      return;
    }
    // 异步执行(返回 void 即可,不要让 onSuccess 同步等 PUT 完成)
    void (async () => {
      try {
        const res = await uploadFileToMinIO(file, opts);
        options.onSuccess?.(res, new XMLHttpRequest());
      } catch (e) {
        const err = e as Error;
        options.onError?.(err);
        // 错误提示由调用方(ProForm 页面)用 AntdApp.useApp().message.error 弹
      }
    })();
  };
}
