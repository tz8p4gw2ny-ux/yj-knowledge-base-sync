import { App, Modal } from "obsidian";
import type EnterpriseReader from "./main.ts";
import { ReaderError, type AuthorizationSummary, type DepartmentAuthorizations, type GrantRecord, type Library, type LibraryRole, type LibraryPermission } from "./service.ts";
import { authorizationPage } from "./workbench.ts";
import { action, brandDialog, externalLink, statusLine } from "./branding.ts";

const statusLabels: Record<string, string> = {
  pending: "待审批", active: "授权中", declined: "已拒绝", revoked: "已撤权", expired: "已到期",
};
const roleLabels: Record<LibraryRole, string> = {
  owner: "管理员", editor: "维护人员", viewer: "只读",
};
const formatTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", dateStyle: "medium", timeStyle: "short",
});

function timestamp(seconds: number): string {
  const date = new Date(seconds * 1000);
  return seconds > 0 && Number.isFinite(date.getTime()) ? formatTime.format(date) : "—";
}

function message(error: unknown): string {
  return error instanceof ReaderError ? error.message : "授权详情暂时无法读取，请刷新。";
}

export class AuthorizationPanel extends Modal {
  private generation = 0;
  private detailsSequence = 0;
  private view: "mine" | "department" = "mine";

  constructor(app: App, private reader: EnterpriseReader, private closed: () => void) { super(app); }

  onOpen(): void {
    brandDialog(this, "分级授权", this.reader.brandLogo, this.reader.displayName);
    void this.reload();
  }

  onClose(): void {
    this.generation++;
    this.detailsSequence++;
    this.contentEl.empty();
    this.closed();
  }

  private async reload(): Promise<void> {
    const generation = ++this.generation;
    this.detailsSequence++;
    this.contentEl.empty();
    statusLine(this.contentEl, "正在查询服务器授权…");
    try {
      const data = await this.reader.loadAuthorizations();
      if (generation !== this.generation) return;
      if (!data.summary?.managed.length) this.view = "mine";
      this.render(data.libraries, data.summary);
    } catch (error) {
      if (generation !== this.generation) return;
      this.contentEl.empty();
      const screen = this.contentEl.createDiv({ cls: "ek-screen" });
      statusLine(screen, message(error), "error");
      this.retryButton(screen);
    }
  }

  private render(libraries: Library[], summary: AuthorizationSummary | null): void {
    this.detailsSequence++;
    this.contentEl.empty();
    const root = this.contentEl.createDiv({ cls: "ek-screen" });
    const controls = root.createDiv({ cls: "ek-toolbar" });
    if (summary?.managed.length) {
      const views = controls.createDiv({ cls: "ek-segments", attr: { role: "group", "aria-label": "授权视图" } });
      for (const [name, label] of [["mine", "我的授权"], ["department", "部门授权"]] as const) {
        const current = this.view === name;
        const button = action(views, label, () => {
          if (current) return;
          this.view = name;
          this.render(libraries, summary);
          this.contentEl.querySelector<HTMLButtonElement>('.ek-segments [aria-pressed="true"]')?.focus();
        }, "segment");
        button.setAttribute("aria-pressed", String(current));
      }
    }
    this.retryButton(controls);
    if (this.view === "department" && summary) {
      this.department(root, summary.managed);
      return;
    }

    const accessible = root.createEl("section", { cls: "ek-stack" });
    accessible.createEl("h3", { text: "当前可查阅", cls: "ek-section-title" });
    if (!libraries.length) statusLine(accessible, "当前没有已授权的库。");
    const links = accessible.createDiv({ cls: "ek-stack" });
    const detail = accessible.createDiv({ cls: "ek-detail-card" });
    for (const library of libraries) {
      const active = summary?.mine.find((item) => item.vault_id === library.id && item.status === "active");
      const card = links.createDiv({ cls: "ek-card ek-stack" });
      card.createEl("h4", { text: library.name, cls: "ek-card-title" });
      card.createEl("p", { text: active ? `临时只读至 ${timestamp(active.expires_at)}（北京时间）` : "当前已授权", cls: "ek-detail" });
      action(card, "查看权限", () => { card.append(detail); void this.permissions(detail, library); });
    }

    const history = root.createEl("section", { cls: "ek-stack" });
    history.createEl("h3", { text: "跨部门申请记录", cls: "ek-section-title" });
    if (!summary) {
      statusLine(history, "此服务器入口暂未提供审批记录。");
    } else if (!summary.mine.length) {
      statusLine(history, "你还没有跨部门查阅申请。");
    } else {
      for (const row of summary.mine) this.grantRow(history, row, row.vault_name);
    }
    this.portalLink(history, "申请跨部门查阅");
  }

  private async permissions(parent: HTMLElement, library: Library): Promise<void> {
    const request = ++this.detailsSequence;
    parent.empty();
    statusLine(parent, "正在核验查阅范围…");
    try {
      const permission = await this.reader.loadLibraryPermission(library.id);
      if (request !== this.detailsSequence) return;
      parent.empty();
      this.permissionDetails(parent, library.name, permission);
    } catch (error) {
      if (request !== this.detailsSequence) return;
      parent.empty();
      statusLine(parent, message(error), "error");
    }
  }

  private permissionDetails(parent: HTMLElement, name: string, value: LibraryPermission): void {
    parent.createEl("h4", { text: `${name} · ${roleLabels[value.role]}`, cls: "ek-card-title" });
    if (!value.rules) parent.createEl("p", { text: "此服务器未返回目录授权详情。", cls: "ek-detail" });
    else if (!value.rules.length) parent.createEl("p", { text: "当前可查阅整库。", cls: "ek-detail" });
    else {
      const allowed = value.rules.filter((item) => item.level !== "none");
      if (!allowed.length) {
        parent.createEl("p", { text: "这个库目前没有可查阅的文件或目录。", cls: "ek-detail" });
        return;
      }
      const list = parent.createEl("ul");
      for (const item of allowed) list.createEl("li", { text: item.path || "整库" });
    }
  }

  private department(root: HTMLElement, libraries: Library[]): void {
    const field = root.createEl("label", { cls: "ek-field" });
    field.createSpan({ text: "管理的正式库" });
    const select = field.createEl("select", { cls: "ek-select" });
    for (const vault of libraries) select.createEl("option", { text: vault.name, attr: { value: String(vault.id) } });
    const detail = root.createDiv({ cls: "ek-stack" });
    select.addEventListener("change", () => { void this.loadDepartment(detail, Number(select.value)); });
    void this.loadDepartment(detail, libraries[0].id);
  }

  private async loadDepartment(parent: HTMLElement, libraryId: number): Promise<void> {
    const request = ++this.detailsSequence;
    parent.empty();
    statusLine(parent, "正在读取部门授权…");
    try {
      const result = await this.reader.loadDepartmentAuthorizations(libraryId);
      if (request !== this.detailsSequence) return;
      parent.empty();
      this.departmentDetails(parent, result);
    } catch (error) {
      if (request !== this.detailsSequence) return;
      parent.empty();
      statusLine(parent, message(error), "error");
    }
  }

  private departmentDetails(parent: HTMLElement, result: DepartmentAuthorizations): void {
    parent.createEl("h3", { text: "跨部门授权记录", cls: "ek-section-title" });
    if (!result.grants.length) statusLine(parent, "暂无跨部门申请。");
    for (const grant of result.grants) this.grantRow(parent, grant, grant.username);
    const members = parent.createEl("details", { cls: "ek-fold" });
    members.createEl("summary", { text: `固定成员（${result.members.length}）` });
    for (const member of result.members) {
      const row = members.createDiv({ cls: "ek-fold-row" });
      row.createEl("strong", { text: member.username });
      row.createEl("p", { text: roleLabels[member.role], cls: "ek-detail" });
    }
    const audit = parent.createEl("details", { cls: "ek-fold" });
    audit.createEl("summary", { text: `授权操作记录（${result.events.length}）` });
    for (const event of result.events) {
      const row = audit.createDiv({ cls: "ek-fold-row" });
      row.createEl("strong", { text: `${event.action} · ${event.subject}` });
      row.createEl("p", { text: `${timestamp(event.created_at)} · ${event.actor}${event.detail ? ` · ${event.detail}` : ""}`, cls: "ek-detail" });
    }
    this.portalLink(parent, "去工作台审批或撤权", result.vault.id);
  }

  private grantRow(parent: HTMLElement, grant: GrantRecord, title: string): void {
    const state = Object.hasOwn(statusLabels, grant.status) ? statusLabels[grant.status] : "状态待核对";
    const row = parent.createEl("article", { cls: "ek-card" });
    const header = row.createDiv({ cls: "ek-grant-heading" });
    header.createEl("h4", { text: title, cls: "ek-card-title" });
    header.createSpan({ text: state, cls: "ek-badge",
      attr: { "data-state": Object.hasOwn(statusLabels, grant.status) ? grant.status : "unknown" } });
    const text = grant.expires_at ? `只读至 ${timestamp(grant.expires_at)}（北京时间）` : "跨部门只读";
    row.createEl("p", { text, cls: "ek-detail" });
    row.createEl("p", { text: `申请于 ${timestamp(grant.created_at)}`, cls: "ek-detail" });
    if (grant.reason) row.createEl("p", { text: grant.reason, cls: "ek-detail" });
  }

  private retryButton(parent: HTMLElement): void {
    action(parent, "刷新授权", () => { void this.reload(); }, "quiet");
  }

  private portalLink(parent: HTMLElement, label: string, id?: number): void {
    const server = this.reader.preferences.session?.server;
    if (server) externalLink(parent, label, authorizationPage(server, id));
  }
}
