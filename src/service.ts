export type Reply = { status: number; data: unknown; bytes: ArrayBuffer };
export type Transport = (url: string, options: {
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
}) => Promise<Reply>;

export type Library = { id: number; name: string };
export type LibraryRole = "owner" | "editor" | "viewer";
export type FolderRule = { path: string; level: "read" | "write" | "none" };
export type LibraryPermission = { role: LibraryRole; rules: FolderRule[] | null };
export type GrantRecord = {
  vault_id: number; vault_name: string; username: string; reason: string;
  status: string; created_at: number; expires_at: number;
};
export type AuthorizationSummary = { mine: GrantRecord[]; managed: Library[] };
export type DepartmentAuthorizations = {
  vault: Library;
  grants: GrantRecord[];
  members: Array<{ username: string; role: LibraryRole }>;
  events: Array<{ actor: string; action: string; subject: string; detail: string; created_at: number }>;
};
export type Entry = { path: string; hash: string | null };
export type CatalogCursor = { revision: number; accessKey: string | null };
export type Catalog = { cursor: CatalogCursor; entries: Map<string, string | null>; incremental: boolean };
type Change = { path: string; hash: string; deleted: boolean; rev: number };
type Page = { changes: Change[]; head: number; more: boolean; role?: string; access?: { rev: number; rules: unknown[] } };

export class ReaderError extends Error {
  readonly status: number;

  constructor(message: string, status = 0) {
    super(message);
    this.status = status;
  }
}

export function endpoint(text: string): URL {
  let address: URL;
  try {
    address = new URL(text.trim());
  } catch {
    throw new ReaderError("请填写完整的服务器地址，以 http:// 或 https:// 开头。");
  }
  if (address.protocol !== "http:" && address.protocol !== "https:" || address.username || address.password ||
      address.hash || address.search) {
    throw new ReaderError("服务器地址只接受 HTTP 或 HTTPS，地址中不能带账号、密码或查询参数。");
  }
  address.pathname = address.pathname.replace(/\/+$/, "");
  return address;
}

function validatePath(path: string, allowHidden: boolean): string {
  const invalid = () => new ReaderError("资料路径不安全或不兼容，请联系发布人员检查目录和文件名。");
  if (typeof path !== "string" || !path || path.length > 1024) throw invalid();
  const normalized = path.normalize("NFC");
  // eslint-disable-next-line no-control-regex -- Windows filenames cannot contain control characters.
  const illegal = /[\\:<>|?*"\x00-\x1f\x7f\u00a0\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u;
  for (const part of normalized.split("/")) {
    if (!part || part.length > 255 || part === "." || part === ".." || (!allowHidden && part.startsWith(".")) ||
        illegal.test(part) || /[ .]$/u.test(part) || /~[0-9]+(?:\.|$)/i.test(part) ||
        /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(part)) {
      throw invalid();
    }
  }
  return normalized;
}

export function uniquePath(path: string): string {
  return validatePath(path, false);
}

const digestPattern = /^[a-f0-9]{64}$/;
const folderSentinel = "/.obsisync-folder";

export function shelfPath(path: string): string {
  return path.endsWith("/") ? uniquePath(path.slice(0, -1)) + "/" : uniquePath(path);
}

function accessKey(page: Page): string | null {
  const access = page.access;
  if (!access || !Number.isSafeInteger(access.rev) || !Array.isArray(access.rules) || typeof page.role !== "string") return null;
  return JSON.stringify([page.role, access.rev, access.rules.map((rule) => JSON.stringify(rule)).sort()]);
}

function isRole(role: unknown): role is LibraryRole {
  return role === "viewer" || role === "editor" || role === "owner";
}

function isLibrary(value: Library): boolean {
  return !!value && Number.isSafeInteger(value.id) && value.id > 0 && typeof value.name === "string";
}

function isFolderRule(value: unknown): value is FolderRule {
  const rule = value as Partial<FolderRule> | null;
  return !!rule && typeof rule.path === "string" &&
    (rule.level === "read" || rule.level === "write" || rule.level === "none");
}

function grantList(items: unknown): items is GrantRecord[] {
  return Array.isArray(items) && items.every((row: GrantRecord) => row &&
    Number.isSafeInteger(row.vault_id) && typeof row.vault_name === "string" && typeof row.username === "string" &&
    typeof row.reason === "string" && typeof row.status === "string" &&
    Number.isSafeInteger(row.created_at) && Number.isSafeInteger(row.expires_at));
}

export async function checksum(bytes: ArrayBuffer): Promise<string> {
  if (typeof crypto === "undefined" || !crypto.subtle) throw new ReaderError("当前 Obsidian 无法校验文件，请更新应用后重试。");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Only the server contract is shared with the backend. No content mutation routes are exposed. */
export class LibraryService {
  private origin: string;
  private send: Transport;
  private token: string;

  constructor(origin: string, send: Transport, token = "") {
    this.origin = origin;
    this.send = send;
    this.token = token;
  }

  private async query(path: string, post?: Record<string, string>): Promise<Reply> {
    const headers: Record<string, string> = {};
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (post) headers["Content-Type"] = "application/json";
    let response: Reply;
    const timers = typeof window === "undefined" ? { setTimeout, clearTimeout } : window;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new ReaderError("服务器响应超时，请检查网络后重试。");
    try {
      const request = this.send(`${this.origin.replace(/\/+$/, "")}/api/v1${path}`, {
        method: post ? "POST" : "GET", headers, body: post && JSON.stringify(post),
      });
      response = await Promise.race([request, new Promise<never>((_, reject) => {
        timer = timers.setTimeout(() => reject(timedOut), 60_000);
      })]);
    } catch (error) {
      if (error === timedOut) throw timedOut;
      throw new ReaderError("无法连接服务器。请检查地址、端口和 Wi-Fi 或蜂窝数据。");
    } finally {
      timers.clearTimeout(timer);
    }
    const status = response.status;
    if (status >= 200 && status < 300) return response;
    if (status === 401) throw new ReaderError(post ? "账号或密码错误，请核对后重试。" : "登录已过期，请重新登录。", status);
    if (status === 403 || status === 404) {
      throw new ReaderError(post ? "该账号未开通此同步入口，或服务器地址有误。" : "当前无法访问此资料，请核对授权或联系管理员。", status);
    }
    if (status === 429) throw new ReaderError("请求过于频繁，请稍后再试。", status);
    throw new ReaderError("同步服务暂时不可用，请稍后重试。", status);
  }

  async signIn(username: string, password: string, deviceName = "YJ Knowledge base sync"): Promise<string> {
    let server: Reply;
    try {
      server = await this.query("/ping");
    } catch (error) {
      if (error instanceof ReaderError && error.status === 404) throw new ReaderError("此地址没有同步接口，请核对服务器地址和端口。");
      throw error;
    }
    if ((server.data as { app?: string } | undefined)?.app !== "obsisync") {
      throw new ReaderError("此地址没有兼容的同步接口，请核对服务器地址和端口。");
    }
    const response = await this.query("/auth/login", { username, password, device_name: deviceName });
    const token = (response.data as { token?: string } | undefined)?.token;
    if (typeof token !== "string" || !token) throw new ReaderError("登录接口返回了无效结果，请联系管理员。");
    this.token = token;
    return token;
  }

  async signOut(): Promise<void> {
    await this.query("/auth/logout", {});
  }

  async libraries(): Promise<Library[]> {
    const response = await this.query("/vaults");
    const items = (response.data as { vaults?: Library[] } | undefined)?.vaults;
    if (!Array.isArray(items) || items.some((item) => !item || !Number.isSafeInteger(item.id) ||
      item.id < 1 || typeof item.name !== "string")) {
      throw new ReaderError("服务器没有返回有效的授权列表，请联系管理员。");
    }
    return items.map(({ id, name }) => ({ id, name }));
  }

  async confirmLibrary(id: number): Promise<Library> {
    const library = (await this.libraries()).find((item) => item.id === id);
    if (!library) throw new ReaderError("此库已不在当前授权列表，同步暂停。", 403);
    return library;
  }

  async libraryPermission(id: number): Promise<LibraryPermission> {
    if (!Number.isSafeInteger(id) || id < 1) throw new ReaderError("知识库编号无效。");
    const { data } = await this.query(`/vaults/${id}/changes?since=0&limit=1`);
    const page = data as Page;
    if (!isRole(page?.role)) throw new ReaderError("当前服务器没有返回库角色。");
    const effective = page.access?.rules;
    const rules = Array.isArray(effective) && effective.every(isFolderRule) ? effective : null;
    return { role: page.role, rules };
  }

  async authorizationSummary(): Promise<AuthorizationSummary | null> {
    try {
      const { data } = await this.query("/workbench/authorizations");
      const result = data as AuthorizationSummary;
      if (!grantList(result?.mine) || !Array.isArray(result.managed) || !result.managed.every(isLibrary)) {
        throw new ReaderError("授权记录格式无效，请联系管理员。");
      }
      return result;
    } catch (error) {
      if (error instanceof ReaderError && error.status === 404) return null;
      throw error;
    }
  }

  async departmentAuthorizations(id: number): Promise<DepartmentAuthorizations> {
    if (!Number.isSafeInteger(id) || id < 1) throw new ReaderError("知识库编号无效。");
    const { data } = await this.query(`/vaults/${id}/workbench/authorizations`);
    const result = data as DepartmentAuthorizations;
    if (!isLibrary(result?.vault) || result.vault.id !== id || !grantList(result.grants) ||
      !Array.isArray(result.members) || !result.members.every((row) => row && typeof row.username === "string" && isRole(row.role)) ||
      !Array.isArray(result.events) || !result.events.every((row) => row && typeof row.actor === "string" &&
        typeof row.action === "string" && typeof row.subject === "string" && typeof row.detail === "string" && Number.isSafeInteger(row.created_at))) {
      throw new ReaderError("部门授权记录格式无效，请联系管理员。");
    }
    return result;
  }

  async catalog(id: number, previous?: CatalogCursor | null, index: Entry[] = []): Promise<Catalog> {
    await this.confirmLibrary(id);
    const usable = previous?.accessKey && Number.isSafeInteger(previous.revision) && previous.revision > 0;
    const result = await this.readChanges(id, usable ? previous : null, index);
    if (result) return result;
    const full = await this.readChanges(id, null, []);
    if (!full) throw new ReaderError("读取时服务器授权或版本发生变化，请重新同步。");
    return full;
  }

  private async readChanges(id: number, previous: CatalogCursor | null, index: Entry[]): Promise<Catalog | null> {
    const current = new Map(previous ? index.map(({ path, hash }) => [shelfPath(path), hash]) : []);
    const spellingsInChanges = new Map<string, string>();
    let cursor = previous?.revision ?? 0;
    let checkpoint = previous?.accessKey;
    let page: Page;
    do {
      const result = await this.query(`/vaults/${id}/changes?since=${cursor}&limit=1000`);
      page = result.data as Page;
      if (!Array.isArray(page?.changes) || !Number.isSafeInteger(page.head) || page.head < 0 || typeof page.more !== "boolean") {
        throw new ReaderError("服务器目录返回异常，请稍后刷新。");
      }
      const key = accessKey(page);
      if (page.head < cursor || (checkpoint !== undefined && checkpoint !== key)) return null;
      checkpoint = key;
      for (const change of page.changes) {
        if (!change || typeof change.path !== "string" || typeof change.deleted !== "boolean" ||
            !Number.isSafeInteger(change.rev) || change.rev <= cursor || change.rev > page.head) {
          throw new ReaderError("服务器返回了无效的文件记录。");
        }
        cursor = change.rev;
        const folder = change.path.endsWith(folderSentinel);
        const source = folder ? change.path.slice(0, -folderSentinel.length) : change.path;
        const canonical = validatePath(source, true);
        if (canonical.split("/").some((part) => part.startsWith("."))) continue;
        const path = canonical + (folder ? "/" : "");
        if (change.deleted) {
          current.delete(path);
          spellingsInChanges.delete(path);
          continue;
        }
        if (!folder && !digestPattern.test(change.hash)) throw new ReaderError("服务器文件缺少有效的内容校验值。");
        const spelling = spellingsInChanges.get(path);
        if (spelling !== undefined && spelling !== source) throw new ReaderError("正式资料中有 Unicode 同名路径，请管理员检查。");
        spellingsInChanges.set(path, source);
        current.set(path, folder ? null : change.hash);
      }
      if (page.more && !page.changes.length) throw new ReaderError("目录读取未完成，请稍后刷新。");
    } while (page.more);
    const spellings = new Map<string, { path: string; directory: boolean }>();
    for (const path of current.keys()) {
      const components = path.replace(/\/$/, "").split("/");
      let relative = "";
      for (let index = 0; index < components.length; index++) {
        relative += (index ? "/" : "") + components[index];
        const directory = index < components.length - 1 || path.endsWith("/");
        const key = relative.toUpperCase();
        const match = spellings.get(key);
        if (match && (match.path !== relative || match.directory !== directory)) {
          throw new ReaderError("正式资料中有无法兼容的同名文件或文件夹，请管理员检查。");
        }
        spellings.set(key, { path: relative, directory });
      }
    }
    return { cursor: { revision: page.head, accessKey: checkpoint ?? null }, entries: current, incremental: previous !== null };
  }

  async fetchFile(id: number, hash: string): Promise<ArrayBuffer> {
    if (!digestPattern.test(hash)) throw new ReaderError("服务器文件缺少有效的内容校验值。");
    const response = await this.query(`/vaults/${id}/blobs/${hash}`);
    if (await checksum(response.bytes) !== hash) throw new ReaderError("下载文件校验未通过，请重新同步。");
    return response.bytes;
  }
}
