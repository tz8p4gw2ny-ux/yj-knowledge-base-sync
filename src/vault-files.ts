import { FileSystemAdapter, Platform, TFile, TFolder, normalizePath, type FileManager, type Vault } from "obsidian";
import { checkVaultConfigPath, localFileConflict, type LocalFiles } from "./offline.ts";
import { ReaderError, uniquePath } from "./service.ts";

type DesktopFiles = {
  lstat(path: string): Promise<{ isSymbolicLink(): boolean; isFile(): boolean; nlink: number }>;
  readdir(path: string, options: { withFileTypes: true }): Promise<Array<{ name: string; isDirectory(): boolean }>>;
};
// Electron provides fs on desktop. Mobile uses Obsidian's vault adapter.
declare function require(name: "fs"): { promises: DesktopFiles };

function desktopFiles(vault: Vault) {
  if (Platform.isDesktopApp) {
    if (!(vault.adapter instanceof FileSystemAdapter)) throw new ReaderError("无法核验此仓库的磁盘路径，请使用本地仓库。");
    return { adapter: vault.adapter, fs: require("fs").promises };
  }
  return null;
}

async function safePath(vault: Vault, path: string): Promise<string> {
  const relative = uniquePath(path);
  if (normalizePath(relative) !== relative) throw new ReaderError("资料路径在当前设备上有歧义，请联系发布人员。");
  checkVaultConfigPath(relative, normalizePath(vault.configDir));
  const desktop = desktopFiles(vault);
  if (!desktop) return relative;
  const { adapter, fs } = desktop;
  const base = adapter.getBasePath().replace(/\\/g, "/").replace(/\/$/, "");
  if (adapter.getFullPath(relative).replace(/\\/g, "/") !== base + "/" + relative) {
    throw new ReaderError("资料路径被重定向，已停止同步。请检查本地目录。");
  }
  let current = base;
  for (const part of relative.split("/")) {
    current += "/" + part;
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink > 1)) {
        throw new ReaderError("资料路径包含本地链接，已停止同步。请把链接移出目标目录后重试。");
      }
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") break;
      throw error;
    }
  }
  return relative;
}

export function localDirectory(vault: Vault) {
  return {
    stat: async (path: string) => vault.adapter.stat(await safePath(vault, path)),
    list: async (path: string) => {
      if (path) await safePath(vault, path);
      const desktop = desktopFiles(vault);
      if (!desktop) return vault.adapter.list(path);
      const entries = await desktop.fs.readdir(desktop.adapter.getFullPath(path), { withFileTypes: true });
      const result: { files: string[]; folders: string[] } = { files: [], folders: [] };
      for (const entry of entries) {
        result[entry.isDirectory() ? "folders" : "files"].push(path ? path + "/" + entry.name : entry.name);
      }
      return result;
    },
  };
}

export class ObsidianShelf implements LocalFiles {
  constructor(private vault: Vault, private fileManager: FileManager) {}

  async exists(path: string): Promise<boolean> {
    return this.vault.adapter.exists(await safePath(this.vault, path));
  }

  async read(path: string): Promise<ArrayBuffer | null> {
    const file = this.vault.getAbstractFileByPath(await safePath(this.vault, path));
    if (!file) return null;
    if (!(file instanceof TFile)) throw new ReaderError("有同名本地文件夹占用了资料路径，请调整本地目录后重试。");
    return this.vault.readBinary(file);
  }

  async write(path: string, data: ArrayBuffer, createOnly = false): Promise<void> {
    path = await safePath(this.vault, path);
    const current = this.vault.getAbstractFileByPath(path);
    if (current instanceof TFile) {
      if (createOnly) throw localFileConflict();
      await this.vault.modifyBinary(current, data);
    } else if (!current) {
      await this.parents(path);
      if (await this.exists(path)) throw localFileConflict();
      await this.vault.createBinary(path, data);
    } else throw new ReaderError("有同名文件夹占用了资料路径。");
  }

  async move(from: string, to: string): Promise<void> {
    const file = this.vault.getAbstractFileByPath(await safePath(this.vault, from));
    if (!(file instanceof TFile)) return;
    await this.parents(await safePath(this.vault, to));
    await safePath(this.vault, from);
    await this.vault.rename(file, await safePath(this.vault, to));
  }

  async remove(path: string): Promise<void> {
    const file = this.vault.getAbstractFileByPath(await safePath(this.vault, path));
    if (file instanceof TFile) await this.fileManager.trashFile(file);
  }

  async makeFolder(path: string): Promise<boolean> {
    path = await safePath(this.vault, path);
    const item = this.vault.getAbstractFileByPath(path);
    if (item instanceof TFolder) return false;
    if (item) throw new ReaderError("正式资料的文件夹路径已被本地文件占用。");
    await this.parents(path);
    await this.vault.createFolder(await safePath(this.vault, path));
    return true;
  }

  async moveEmptyFolder(from: string, to: string): Promise<boolean> {
    const folder = this.vault.getAbstractFileByPath(await safePath(this.vault, from));
    if (!(folder instanceof TFolder) || folder.children.length) return false;
    const contents = await localDirectory(this.vault).list(from);
    if (contents.files.length || contents.folders.length) return false;
    await this.parents(await safePath(this.vault, to));
    if (folder.children.length) return false;
    await safePath(this.vault, from);
    await this.vault.rename(folder, await safePath(this.vault, to));
    return true;
  }

  private async parents(path: string): Promise<void> {
    const end = path.lastIndexOf("/");
    if (end < 0) return;
    const folder = await safePath(this.vault, path.slice(0, end));
    if (this.vault.getAbstractFileByPath(folder)) return;
    await this.parents(folder);
    if (!this.vault.getAbstractFileByPath(folder)) await this.vault.createFolder(await safePath(this.vault, folder));
  }
}
