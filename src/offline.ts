import { checksum, ReaderError, shelfPath, type Entry } from "./service.ts";
import { reservedGuidePaths } from "./mobile-guide.ts";

export const officialFolder = "正式资料";
const archiveFolder = "本地保留";
const privateFolder = "个人工作稿";

export function checkVaultConfigPath(path: string, configDir: string): void {
  const target = path.normalize("NFC").toUpperCase();
  const config = configDir.normalize("NFC").toUpperCase();
  if (target === config || target.startsWith(config + "/") || config.startsWith(target + "/")) {
    throw new ReaderError("正式资料路径与当前仓库的 Obsidian 配置目录冲突，请调整同步目录后重试。");
  }
}

export type LocalFiles = {
  read(path: string): Promise<ArrayBuffer | null>;
  exists(path: string): Promise<boolean> | boolean;
  write(path: string, content: ArrayBuffer, createOnly?: boolean): Promise<void>;
  move(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
  makeFolder(path: string): Promise<boolean>;
  moveEmptyFolder(from: string, to: string): Promise<boolean>;
};

export type Retention = Record<"moved" | "withdrawn" | "edited", boolean>;

export function retentionFrom(value: Partial<Retention> | null | undefined): Retention {
  return { moved: value?.moved !== false, withdrawn: value?.withdrawn !== false, edited: value?.edited !== false };
}

export type Layout = "shelf" | "source";
export type Selection = { server: string; account: string; libraryId: number; name: string; layout?: Layout };

export function assertSelection(previous: Selection | null, next: Selection): void {
  if (previous && (previous.server !== next.server || previous.account !== next.account || previous.libraryId !== next.libraryId ||
      (previous.layout ?? "shelf") !== (next.layout ?? "shelf"))) {
    throw new ReaderError("当前仓库已绑定一个账号、正式库和同步目录方式。切换时请使用另一个本地仓库。");
  }
}

type DirectoryProbe = {
  stat(path: string): Promise<{ type: "file" | "folder" } | null>;
  list(path: string): Promise<{ files: string[]; folders: string[] }>;
};

export async function assertEmptyOfficialFolder(adapter: DirectoryProbe): Promise<void> {
  const destination = await adapter.stat(officialFolder);
  if (!destination) return;
  if (destination.type === "file") {
    throw new ReaderError("仓库根目录已有名为「正式资料」的文件。请重命名该文件后再连接。");
  }
  const { files, folders } = await adapter.list(officialFolder);
  if (files.length || folders.length) {
    throw new ReaderError("现有「正式资料」目录里已有内容。请先把该目录重命名留存，再连接。");
  }
}

export function localFileConflict(): ReaderError {
  return new ReaderError("目标位置已有未由本插件同步的同名文件。请移到个人目录后重试。");
}

export function checkLayout(current: Map<string, string | null>, layout: Layout): void {
  if (layout === "shelf") return;
  for (const path of current.keys()) {
    const first = path.split("/")[0];
    if (first === archiveFolder || first === privateFolder || Array.from(reservedGuidePaths).some((name) => name.toLowerCase() === first.toLowerCase())) {
      throw new ReaderError(`源库已使用「${first}」，请选择「独立正式资料目录」以保留该文件夹。`);
    }
  }
}

/**
 * Maintain one local shelf from a complete authorized catalog. Local work is
 * left alone unless it occupies a managed destination, in which case a local
 * copy is saved before replacement. No state changes are sent back.
 */
export async function refreshShelf(
  files: LocalFiles,
  known: Entry[],
  current: Map<string, string | null>,
  fetchFile: (hash: string) => Promise<ArrayBuffer>,
  saveIndex: (index: Entry[]) => Promise<void>,
  stop: () => boolean,
  layout: Layout = "shelf",
  retention = retentionFrom(undefined),
  incremental = false,
): Promise<{ downloaded: number; createdFolders: number; retired: number; savedEdits: number; discarded: number }> {
  const index = new Map(known.map(({ path, hash }) => [shelfPath(path), hash]));
  for (const catalog of [index, current]) {
    checkLayout(catalog, layout);
    for (const [path, hash] of catalog) {
      if (shelfPath(path) !== path || path.endsWith("/") !== (hash === null)) {
        throw new ReaderError("资料索引的路径或类型异常，已停止同步。");
      }
    }
  }
  const localPath = (path: string) => layout === "source" ? path : `${officialFolder}/${path}`;
  const result = { downloaded: 0, createdFolders: 0, retired: 0, savedEdits: 0, discarded: 0 };
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const writeIndex = () => saveIndex(Array.from(index, ([path, hash]) => ({ path, hash })));
  const assertRunning = () => {
    if (stop()) throw new ReaderError("已停止本次同步。");
  };
  const archivePath = async (path: string) => {
    let attempt = 0;
    for (;;) {
      const candidate = `${archiveFolder}/${stamp}${attempt ? "-" + attempt : ""}/${path}`;
      if (!await files.exists(candidate)) return candidate;
      attempt++;
    }
  };

  // Handle paths removed from the authorized directory first so a rename
  // that differs only in case also works on a case-insensitive file system.
  const currentParents = new Set<string>();
  for (const path of current.keys()) {
    for (let slash = path.indexOf("/"); slash >= 0; slash = path.indexOf("/", slash + 1)) {
      currentParents.add(path.slice(0, slash + 1));
    }
  }
  const retired = [...index.keys()].filter((path) => !current.has(path)).sort((a, b) => b.length - a.length);
  const removedHashes = new Map<string, number>();
  const addedHashes = new Map<string, number>();
  if (incremental && (!retention.moved || !retention.withdrawn)) {
    for (const path of retired) {
      const hash = index.get(path);
      if (hash) removedHashes.set(hash, (removedHashes.get(hash) ?? 0) + 1);
    }
    for (const [path, hash] of current) {
      if (hash && !index.has(path)) addedHashes.set(hash, (addedHashes.get(hash) ?? 0) + 1);
    }
  }
  for (const path of retired) {
    assertRunning();
    const target = localPath(path);
    if (path.endsWith("/")) {
      if (!currentParents.has(path) && await files.moveEmptyFolder(target.slice(0, -1), await archivePath(path.slice(0, -1)))) result.retired++;
    } else {
      const contents = await files.read(target);
      if (contents) {
        const approvedHash = index.get(path)!;
        const edited = await checksum(contents) !== approvedHash;
        const added = addedHashes.get(approvedHash) ?? 0;
        // Access changes can hide a path. Treat these removals and ambiguous
        // pairs as recoverable, even if deletion is enabled for published changes.
        let preserve = true;
        if (incremental) {
          if (edited) preserve = retention.edited;
          else if (!added) preserve = retention.withdrawn;
          else if (removedHashes.get(approvedHash) === 1 && added === 1) preserve = retention.moved;
        }
        assertRunning();
        if (preserve) {
          await files.move(target, await archivePath(path));
          result.retired++;
        } else {
          await files.remove(target);
          result.discarded++;
        }
      }
    }
    index.delete(path);
    await writeIndex();
  }

  for (const [path, remoteHash] of current) {
    assertRunning();
    const target = localPath(path);
    if (remoteHash === null) {
      if (await files.makeFolder(target.slice(0, -1))) result.createdFolders++;
      if (!index.has(path)) {
        index.set(path, null);
        await writeIndex();
      }
      continue;
    }
    const content = await files.read(target);
    const localHash = content ? await checksum(content) : null;
    if (localHash !== remoteHash) {
      const managed = index.has(path);
      if (content && !managed) throw localFileConflict();
      const downloaded = await fetchFile(remoteHash);
      assertRunning();
      // A document can be open in the editor while its replacement downloads.
      const latest = await files.read(target);
      const latestHash = latest ? await checksum(latest) : null;
      if (latestHash !== remoteHash) {
        if (latest && latestHash !== index.get(path)) {
          if (!managed) throw localFileConflict();
          if (retention.edited) {
            await files.write(await archivePath(path), latest, true);
            result.savedEdits++;
          } else result.discarded++;
        }
        await files.write(target, downloaded, !managed);
        result.downloaded++;
      }
    }
    if (index.get(path) !== remoteHash) {
      index.set(path, remoteHash);
      await writeIndex();
    }
  }
  return result;
}
