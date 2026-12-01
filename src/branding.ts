import type { Modal } from "obsidian";

export function pngDataUrl(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data);
  if (bytes.length > 1024 * 1024 || ![137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte)) {
    throw new Error("品牌标识需要是 1 MiB 以内的 PNG。");
  }
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return "data:image/png;base64," + btoa(binary);
}

export function addBrandHeader(container: HTMLElement, title: string, logo?: string, platform?: string): void {
  const header = container.createSpan({ cls: "ek-heading" });
  if (logo) header.createEl("img", { cls: "ek-logo", attr: { src: logo, alt: "", width: "40", height: "40" } });
  if (platform && platform !== title) header.createSpan({ text: platform, cls: "ek-platform-name" });
  header.createSpan({ text: title, cls: "ek-page-title" });
}

export function brandDialog(modal: Modal, title: string, logo?: string, platform?: string, forLogin = false): void {
  modal.modalEl.addClass("ek-dialog");
  modal.modalEl.toggleClass("ek-auth-dialog", forLogin);
  modal.contentEl.addClass("ek-brand");
  modal.setTitle(title);
  modal.titleEl.empty();
  addBrandHeader(modal.titleEl, title, logo, platform);
}

export function action(parent: HTMLElement, label: string, run: () => void, tone = "secondary"): HTMLButtonElement {
  const button = parent.createEl("button", { text: label, type: "button", cls: `ek-button ek-${tone}` });
  button.addEventListener("click", run);
  return button;
}

export function externalLink(parent: HTMLElement, label: string, url?: string): HTMLAnchorElement {
  return parent.createEl("a", { text: label, href: url, cls: "ek-button ek-secondary",
    attr: { target: "_blank", rel: "noopener noreferrer" } });
}

export function statusLine(parent: HTMLElement, text = "", tone = "info"): HTMLParagraphElement {
  return parent.createEl("p", { text, cls: "ek-status", attr: { role: "status", "data-tone": tone } });
}
