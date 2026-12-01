import { officialFolder, type Layout } from "./offline.ts";
import { checksum, endpoint, ReaderError, uniquePath } from "./service.ts";

export function workbenchAddress(server: string, libraryId?: number, file?: string): string {
  const url = endpoint(server);
  const base = url.pathname.replace(/\/+$/, "");
  if (libraryId !== undefined && (!Number.isSafeInteger(libraryId) || libraryId < 1)) {
    throw new ReaderError("知识库编号无效。");
  }
  url.pathname = base + (libraryId === undefined ? "/workbench" : `/workbench/${libraryId}`);
  if (file && libraryId !== undefined) url.searchParams.set("path", uniquePath(file));
  return url.href;
}

export function authorizationPage(server: string, libraryId?: number): string {
  const url = new URL(workbenchAddress(server, libraryId));
  if (libraryId === undefined) {
    url.searchParams.set("view", "request");
    url.hash = "request";
  } else {
    url.pathname += "/manage";
    url.searchParams.set("section", "access");
  }
  return url.href;
}

export function officialPath(localPath: string, layout: Layout = "shelf"): string {
  if (layout === "source") return uniquePath(localPath);
  const prefix = officialFolder + "/";
  if (!localPath.startsWith(prefix)) throw new ReaderError("请先打开「正式资料」目录里的文件。");
  return uniquePath(localPath.slice(prefix.length));
}

export async function approvedCitation(
  server: string,
  libraryId: number,
  libraryName: string,
  path: string,
  current: Map<string, string | null>,
  local: ArrayBuffer,
): Promise<{ link: string; text: string }> {
  const expected = current.get(path);
  if (!expected) throw new ReaderError("该文件已不在服务器当前可见的正式目录，请刷新授权或同步。");
  if (await checksum(local) !== expected) {
    throw new ReaderError("本地文件与当前批准版不一致，请先同步正式资料，再核验出处。");
  }
  const link = workbenchAddress(server, libraryId, path);
  return { link, text: `知识库：${libraryName}\n正式文件：${path}\n网页出处：${link}\n版本指纹（SHA-256）：${expected}` };
}
