# 中文乱码与编码排障 Runbook

> 适用：qt-biz（Next.js 16 / Node / Prisma / PostgreSQL / Excel 导出）在 Windows PowerShell、Git-Bash、VS Code、macOS、Linux 下的中文显示问题。核对日期：2026-12-31。

## 1. 先判断乱码发生在哪一层

源码与应用默认编码都是 UTF-8。看到中文乱码时先对照下表定位层级，**不要在没确认前用 GBK 重新保存源码文件**：

| 你看到的现象 | 最可能的原因 | 去哪个章节 |
|---|---|---|
| 终端里 `git log` / `Get-Content` / `pnpm dev` 输出 `璁＄畻`、`绯荤粺` 这类字 | 文件/程序输出的是 UTF-8 字节，被 Windows 终端 codepage `936`（GBK）按 GBK 解码 | §2 Windows |
| Git-Bash 或 VS Code 集成终端中文变方块/`???` | mintty/集成终端 locale 不是 UTF-8，或字体缺中文字形 | §3 Git-Bash 与 VS Code |
| macOS / Linux shell 中文异常 | `LANG`/`LC_ALL` 是 `C`/`POSIX` 或非 UTF-8 locale，或终端 App 字符集不是 UTF-8 | §4 macOS / Linux |
| **只有浏览器页面里**某段文字显示 `???`、`锟斤拷`、`ä¸­æ–‡` | 可能是接口响应头、数据库连接/字段编码或字符串二次编码问题（`???` 往往已在写入数据库前丢失信息） | §6 浏览器与数据库 |
| 导出的 `.xlsx` 正常，**另存/手工生成的 CSV** 用 Excel 双击打开中文乱码 | CSV 没 UTF-8 BOM，被桌面 Excel 按系统 ANSI 解码（项目内置 CSV 导出已带 BOM） | §5 Excel 与导出 |

## 2. Windows PowerShell（最常见）

最快一次性修复当前会话并写入用户 `$PROFILE`：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\dev\enable-utf8.ps1
# 若当前就是 PowerShell，也可先对当前进程放行再跑脚本：
# Set-ExecutionPolicy -Scope Process Bypass; .\scripts\dev\enable-utf8.ps1
```

`scripts/dev/enable-utf8.ps1` 做的事（源码已核对）：

1. 当前会话执行 `chcp 65001`、设置 `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8`、`$OutputEncoding = UTF8`、`$PSDefaultParameterValues["Out-File:Encoding"] = "utf8"`。
2. 在 `$PROFILE` 中查找纯 ASCII 标记 `# === qt-biz terminal UTF-8 ===`；不存在则追加开始/结束标记块（块内注释为中文、以 UTF-8 追加到 profile），存在则跳过——**可重复运行不会重复追加**。卸载时从 `$PROFILE` 删除这对标记之间的整段即可。

如果只想手动改当前窗口、不改 profile：

```powershell
chcp 65001
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
git log --oneline -3
```

其他 Windows 注意点：

- 在 PowerShell 5.1 中不要用 `Get-Content xxx -Encoding Default` 读 UTF-8 无 BOM 文件（Default 会按 GBK 解），也不要依赖未指定编码的 `Out-File` 默认 UTF-16LE 去重定向脚本输入给要求 UTF-8 的程序。
- 如果运行 `git log` 看到提交信息变成 `\344\270...` 八进制转义，那不是乱码，是 Git 的 `core.quotepath` 默认转义非 ASCII 路径/内容；路径转义可设 `git config --global core.quotepath false`，提交说明乱码仍优先检查终端编码。
- **`.env` 与 shell 脚本请保存为 UTF-8 无 BOM**：Windows 记事本等工具可能写入 UTF-8 BOM（`EF BB BF`）。Node `dotenv` 和 TypeScript 能处理 BOM，但 `scripts/prod/_lib.sh` 的 preflight 用 `grep -q "^DATABASE_URL=" .env` 做行首匹配——如果 BOM 恰好落在某个被检查的 KEY 行首，会误判缺 key。项目 `.env.example` 首行是注释所以即便有 BOM 也不挡后续 KEY，但自定义 `.env` 建议无 BOM 保存。

## 3. Git-Bash（mintty）与 VS Code 集成终端

- **Git-Bash**：右键标题栏 → Options → Text，把 Locale 设为 `zh_CN` 或 `en_US`、Character set 设为 `UTF-8`，重开窗口。也可在 `~/.bashrc` 加 `export LANG=C.UTF-8` 和 `export LC_ALL=C.UTF-8`。确认所选 locale 在系统已生成（Git-Bash 自带 `C.UTF-8` 最稳）。
- **`dev-up.sh` 的 locale 兜底边界**：`scripts/dev/dev-up.sh` 写的是 `export LANG="${LANG:-C.UTF-8}"`（`LC_ALL` 同理）——**只在变量未设置或为空时补默认值**。如果你的终端已显式设了 `LANG=zh_CN.GBK`，变量非空不会被脚本改成 UTF-8；先在当前 shell 执行 `export LANG=C.UTF-8 LC_ALL=C.UTF-8` 再跑 `npm run dev:setup`。
- **VS Code 用户设置**（`settings.json`）建议：

```json
{
  "files.encoding": "utf8",
  "files.autoGuessEncoding": false,
  "terminal.integrated.env.windows": {
    "LANG": "C.UTF-8",
    "LC_ALL": "C.UTF-8"
  }
}
```

`files.autoGuessEncoding: false` 防止 VS Code 把合法 UTF-8 文件误判为 GBK 后按错误编码显示/保存。若改设置前文件已经乱码显示，先用右下角编码提示选择 **Reopen with Encoding → UTF-8** 确认内容恢复，再保存。

## 4. macOS / Linux

- 终端 App（Terminal.app / iTerm2）字符编码选 UTF-8；shell 配置里设 UTF-8 locale：

```bash
export LANG=en_US.UTF-8
export LC_ALL=en_US.UTF-8
locale
```

- 如果服务器最小化安装没有 `en_US.UTF-8`，用 `locale -a` 查看可用 UTF-8 locale（常见 `C.UTF-8`），改用实际存在的值，不要设置一个不存在的 locale 导致 Perl/Git 每次打印 locale warning。

## 5. Excel、CSV 与导出文件

- **项目 `.xlsx` 导出**：统一用 `exceljs` 生成真正的 OOXML 工作簿，中文没有 CSV 编码歧义；中文下载文件名由 `server/services/export/excel.ts` 的 `attachmentHeader()` 通过 RFC 5987 `filename*=UTF-8''<percent-encoded>`（外加 ASCII 兜底名）下发，Chrome/Edge/Safari 均可正确识别。
- **项目内置 CSV 下载已经带 BOM**：
  - 员工列表“导出”CSV（`app/(app)/admin/users/page.tsx`）显式在字符串前拼 `"\uFEFF"` 并以 `text/csv;charset=utf-8` 下载。
  - 对账中心“下载完整明细 CSV”同样拼 `"\uFEFF"`（`app/(app)/payments/reconciliation/page.tsx`）。
  - 银行流水导入解析器 `lib/reconciliation/statement-text.ts` 第一行会 `text.replace(/^\uFEFF/, "")` 去掉 BOM，因此**项目导出的带 BOM CSV 可以直接编辑后再导入，不会因 BOM 把表头变成 `﻿流水号`**。
- **用户自己用 Excel 另存的 CSV**：Excel 不同版本“另存为 CSV UTF-8（逗号分隔）”才保证带 BOM/UTF-8；选成普通“CSV（逗号分隔）”可能按系统 ANSI 写中文。重新用“数据 → 自文本/CSV”导入并选 `65001: Unicode (UTF-8)`，或另存为 `xlsx` 后导入。

## 6. 浏览器或数据库里乱码的排查顺序

1. **看网络响应头**：DevTools → Network → 对应 API → Headers。Next `NextResponse.json()` 默认返回 `application/json; charset=utf-8`，HTML 带 charset；确认中间没有代理把响应体重编码或改成错误 `Content-Type`。
2. **看原始字节还是 JSON 解析后错**：对比 `curl -s <接口>` 的字节（`curl ... | xxd | head`）与浏览器显示。`curl` 输出就错说明服务端/数据库源头已错；`curl` 正常只有浏览器错说明 HTML meta/前端字符串处理问题（`app/layout.tsx` 为 `<html lang="zh-CN">`，Next 默认带 UTF-8 meta）。
3. **检查 PostgreSQL 库编码与连接**：`psql` 中执行 `\l` 看数据库 `Encoding` 是否为 `UTF8`（本地 compose `POSTGRES_DB=qt_biz` 默认 UTF8）；如果数据是 `???`，问号本身已经是 ASCII，说明写入前某处把无法表示的字符替换成了问号，必须重新录正确数据，改终端编码救不回来。不要尝试在运行中的库上直接 `ALTER DATABASE ... LC_COLLATE` 修编码（LC_COLLATE 也不能对已初始化的库这样改）。
4. **MinIO 文件名与附件名**：`Attachment.originalName` 存在 PostgreSQL UTF-8 字段里，下载文件名由 `attachmentHeader` 编码；MinIO `objectKey` 用的是 ASCII 清洗后的 `slugFilename` + 扩展名（原始中文名不放进 objectKey），因此 MinIO 控制台看到 `file.pdf` 类 key 是**设计如此**，原中文文件名在 `originalName` 和下载响应头里。

## 7. 自检脚本用法与已知边界

在**仓库根目录**执行（脚本以当前 `pwd` 为扫描根）：

```bash
# macOS / Linux / Git-Bash
bash scripts/dev/utf8-doctor.sh
```

```powershell
# Windows PowerShell
.\scripts\dev\utf8-doctor.ps1
```

`utf8-doctor.sh` 共检查 5 项：① `locale` 的 LANG 是否含 UTF-8；② 中文测试字符串输出；③ `ts/tsx/js/mjs/cjs/json/md` 源码严格 UTF-8 解码；④ `git log -3` 是否出现常见乱码特征字；⑤ `~/.bashrc` 是否配置了 UTF-8 LANG。**注意脚本末尾没有显式 `exit`，最后一条 `echo` 会让进程退出码为 0**：自动化判断要检查输出是否含 `FAIL` 或“上面标红的就是问题源”，不要只信 `$?`。其他实现细节：

- 第 5 项只看 `~/.bashrc`：macOS 默认 zsh 读的是 `~/.zshrc`，所以即使 `.zshrc` 已正确配了 UTF-8，第 5 项仍可能黄色提示，结合自己的 shell 配置文件判断即可。
- 它用 `command -v python` 检查 Python——如果机器只装了 `python3` 而没有 `python` 别名，源码 UTF-8 体检那项会显示**黄色跳过**（不会判红），不要以为跳过等于检查过。
- 脚本里的“终端中文输出”测试实质是检查管道中的 UTF-8 字节与 grep 匹配，不能完全代替人眼看终端渲染；若字体缺中文字形显示方框，还需换终端字体（如 Sarasa Mono SC / Noto Sans Mono CJK SC / 系统自带中文字体）。
- 想单独批量验证工作区文本文件严格 UTF-8，可直接跑：

```bash
node --input-type=module -e 'import fs from "node:fs"; import { execFileSync } from "node:child_process"; const files=execFileSync("git",["ls-files","*.ts","*.tsx","*.md","*.json"],{encoding:"utf8"}).trim().split("\n").filter(Boolean); let bad=0; for(const f of files){try{new TextDecoder("utf-8",{fatal:true}).decode(fs.readFileSync(f));}catch(e){bad++;console.log("BAD UTF-8",f);}} console.log("checked",files.length,"bad",bad); if(bad) process.exit(1);'
```
