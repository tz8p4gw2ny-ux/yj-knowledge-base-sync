import { TFile, TFolder, normalizePath, type FileManager, type Vault } from "obsidian";
import { checkVaultConfigPath, localFileConflict, type LocalFiles } from "./offline.ts";
import { ReaderError } from "./service.ts";

export class ObsidianShelf implements LocalFiles {
  constructor(private vault: Vault, private fileManager: FileManager) {}

  private documentPath(path: string): string {
    const normalized = normalizePath(path);
    checkVaultConfigPath(normalized, normalizePath(this.vault.configDir));
    return normalized;
  }

  exists(path: string): boolean {
    return !!this.vault.getAbstractFileByPath(this.documentPath(path));
  }

  async read(path: string): Promise<ArrayBuffer | null> {
    const file = this.vault.getAbstractFileByPath(this.documentPath(path));
    if (!file) return null;
    if (!(file instanceof TFile)) throw new ReaderError("有同名本地文件夹占用了资料路径，请调整本地目录后重试。");
    return this.vault.readBinary(file);
  }

  async write(path: string, data: ArrayBuffer, createOnly = false): Promise<void> {
    path = this.documentPath(path);
    const current = this.vault.getAbstractFileByPath(path);
    if (current instanceof TFile) {
      if (createOnly) throw localFileConflict(path);
      await this.vault.modifyBinary(current, data);
    } else if (!current) {
      await this.parents(path);
      await this.vault.createBinary(path, data);
    } else throw new ReaderError("有同名文件夹占用了资料路径。");
  }

  async move(from: string, to: string): Promise<void> {
    const file = this.vault.getAbstractFileByPath(this.documentPath(from));
    if (!(file instanceof TFile)) return;
    const destination = this.documentPath(to);
    await this.parents(destination);
    await this.vault.rename(file, destination);
  }

  async remove(path: string): Promise<void> {
    const file = this.vault.getAbstractFileByPath(this.documentPath(path));
    if (file instanceof TFile) await this.fileManager.trashFile(file);
  }

  async makeFolder(path: string): Promise<boolean> {
    const item = this.vault.getAbstractFileByPath(this.documentPath(path));
    if (item instanceof TFolder) return false;
    if (item) throw new ReaderError("正式资料的文件夹路径已被本地文件占用。");
    await this.parents(path);
    await this.vault.createFolder(this.documentPath(path));
    return true;
  }

  async moveEmptyFolder(from: string, to: string): Promise<boolean> {
    const folder = this.vault.getAbstractFileByPath(this.documentPath(from));
    if (!(folder instanceof TFolder) || folder.children.length) return false;
    const destination = this.documentPath(to);
    await this.parents(destination);
    if (folder.children.length) return false;
    await this.vault.rename(folder, destination);
    return true;
  }

  private async parents(path: string): Promise<void> {
    const parts = path.split("/");
    parts.pop();
    if (!parts.length) return;
    const folder = parts.join("/");
    if (this.vault.getAbstractFileByPath(folder)) return;
    await this.parents(folder);
    if (!this.vault.getAbstractFileByPath(folder)) await this.vault.createFolder(folder);
  }
}
