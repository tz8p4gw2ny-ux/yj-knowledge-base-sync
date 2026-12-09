import { App, Modal, Notice, Plugin, PluginSettingTab, Setting, requestUrl } from "obsidian";
import { endpoint, LibraryService, ReaderError, type CatalogCursor, type Entry, type Library, type Transport } from "./service.ts";
import { assertEmptyOfficialFolder, assertSelection, checkLayout, officialFolder, refreshShelf, retentionFrom, type Layout, type Retention, type Selection } from "./offline.ts";
import { localDirectory, ObsidianShelf } from "./vault-files.ts";
import { containsUserFiles } from "./mobile-guide.ts";
import { approvedCitation, officialPath, workbenchAddress } from "./workbench.ts";
import { AuthorizationPanel } from "./authorization-panel.ts";
import { action, addBrandHeader, brandDialog, externalLink, pngDataUrl, statusLine } from "./branding.ts";
import { loginTarget, readDeployment, type Deployment } from "./deployment.ts";
import { rememberedPassword, restoreSession, saveRememberedPassword, saveSessionSettings, type LegacySession, type LoginIdentity, type Session } from "./session.ts";

type Preferences = { session: Session | null; selected: Selection | null; index: Entry[]; cursor: CatalogCursor | null; lastSuccess: number; openAtStart: boolean; retention: Retention; deployment: Deployment | null; rememberedAccount: LoginIdentity | null; rememberedPassword: LoginIdentity | null };
type SyncCompletion = { message: string; location: string | null };
type LoginOptions = { confirmHttp: boolean; rememberAccount: boolean; rememberPassword: boolean };

const transport: Transport = async (url, options) => {
  const response = await requestUrl({ url, ...options, throw: false });
  let data: unknown;
  try { data = response.json; } catch { /* Binary downloads have no JSON body. */ }
  return { status: response.status, data, bytes: response.arrayBuffer };
};

function issue(error: unknown): string {
  return error instanceof ReaderError ? error.message : "本机暂时无法保存资料或插件设置。请检查存储空间后重试。";
}

function serverKey(text: string): string | null {
  try { return endpoint(text).href.replace(/\/$/, ""); }
  catch { return null; }
}

export default class EnterpriseReader extends Plugin {
  preferences: Preferences = { session: null, selected: null, index: [], cursor: null, lastSuccess: 0, openAtStart: false, retention: retentionFrom(undefined), deployment: null, rememberedAccount: null, rememberedPassword: null };
  get displayName(): string { return this.manifest.name; }
  status = "尚未连接知识库。";
  syncing = false;
  onStatus?: (message: string) => void;
  deployment: Deployment | null = null;
  deploymentError = false;
  brandLogo?: string;
  private panel?: ReaderPanel;
  private authorizationPanel?: AuthorizationPanel;
  private busy = false;
  private stopped = false;
  private paused = false;

  async onload(): Promise<void> {
    const data: unknown = await this.loadData();
    const stored = data && typeof data === "object"
      ? data as Partial<Omit<Preferences, "session">> & { session?: LegacySession | null } : {};
    const { session: record, ...settings } = stored;
    const session = await restoreSession(record, this.app.secretStorage);
    this.preferences = { ...this.preferences, ...settings, retention: retentionFrom(settings.retention) };
    if (record?.token || (record && !session)) {
      await this.save({ ...this.preferences, session });
      if (!session) this.status = "登录需要重新确认，请登录原账号继续同步。";
    } else this.preferences.session = session;
    if (this.preferences.session) {
      this.status = this.preferences.selected ? "已连接，正在等待同步。" : "已登录，等待选择知识库并同步。";
    }
    await this.loadDeployment();
    this.addSettingTab(new ReaderSettings(this.app, this));
    this.addCommand({ id: "open-library", name: "登录／查看授权库", callback: () => this.openLibrary() });
    this.addCommand({ id: "open-authorization", name: "查看分级授权", callback: () => this.openAuthorizations() });
    this.addCommand({ id: "pull-documents", name: "同步正式资料", callback: () => { void this.sync(true); } });
    this.addRibbonIcon("refresh-cw", `${this.displayName} · 同步正式资料`, () => { void this.sync(true); });
    this.addCommand({ id: "check-official-source", name: "核验当前文件的正式出处", callback: () => { void this.showSource(); } });
    const syncWhenVisible = () => {
      if (activeDocument.visibilityState === "visible") void this.sync();
    };
    this.registerInterval(window.setInterval(syncWhenVisible, 60_000));
    this.registerDomEvent(window.document, "visibilitychange", syncWhenVisible);
    this.registerDomEvent(window, "online", syncWhenVisible);
    this.app.workspace.onLayoutReady(() => {
      if (this.stopped) return;
      if (this.preferences.session ? !this.preferences.selected : this.preferences.openAtStart) this.openLibrary();
      else void this.sync();
    });
  }

  private async loadDeployment(): Promise<void> {
    if (!this.manifest.dir) return;
    const adapter = this.app.vault.adapter;
    const profile = `${this.manifest.dir}/deployment.json`;
    try {
      if (this.preferences.deployment) this.deployment = readDeployment(JSON.stringify(this.preferences.deployment));
      else if (await adapter.exists(profile)) this.deployment = readDeployment(await adapter.read(profile));
    } catch {
      this.deploymentError = true;
    }
    const image = `${this.manifest.dir}/brand.png`;
    try {
      if (await adapter.exists(image)) this.brandLogo = pngDataUrl(await adapter.readBinary(image));
    } catch {
      // Keep the title usable if a locally replaced image cannot load.
    }
  }

  onunload(): void {
    this.stopped = true;
    this.panel?.close();
    this.authorizationPanel?.close();
  }

  openLibrary(): void {
    if (this.panel || this.stopped) return;
    this.panel = new ReaderPanel(this.app, this, () => { this.panel = undefined; });
    this.panel.open();
  }

  openAuthorizations(): void {
    if (this.authorizationPanel || this.stopped) return;
    if (!this.preferences.session) {
      this.openLibrary();
      return;
    }
    this.authorizationPanel = new AuthorizationPanel(this.app, this, () => { this.authorizationPanel = undefined; });
    this.authorizationPanel.open();
  }

  loadAuthorizations() {
    return this.authorizationRequest(async (gateway) => {
      const [libraries, summary] = await Promise.all([gateway.libraries(), gateway.authorizationSummary()]);
      return { libraries, summary };
    });
  }

  loadLibraryPermission(id: number) {
    return this.authorizationRequest((gateway) => gateway.libraryPermission(id));
  }

  loadDepartmentAuthorizations(id: number) {
    return this.authorizationRequest((gateway) => gateway.departmentAuthorizations(id));
  }

  private async authorizationRequest<T>(read: (gateway: LibraryService) => Promise<T>): Promise<T> {
    const session = this.preferences.session;
    try {
      const result = await read(this.service(session));
      if (this.preferences.session !== session) throw new ReaderError("登录状态已变更，请重新打开授权页面。");
      return result;
    } catch (error) {
      if (session) await this.endExpiredSession(error, session);
      throw error;
    }
  }

  private service(session = this.preferences.session): LibraryService {
    if (!session) throw new ReaderError("请先登录同步平台。");
    return new LibraryService(session.server, transport, session.token);
  }

  private async save(next: Preferences): Promise<void> {
    await saveSessionSettings(next, this.preferences.session, this.app.secretStorage, (data) => this.saveData(data));
    this.preferences = next;
  }

  private async sourceIsEmpty(): Promise<boolean> {
    const { vault } = this.app;
    const root = await localDirectory(vault).list("");
    if (root.folders.some((path) => path !== vault.configDir)) return false;
    return !await containsUserFiles(root.files.map((path) => ({ path })), (file) => vault.adapter.read(file.path));
  }

  private async canReleaseBinding(selected: Selection): Promise<boolean> {
    const { index, cursor, lastSuccess } = this.preferences;
    if (index.length || cursor || lastSuccess) return false;
    const { vault } = this.app;
    if (selected.layout === "source") {
      return this.sourceIsEmpty();
    }
    try {
      await assertEmptyOfficialFolder(localDirectory(vault));
      return true;
    } catch (error) {
      if (!(error instanceof ReaderError)) throw error;
      return false;
    }
  }

  async setRetention(kind: keyof Retention, retain: boolean): Promise<void> {
    await this.exclusive(() => this.save({
      ...this.preferences, retention: { ...this.preferences.retention, [kind]: retain },
    }));
  }

  private async exclusive<T>(action: () => Promise<T>): Promise<T> {
    if (this.busy) throw new ReaderError("资料正在刷新，请稍等片刻再操作。");
    this.busy = true;
    try { return await action(); }
    finally { this.busy = false; }
  }

  private report(message: string): void {
    this.status = message;
    this.onStatus?.(message);
  }

  get workbench(): string | null {
    const server = this.preferences.session?.server ?? this.preferences.selected?.server ?? this.deployment?.server;
    if (!server) return null;
    try { return workbenchAddress(server); }
    catch { return null; }
  }

  async showSource(): Promise<void> {
    const file = this.app.workspace.getActiveFile();
    const { selected, session } = this.preferences;
    if (!file || !selected || !session) {
      new Notice("请先登录并打开一份已同步的正式资料。");
      return;
    }
    try {
      const source = await this.exclusive(async () => {
        const path = officialPath(file.path, selected.layout);
        const catalog = await this.service(session).catalog(selected.libraryId, this.preferences.cursor, this.preferences.index);
        return approvedCitation(selected.server, selected.libraryId, selected.name, path, catalog.entries,
          await this.app.vault.readBinary(file));
      });
      if (!this.stopped) new SourcePanel(this.app, source, this.displayName, this.brandLogo).open();
    } catch (error) {
      try { await this.endExpiredSession(error, session); }
      catch (saveError) { this.report(issue(saveError)); }
      new Notice(issue(error));
    }
  }

  async login(server: string, account: string, password: string, options: LoginOptions): Promise<Library[]> {
    return this.exclusive(async () => {
      if (this.preferences.session) throw new ReaderError("请先退出当前账号。");
      const address = endpoint(server);
      server = address.href.replace(/\/$/, "");
      const confirmedHttp = address.protocol === "http:" && options.confirmHttp;
      if (address.protocol === "http:" && !confirmedHttp) throw new ReaderError("请先确认 HTTP 连接提示。");
      const previous = this.preferences.selected;
      const sameServer = previous && serverKey(previous.server) === server;
      const changingBinding = previous && (!sameServer || previous.account !== account);
      const bindingError = () => new ReaderError(sameServer
        ? `当前仓库仍绑定账号「${previous?.account}」。请用该账号登录，或用新的本地仓库登录其他账号。`
        : "当前仓库仍绑定原服务器。请用原服务器登录，或在新的本地仓库连接此服务器。");
      if (changingBinding && !await this.canReleaseBinding(previous)) {
        throw bindingError();
      }
      const gateway = new LibraryService(server, transport);
      const token = await gateway.signIn(account, password, this.displayName);
      try {
        const libraries = await gateway.libraries();
        if (changingBinding && !await this.canReleaseBinding(previous)) throw bindingError();
        const selected = previous && !changingBinding ? { ...previous, server } : null;
        const identity = { server, account };
        await saveRememberedPassword(this.app.secretStorage, options.rememberPassword ? { ...identity, password } : null, () => this.save({
          ...this.preferences, selected, openAtStart: false, session: { ...identity, token, confirmedHttp },
          rememberedAccount: options.rememberAccount ? identity : null,
          rememberedPassword: options.rememberPassword ? identity : null,
        }));
        this.report(selected ? "已登录，可以同步正式资料。" : "已登录，等待选择知识库并同步。");
        return libraries;
      } catch (error) {
        await gateway.signOut().catch(() => {});
        throw error;
      }
    });
  }

  async libraries(): Promise<Library[]> {
    const session = this.preferences.session;
    try {
      return await this.service(session).libraries();
    } catch (error) {
      if (session && this.preferences.session === session) await this.endExpiredSession(error);
      throw error;
    }
  }

  async connect(libraryId: number, layout: Layout): Promise<SyncCompletion | null> {
    return this.exclusive(async () => {
      const session = this.preferences.session;
      if (!session) throw new ReaderError("请先登录同步平台。");
      let selected: Selection;
      try {
        const service = this.service(session);
        const granted = await service.confirmLibrary(libraryId);
        selected = { server: session.server, account: session.account, libraryId, name: granted.name, layout };
        const previous = this.preferences.selected;
        assertSelection(previous, selected);
        if (!previous) {
          const { vault } = this.app;
          if (layout === "shelf") await assertEmptyOfficialFolder(localDirectory(vault));
          else {
            if (!await this.sourceIsEmpty()) {
              throw new ReaderError("「保留原库目录」会直接在仓库根目录同步。请改选「独立『正式资料』目录」，或使用空仓库。");
            }
            checkLayout((await service.catalog(libraryId)).entries, layout);
          }
        }
        const next = { ...this.preferences, selected };
        await this.save(previous ? next : { ...next, index: [], cursor: null, lastSuccess: 0 });
        this.paused = false;
      } catch (error) {
        await this.endExpiredSession(error);
        throw error;
      }
      const result = await this.pull(selected, session);
      if (!this.stopped && !result && await this.canReleaseBinding(selected)) {
        await this.save({ ...this.preferences, selected: null });
        this.report(this.status);
      }
      return result;
    });
  }

  async logout(): Promise<void> {
    await this.exclusive(async () => {
      const old = this.preferences.session;
      await this.save({ ...this.preferences, session: null });
      this.authorizationPanel?.close();
      this.report("已退出。已下载资料仍保存在本机。");
      if (old) await this.service(old).signOut().catch(() => {
        new Notice("已在本机退出，服务器暂时无法确认会话已结束。");
      });
    });
  }

  async sync(manual = false): Promise<void> {
    const { selected, session } = this.preferences;
    if (this.stopped) return;
    if (!session || !selected) {
      if (manual) this.openLibrary();
      return;
    }
    if (this.busy) {
      if (manual) new Notice(this.syncing ? "正在同步正式资料，请稍候。" : "正在处理，请稍后重试。");
      return;
    }
    if (this.paused && !manual) return;
    const result = await this.exclusive(() => this.pull(selected, session));
    if (manual && !this.stopped) new Notice(result?.location ? `${result.message}\n可在${result.location}查看。` : this.status);
  }

  private async pull(selected: Selection, session: Session): Promise<SyncCompletion | null> {
    this.syncing = true;
    this.report("正在核验权限并同步资料…");
    try {
      const service = this.service(session);
      const catalog = await service.catalog(selected.libraryId, this.preferences.cursor, this.preferences.index);
      const summary = await refreshShelf(
        new ObsidianShelf(this.app.vault, this.app.fileManager), this.preferences.index, catalog.entries,
        (hash) => service.fetchFile(selected.libraryId, hash),
        (index) => this.save({ ...this.preferences, index }),
        () => this.stopped,
        selected.layout,
        this.preferences.retention,
        catalog.incremental,
      );
      await this.save({ ...this.preferences, cursor: catalog.cursor, lastSuccess: Date.now() });
      this.paused = false;
      const saved = summary.savedEdits + summary.retired;
      const detail = catalog.entries.size
        ? (summary.downloaded ? `已下载 ${summary.downloaded} 项资料。` : "资料已经是最新版本。")
        : "此库当前没有可同步的资料。";
      const message = detail + (summary.createdFolders ? `新增 ${summary.createdFolders} 个空目录。` : "") +
        (saved ? `「本地保留」中新增 ${saved} 项。` : "") +
        (summary.discarded ? `${summary.discarded} 项未保留旧副本。` : "");
      this.report(message);
      return { message, location: catalog.entries.size ? (selected.layout === "source" ? "仓库文件列表" : `「${officialFolder}」目录`) : null };
    } catch (error) {
      if (this.stopped) return null;
      if (error instanceof ReaderError && [403, 404].includes(error.status)) this.paused = true;
      this.syncing = false;
      try { await this.endExpiredSession(error); }
      catch (saveError) { this.report(issue(saveError)); return null; }
      this.report(issue(error));
      return null;
    } finally {
      this.syncing = false;
      this.onStatus?.(this.status);
    }
  }

  private async endExpiredSession(error: unknown, expected = this.preferences.session): Promise<void> {
    if (!(error instanceof ReaderError) || error.status !== 401 || this.preferences.session !== expected) return;
    this.paused = true;
    await this.save({ ...this.preferences, session: null });
    this.report("登录已过期，请重新登录。");
  }
}

class ReaderPanel extends Modal {
  private visible = false;

  constructor(app: App, private reader: EnterpriseReader, private closeCallback: () => void) { super(app); }

  onOpen(): void {
    this.visible = true;
    if (this.reader.preferences.session) void this.reload();
    else this.showLogin();
  }

  onClose(): void {
    this.visible = false;
    this.contentEl.empty();
    this.closeCallback();
  }

  private showLogin(instruction = ""): void {
    brandDialog(this, this.reader.displayName, this.reader.brandLogo, undefined, true);
    this.contentEl.empty();
    const form = this.contentEl.createEl("form", { cls: "ek-login" });
    const { selected, rememberedAccount: savedAccount, rememberedPassword: savedPassword } = this.reader.preferences;
    const target = loginTarget(this.reader.deployment, selected?.server);
    const field = (label: string, options: { type: string; autocomplete: string; value?: string; placeholder: string }) => {
      const row = form.createEl("label", { cls: "ek-field" });
      row.createSpan({ text: label });
      const input = row.createEl("input", {
        type: options.type, attr: { autocomplete: options.autocomplete, autocapitalize: "none", spellcheck: "false",
          placeholder: options.placeholder },
      });
      input.value = options.value ?? "";
      return input;
    };
    const address = field("服务器地址", { type: "url", autocomplete: "url",
      value: target?.server ?? savedAccount?.server ?? savedPassword?.server,
      placeholder: "填写管理员提供的服务器地址" });
    const initialServer = serverKey(address.value);
    let currentServer = initialServer;
    const rememberAccountHere = !!savedAccount && savedAccount.server === initialServer;
    const employee = field("员工账号", { type: "text", autocomplete: "username",
      value: rememberAccountHere ? savedAccount.account : "", placeholder: "输入员工账号" });
    const secret = field("密码", { type: "password", autocomplete: "current-password", placeholder: "输入密码" });
    const options = form.createDiv({ cls: "ek-remember-options" });
    const checkbox = (label: string, checked: boolean) => {
      const row = options.createEl("label");
      const control = row.createEl("input", { type: "checkbox" });
      control.checked = checked;
      row.createSpan({ text: label });
      return control;
    };
    const rememberAccount = checkbox("记住账号", rememberAccountHere);
    const rememberSecret = checkbox("记住密码", !!savedPassword && savedPassword.server === initialServer);
    let filledPassword = "";
    const fillPassword = () => {
      if (filledPassword && secret.value === filledPassword) secret.value = "";
      filledPassword = "";
      if (secret.value || !currentServer || !rememberSecret.checked) return;
      filledPassword = rememberedPassword(savedPassword, currentServer, employee.value.trim(), this.app.secretStorage);
      secret.value = filledPassword;
    };
    rememberSecret.addEventListener("change", fillPassword);
    fillPassword();
    const warning = form.createEl("label", { cls: "ek-http-note" });
    const accept = warning.createEl("input", { type: "checkbox" });
    warning.createSpan({ text: "HTTP 会明文传输登录信息和资料。我已确认连接管理员提供的地址。" });
    const revealWarning = () => { warning.hidden = !/^http:\/\//i.test(address.value.trim()); };
    const feedback = form.createEl("p", { text: instruction || (this.reader.deploymentError && !initialServer ?
      "旧的连接配置无法读取，请填写管理员提供的服务器地址。" : ""), cls: "ek-status", attr: { role: "status", "data-tone": "error" } });
    address.addEventListener("input", () => {
      const nextServer = serverKey(address.value);
      if (nextServer !== currentServer) {
        if (currentServer) secret.value = "";
        currentServer = nextServer;
        accept.checked = false;
        fillPassword();
      }
      revealWarning();
      feedback.setText("");
    });
    accept.addEventListener("change", () => { if (accept.checked) feedback.setText(""); });
    employee.addEventListener("input", () => { fillPassword(); feedback.setText(""); });
    secret.addEventListener("input", () => feedback.setText(""));
    revealWarning();
    const submit = form.createEl("button", { text: "登录并选库", type: "submit", cls: "ek-button ek-primary ek-login-submit" });
    const submitLogin = async () => {
      if (submit.disabled) return;
      try {
        const server = endpoint(address.value);
        if (!employee.value.trim() || !secret.value) throw new ReaderError("请填写员工账号和密码。");
        submit.disabled = true;
        feedback.setText("");
        submit.setText("正在登录…");
        const list = await this.reader.login(server.href.replace(/\/$/, ""), employee.value.trim(), secret.value, {
          confirmHttp: accept.checked, rememberAccount: rememberAccount.checked, rememberPassword: rememberSecret.checked,
        });
        secret.value = "";
        if (this.visible) this.showLibraries(list);
      } catch (error) {
        feedback.setText(issue(error));
      } finally {
        submit.disabled = false;
        submit.setText("登录并选库");
      }
    };
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void submitLogin();
    });
  }

  private async reload(): Promise<void> {
    brandDialog(this, "选择同步的知识库", this.reader.brandLogo, this.reader.displayName);
    this.contentEl.empty();
    statusLine(this.contentEl, "正在读取授权…");
    try {
      const libraries = await this.reader.libraries();
      if (this.visible) this.showLibraries(libraries);
    } catch (error) {
      if (!this.visible) return;
      if (!this.reader.preferences.session) this.showLogin(issue(error));
      else this.showLibraries([], issue(error));
    }
  }

  private showLibraries(items: Library[], message?: string): void {
    const selected = this.reader.preferences.selected;
    brandDialog(this, selected ? "已授权的知识库" : "选择同步的知识库", this.reader.brandLogo, this.reader.displayName);
    this.contentEl.empty();
    let layout: Layout = selected?.layout ?? "shelf";
    const body = this.contentEl.createDiv({ cls: "ek-screen" });
    if (items.length && !selected) body.createEl("p", { text: "首次使用请选择一个库，连接后开始下载正式资料。", cls: "ek-detail" });
    const feedback = statusLine(body, message ?? (items.length ? "" : "暂时没有已授权的库。管理员审批后，可以在此刷新。"),
      message ? "error" : "info");
    const cards = body.createDiv({ cls: "ek-stack" });
    const buttons: HTMLButtonElement[] = [];
    if (items.length && !selected) {
      const options = body.createEl("details", { cls: "ek-fold" });
      const heading = options.createEl("summary", { text: `同步目录 · ${officialFolder}` });
      const label = options.createEl("label", { cls: "ek-field" });
      label.createSpan({ text: "本地目录方式" });
      const select = label.createEl("select", { cls: "ek-select" });
      select.createEl("option", { text: `独立「${officialFolder}」目录`, attr: { value: "shelf" } });
      select.createEl("option", { text: "保留原库目录", attr: { value: "source" } });
      select.value = layout;
      select.addEventListener("change", () => {
        layout = select.value === "source" ? "source" : "shelf";
        heading.setText(`同步目录 · ${layout === "source" ? "保留原库目录" : officialFolder}`);
      });
      options.createEl("p", { cls: "ek-detail", text: "独立目录允许保留其他本地笔记，首次连接时「正式资料」须为空或尚未创建。需要按库根目录同步时，可在空仓库选择「保留原库目录」。" });
    }
    for (const item of items) {
      const current = selected?.libraryId === item.id;
      const card = cards.createDiv({ cls: "ek-card ek-vault-card" });
      card.createEl("h4", { text: item.name, cls: "ek-card-title" });
      const label = current ? "立即同步" : "连接并同步";
      if (selected && !current) {
        card.createEl("p", { text: "请用另一个未绑定的本地仓库连接此库。", cls: "ek-detail" });
        continue;
      }
      if (current) card.createEl("p", { text: "当前仓库", cls: "ek-detail" });
      const syncLibrary = async () => {
        for (const control of buttons) control.disabled = true;
        button.setText("正在同步…");
        feedback.dataset.tone = "info";
        feedback.setText("正在核验权限和同步资料，请稍候。");
        try {
          const result = await this.reader.connect(item.id, layout);
          if (this.visible && result) this.showCompletion(item.name, result);
          else if (this.visible && !this.reader.preferences.session) this.showLogin(this.reader.status);
          else if (this.visible) this.showLibraries(items, this.reader.status);
        } catch (error) {
          if (this.visible && !this.reader.preferences.session) this.showLogin(issue(error));
          else {
            feedback.dataset.tone = "error";
            feedback.setText(issue(error));
          }
        } finally {
          for (const control of buttons) control.disabled = false;
          button.setText(label);
        }
      };
      const button = action(card, label, () => { void syncLibrary(); }, "primary");
      buttons.push(button);
    }
    const controls = body.createDiv({ cls: "ek-action-grid" });
    buttons.push(action(controls, "刷新授权库", () => { void this.reload(); }));
    buttons.push(action(controls, "查看分级授权", () => {
      this.close();
      this.reader.openAuthorizations();
    }));
  }

  private showCompletion(library: string, result: SyncCompletion): void {
    brandDialog(this, "同步完成", this.reader.brandLogo, this.reader.displayName);
    this.contentEl.empty();
    const body = this.contentEl.createDiv({ cls: "ek-screen" });
    const card = body.createEl("section", { cls: "ek-card ek-stack" });
    card.createEl("h3", { text: library, cls: "ek-section-title" });
    statusLine(card, result.message, "ready");
    if (result.location) {
      card.createEl("p", { text: `打开左侧文件列表，在${result.location}查看。`, cls: "ek-detail" });
    }
    action(body, "完成", () => this.close(), "primary");
  }
}

class ReaderSettings extends PluginSettingTab {
  constructor(app: App, private reader: EnterpriseReader) { super(app, reader); }

  display(): void {
    this.containerEl.empty();
    this.containerEl.addClass("ek-brand");
    const body = this.containerEl.createDiv({ cls: "ek-screen ek-settings" });
    const header = new Setting(body).setName(this.reader.displayName).setHeading().setClass("ek-settings-heading");
    header.nameEl.empty();
    addBrandHeader(header.nameEl, this.reader.displayName, this.reader.brandLogo);
    const syncInfo = body.createEl("section", { cls: "ek-card ek-stack" });
    new Setting(syncInfo).setName("连接与同步").setHeading().setClass("ek-section-title");
    const connected = syncInfo.createEl("p", { cls: "ek-detail" });
    const status = statusLine(syncInfo, this.reader.status);
    const updated = syncInfo.createEl("p", { cls: "ek-detail" });
    const syncButtons = syncInfo.createDiv({ cls: "ek-action-grid" });
    const sync = action(syncButtons, "立即同步", () => { void this.reader.sync(true); }, "primary");
    const libraries = action(syncButtons, "查看授权库", () => this.reader.openLibrary());
    const accessInfo = body.createEl("section", { cls: "ek-card ek-stack" });
    new Setting(accessInfo).setName("查阅与授权").setHeading().setClass("ek-section-title");
    const accessButtons = accessInfo.createDiv({ cls: "ek-action-grid" });
    action(accessButtons, "查看分级授权", () => this.reader.openAuthorizations());
    const portalLink = externalLink(accessButtons, "打开网页工作台");
    const retention = body.createEl("section", { cls: "ek-card ek-stack" });
    new Setting(retention).setName("同步时如何处理旧文件").setHeading().setClass("ek-section-title");
    retention.createEl("p", {
      text: "设置仅适用于当前仓库。删除按 Obsidian 的删除偏好处理。覆盖改稿不会另存副本。",
      cls: "ek-detail",
    });
    const choices: Array<[keyof Retention, string, string]> = [
      ["moved", "服务器文件改名或移动", "删除旧路径的文件"],
      ["withdrawn", "服务器文件下架", "删除本地文件"],
      ["edited", "我修改了本地正式资料", "覆盖改稿，不留副本"],
    ];
    for (const [kind, title, discard] of choices) {
      const field = retention.createEl("label", { cls: "ek-field ek-retention-field" });
      field.createSpan({ text: title });
      const select = field.createEl("select", { cls: "ek-select" });
      select.createEl("option", { text: kind === "edited" ? "备份改稿到「本地保留」" : "移到「本地保留」", attr: { value: "keep" } });
      select.createEl("option", { text: discard, attr: { value: "discard" } });
      const readValue = () => this.reader.preferences.retention[kind] ? "keep" : "discard";
      select.value = readValue();
      const saveRetention = async () => {
        select.disabled = true;
        try { await this.reader.setRetention(kind, select.value === "keep"); }
        catch (error) { new Notice(issue(error)); }
        finally { select.value = readValue(); select.disabled = false; }
      };
      select.addEventListener("change", () => { void saveRetention(); });
    }
    retention.createEl("p", {
      text: "文件改名或移动按内容相同的唯一新路径判断。文件同时有本地改动时，优先按本地改稿选项处理。",
      cls: "ek-detail",
    });
    const account = body.createEl("section", { cls: "ek-card ek-stack" });
    new Setting(account).setName("账号").setHeading().setClass("ek-section-title");
    const accountName = account.createEl("p", { cls: "ek-detail" });
    const signOut = async () => {
      logout.disabled = true;
      try { await this.reader.logout(); }
      catch (error) { new Notice(issue(error)); }
      finally { logout.disabled = !this.reader.preferences.session; }
    };
    const logout = action(account, "退出登录", () => { void signOut(); }, "quiet");
    this.reader.onStatus = (message) => {
      status.setText(message);
      const latest = this.reader.preferences.lastSuccess;
      const { selected, session } = this.reader.preferences;
      connected.setText(selected ? selected.name : "尚未连接知识库");
      updated.setText(latest ? `最近同步成功 ${new Date(latest).toLocaleString("zh-CN")}` : "");
      sync.setText(this.reader.syncing ? "正在同步…" : !session ? "登录并同步" : selected ? "立即同步" : "选择知识库并同步");
      sync.disabled = this.reader.syncing;
      libraries.hidden = !selected || !session;
      syncButtons.toggleClass("ek-single-action", libraries.hidden);
      accountName.setText(session ? session.account : "未登录");
      logout.disabled = !session;
      const link = this.reader.workbench;
      portalLink.hidden = !link;
      if (link) portalLink.href = link;
    };
    this.reader.onStatus(this.reader.status);
  }

  hide(): void { this.reader.onStatus = undefined; }
}

class SourcePanel extends Modal {
  constructor(app: App, private source: { link: string; text: string }, private platform: string, private logo?: string) { super(app); }

  onOpen(): void {
    brandDialog(this, "当前批准版出处", this.logo, this.platform);
    const body = this.contentEl.createDiv({ cls: "ek-screen" });
    const output = body.createEl("textarea", { cls: "ek-source", attr: { rows: "6", readonly: "", "aria-label": "已核验的出处" } });
    output.value = this.source.text;
    const feedback = statusLine(body);
    const controls = body.createDiv({ cls: "ek-action-grid" });
    const copyCitation = async () => {
      try {
        await navigator.clipboard.writeText(this.source.text);
        feedback.setText("已复制出处。");
      } catch {
        output.focus();
        output.select();
        feedback.setText("已选中出处，可手动复制。");
      }
    };
    action(controls, "复制出处", () => { void copyCitation(); }, "primary");
    externalLink(controls, "网页核对原文", this.source.link);
  }

  onClose(): void { this.contentEl.empty(); }
}
