import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { checksum } from "../src/service.ts";
import { refreshShelf } from "../src/offline.ts";
import { rememberedPassword } from "../src/session.ts";

const source = process.env.YJ_TEST_RELEASE_MAIN ? fs.readFileSync(process.env.YJ_TEST_RELEASE_MAIN, "utf8") : buildSync({
  entryPoints: [fileURLToPath(new URL("../src/main.ts", import.meta.url))],
  bundle: true, platform: "node", format: "cjs", external: ["obsidian"], write: false,
}).outputFiles[0].text;
const load = new Function("require", "module", "exports", source);
const server = "https://fixture.invalid";
const loginOptions = { confirmHttp: false, rememberAccount: false, rememberPassword: false };
const token = "TEST-SESSION-DO-NOT-DISPLAY";
const password = "TEST-PASSWORD-DO-NOT-DISPLAY";
const content = new TextEncoder().encode("正式发布的中文资料。").buffer;
const hash = await checksum(content);
const remotePath = "工程资料/第 一册/施工说明.md";
const changes = (names) => names.map((path, i) => ({ path, hash, rev: i + 1, deleted: false }));

class TFile { constructor(path) { this.path = path; } }
class TFolder { children = []; constructor(path) { this.path = path; } }
class FileSystemAdapter {
  constructor(root) { this.root = root; }
  getBasePath() { return this.root; }
  getFullPath(name) { return path.join(this.root, name); }
  async exists(name) { return fs.existsSync(this.getFullPath(name)); }
  async stat(name) {
    const info = fs.statSync(this.getFullPath(name), { throwIfNoEntry: false });
    return info ? { type: info.isDirectory() ? "folder" : "file" } : null;
  }
  async list(name) {
    const entries = await fs.promises.readdir(this.getFullPath(name), { withFileTypes: true });
    const paths = (directory) => entries.filter((entry) => entry.isDirectory() === directory)
      .map((entry) => name ? name + "/" + entry.name : entry.name);
    return { files: paths(false), folders: paths(true) };
  }
  async read(name) { return fs.promises.readFile(this.getFullPath(name), "utf8"); }
}

async function fixture(t, desktop = true) {
  const parent = await fs.promises.mkdtemp(path.join(os.tmpdir(), "yj-sync-regression-"));
  t.after(async () => {
    assert.equal(path.dirname(parent), path.resolve(os.tmpdir()));
    assert.ok(path.basename(parent).startsWith("yj-sync-regression-"));
    await fs.promises.rm(parent, { recursive: true });
  });
  const root = path.join(parent, "模拟笔记仓库");
  const outside = path.join(parent, "对照目录");
  await fs.promises.mkdir(path.join(root, ".obsidian"), { recursive: true });
  await fs.promises.mkdir(outside);
  const adapter = new FileSystemAdapter(root);
  const absolute = (name) => adapter.getFullPath(name);
  const vault = {
    adapter, configDir: ".obsidian",
    getAbstractFileByPath(name) {
      const stat = fs.statSync(absolute(name), { throwIfNoEntry: false });
      return stat ? (stat.isDirectory() ? new TFolder(name) : new TFile(name)) : null;
    },
    readBinary: async (file) => Uint8Array.from(await fs.promises.readFile(absolute(file.path))).buffer,
    createFolder: (name) => fs.promises.mkdir(absolute(name)),
    createBinary: (name, bytes) => fs.promises.writeFile(absolute(name), Buffer.from(bytes), { flag: "wx" }),
    modifyBinary: (file, bytes) => fs.promises.writeFile(absolute(file.path), Buffer.from(bytes)),
    rename: (file, to) => fs.promises.rename(absolute(file.path), absolute(to)),
  };
  const secrets = new Map();
  const saved = [], notices = [], calls = [];
  const api = { entries: changes([remotePath]), failure: null };
  const requestUrl = async ({ url }) => {
    const u = new URL(url);
    assert.equal(u.origin, server);
    const route = u.pathname.slice("/api/v1".length);
    calls.push(route);
    if (route === "/ping") return { status: 200, json: { app: "obsisync" } };
    if (route === "/auth/login") return { status: 200, json: { token } };
    if (route === "/auth/logout") return { status: 200, json: {} };
    if (route === "/vaults") return { status: 200, json: { vaults: [{ id: 1, name: "测试资料" }] } };
    if (route === "/vaults/1/changes") {
      if (api.failure) return api.failure();
      return { status: 200, json: { changes: api.entries, head: api.entries.length, more: false } };
    }
    assert.equal(route, "/vaults/1/blobs/" + hash);
    return { status: 200, arrayBuffer: content };
  };
  const module = { exports: {} };
  load((name) => {
    if (name === "fs") { assert.ok(desktop, "移动端不加载桌面文件系统模块"); return fs; }
    assert.equal(name, "obsidian");
    return {
      FileSystemAdapter, TFile, TFolder, Platform: { isDesktopApp: desktop }, normalizePath: (s) => s.normalize("NFC"),
      Plugin: class { constructor(app) { this.app = app; } }, Modal: class {}, PluginSettingTab: class {},
      Notice: class { constructor(message) { notices.push(message); } }, requestUrl,
    };
  }, module, module.exports);
  const secretStorage = { getSecret: (key) => secrets.get(key) ?? null, setSecret: (key, value) => secrets.set(key, value) };
  const reader = new module.exports.default({ vault, secretStorage, fileManager: { trashFile: (file) => fs.promises.unlink(absolute(file.path)) } });
  reader.manifest = { name: "离线模拟" };
  reader.saveData = async (value) => saved.push(structuredClone(value));
  reader.onStatus = (message) => notices.push(message);
  const login = (options = loginOptions) => reader.login(server, "模拟账号", password, options);
  t.after(() => assert.doesNotMatch(JSON.stringify([saved, notices]), /TEST-(SESSION|PASSWORD)-DO-NOT-DISPLAY/));
  await login();
  return { reader, api, saved, calls, login, secretStorage, absolute, outside };
}

for (const layout of ["source", "shelf"]) {
  test("首次连接：空仓库 " + layout, async (t) => {
    const f = await fixture(t);
    const result = await f.reader.connect(1, layout);
    assert.ok(result, f.reader.status);
    assert.equal(f.reader.preferences.selected.layout, layout);
    assert.deepEqual(fs.readFileSync(f.absolute((layout === "source" ? "" : "正式资料/") + remotePath)), Buffer.from(content));
    assert.equal(f.reader.preferences.index.length, 1);
    assert.ok(f.reader.preferences.lastSuccess > 0);
  });
}

test("独立目录：普通笔记及附件逐字节保持一致", async (t) => {
  const f = await fixture(t);
  const originals = new Map([["日记.md", Buffer.from("\uFEFF# 我的日记\r\n")], ["附件.bin", Buffer.from([0, 255, 13, 10])]]);
  for (const [name, value] of originals) fs.writeFileSync(f.absolute(name), value);
  assert.ok(await f.reader.connect(1, "shelf"), f.reader.status);
  for (const [name, value] of originals) assert.deepEqual(fs.readFileSync(f.absolute(name)), value);
  assert.deepEqual(fs.readFileSync(f.absolute("正式资料/" + remotePath)), Buffer.from(content));
});

for (const item of ["已有资料.md", ".尚未索引", "子目录/"]) {
  test("独立目录：已有内容要求重命名 " + item, async (t) => {
    const f = await fixture(t);
    fs.writeFileSync(f.absolute("普通笔记.md"), "原文");
    fs.mkdirSync(f.absolute("正式资料"));
    const occupied = f.absolute("正式资料/" + item);
    if (item.endsWith("/")) fs.mkdirSync(occupied); else fs.writeFileSync(occupied, "旧资料");
    await assert.rejects(f.reader.connect(1, "shelf"), /目录重命名/);
    assert.equal(f.reader.preferences.selected, null);
    assert.equal(f.calls.some((s) => s.includes("/blobs/")), false);
    assert.equal(fs.readFileSync(f.absolute("普通笔记.md"), "utf8"), "原文");
    if (!item.endsWith("/")) assert.equal(fs.readFileSync(occupied, "utf8"), "旧资料");
  });
}
for (const item of ["普通笔记.md", "只有空目录/", ".隐藏文件"]) {
  test("保留原库目录：非空仓库拦截 " + item, async (t) => {
    const f = await fixture(t);
    if (item.endsWith("/")) fs.mkdirSync(f.absolute(item)); else fs.writeFileSync(f.absolute(item), "原文");
    await assert.rejects(f.reader.connect(1, "source"), /空仓库/);
    assert.equal(f.reader.preferences.selected, null);
    assert.equal(f.calls.includes("/vaults/1/changes"), false);
  });
}

const invalidPaths = [
  "../越界.md", "目录/../文件", "..\\文件", "/绝对路径", "C:/资料", "C:资料", "\\\\主机\\目录",
  "目录//文件", "目录/./文件", "目录/问?.md", "目录/星*.md", '目录/引"号', "目录/冒:号",
  "小<于", "大>于", "竖|线", "NUL.md", "COM¹.log", "LPT1 .md", "CONOUT$", "尾点.", "尾空格 ",
  "控制\u0001字", "易混\u00a0文件", "别名~1.md", "a".repeat(256), ".隐藏/../文件", "非法/../目录/.obsisync-folder",
];
for (const [i, invalid] of invalidPaths.entries()) {
  test("远端路径校验 " + String(i + 1).padStart(2, "0"), async (t) => {
    const f = await fixture(t);
    f.api.entries = changes([remotePath, invalid]);
    assert.equal(await f.reader.connect(1, "shelf"), null);
    assert.match(f.reader.status, /资料路径不安全/);
    assert.equal(f.reader.preferences.selected, null);
    assert.deepEqual(fs.readdirSync(f.absolute("")), [".obsidian"]);
    assert.deepEqual(fs.readdirSync(f.outside), []);
    assert.equal(f.calls.some((s) => s.includes("/blobs/")), false);
  });
}
for (const paths of [["A.md", "a.md"], ["资料", "资料/正文"], ["é.md", "e\u0301.md"]]) {
  test("目录冲突：" + paths.join("、"), async (t) => {
    const f = await fixture(t);
    f.api.entries = changes(paths);
    assert.equal(await f.reader.connect(1, "shelf"), null);
    assert.match(f.reader.status, /同名/);
    assert.equal(fs.existsSync(f.absolute("正式资料")), false);
  });
}

test("本地目录链接阻断，目录外对照文件保持原样", async (t) => {
  const f = await fixture(t);
  fs.symlinkSync(f.outside, f.absolute("正式资料"), process.platform === "win32" ? "junction" : "dir");
  fs.writeFileSync(path.join(f.outside, "对照.md"), "原文");
  await assert.rejects(f.reader.connect(1, "shelf"), /本地链接/);
  assert.deepEqual(fs.readdirSync(f.outside), ["对照.md"]);
  assert.equal(fs.readFileSync(path.join(f.outside, "对照.md"), "utf8"), "原文");
});

test("绑定后资料文件出现硬链接，禁止更新", async (t) => {
  const f = await fixture(t);
  assert.ok(await f.reader.connect(1, "shelf"));
  const peer = path.join(f.outside, "对照.md");
  fs.linkSync(f.absolute("正式资料/" + remotePath), peer);
  await f.reader.sync();
  assert.match(f.reader.status, /本地链接/);
  assert.deepEqual(fs.readFileSync(peer), Buffer.from(content));
});

test("全批次校验包含旧索引，异常发生时没有归档或删除", async () => {
  const forbidden = new Proxy({}, { get() { assert.fail("异常目录不应接触本地文件"); } });
  for (const [old, current] of [
    [[{ path: "../旧索引", hash }], new Map()],
    [[{ path: "旧.md", hash }], new Map([["合规.md", hash], ["../非法", hash]])],
    [[], new Map([["错误文件夹", null]])],
  ]) {
    await assert.rejects(refreshShelf(forbidden, old, current, () => assert.fail(), () => assert.fail(), () => false), /路径|索引/);
  }
});

for (const reason of ["断网", "服务错误", "超时"]) {
  test("首次失败可在同一仓库重试：" + reason, async (t) => {
    const f = await fixture(t);
    let reached;
    const started = new Promise((resolve) => { reached = resolve; });
    let finishLate;
    f.api.failure = () => {
      reached();
      if (reason === "断网") throw new Error("Authorization: Bearer " + token);
      if (reason === "服务错误") return { status: 503, json: { detail: password } };
      return new Promise((resolve) => { finishLate = resolve; });
    };
    if (reason === "超时") t.mock.timers.enable({ apis: ["setTimeout"] });
    const first = f.reader.connect(1, "shelf");
    await started;
    if (reason === "超时") t.mock.timers.tick(60_001);
    assert.equal(await first, null);
    assert.match(f.reader.status, reason === "超时" ? /超时/ : reason === "断网" ? /无法连接/ : /暂时不可用/);
    assert.equal(f.reader.preferences.selected, null);
    assert.equal(f.reader.preferences.index.length, 0);
    f.api.failure = null;
    assert.ok(await f.reader.connect(1, "shelf"), f.reader.status);
    if (finishLate) finishLate({ status: 401, json: { detail: token } });
    assert.deepEqual(fs.readFileSync(f.absolute("正式资料/" + remotePath)), Buffer.from(content));
    assert.equal(f.reader.preferences.index.length, 1);
  });
}

test("账号与密码选项独立切换，退出清理会话", async (t) => {
  const f = await fixture(t);
  for (const [rememberAccount, rememberSecret] of [[true, false], [false, true], [true, true], [false, false]]) {
    await f.reader.logout();
    assert.equal(f.reader.preferences.session, null);
    await f.login({ confirmHttp: false, rememberAccount, rememberPassword: rememberSecret });
    const prefs = f.reader.preferences;
    assert.equal(!!prefs.rememberedAccount, rememberAccount);
    assert.equal(rememberedPassword(prefs.rememberedPassword, server, "模拟账号", f.secretStorage), rememberSecret ? password : "");
    assert.equal(rememberedPassword(prefs.rememberedPassword, server, "其他账号", f.secretStorage), "");
  }
});

for (const layout of ["shelf", "source"]) {
  test("移动适配器中文目录与附件：" + layout, async (t) => {
    const f = await fixture(t, false);
    f.api.entries = changes(["附件/🏗️ 验收表.pdf", "中文空目录/.obsisync-folder"]);
    assert.ok(await f.reader.connect(1, layout), f.reader.status);
    const prefix = layout === "shelf" ? "正式资料/" : "";
    assert.ok(fs.statSync(f.absolute(prefix + "中文空目录")).isDirectory());
    assert.deepEqual(fs.readFileSync(f.absolute(prefix + "附件/🏗️ 验收表.pdf")), Buffer.from(content));
  });
}

test("自定义配置目录的大小写别名禁止写入", async (t) => {
  const f = await fixture(t);
  f.reader.app.vault.configDir = "Settings";
  fs.renameSync(f.absolute(".obsidian"), f.absolute("Settings"));
  f.api.entries = changes(["settings/plugins/example.md"]);
  assert.equal(await f.reader.connect(1, "source"), null);
  assert.match(f.reader.status, /配置目录冲突/);
  assert.deepEqual(fs.readdirSync(f.absolute("Settings")), []);
});

test("既有空的正式资料目录可直接使用", async (t) => {
  const f = await fixture(t);
  fs.mkdirSync(f.absolute("正式资料"));
  assert.ok(await f.reader.connect(1, "shelf"), f.reader.status);
  assert.deepEqual(fs.readFileSync(f.absolute("正式资料/" + remotePath)), Buffer.from(content));
});

test("目录位置被同名文件占用，提示重命名", async (t) => {
  const f = await fixture(t);
  fs.writeFileSync(f.absolute("正式资料"), "本地文件");
  await assert.rejects(f.reader.connect(1, "shelf"), /重命名该文件/);
  assert.equal(fs.readFileSync(f.absolute("正式资料"), "utf8"), "本地文件");
});

test("隐藏配置条目按协议忽略，合法中文资料照常写入", async (t) => {
  const f = await fixture(t);
  f.api.entries = changes([".obsidian/plugins/无关.md", remotePath]);
  assert.ok(await f.reader.connect(1, "shelf"));
  assert.equal(f.reader.preferences.index.length, 1);
  assert.deepEqual(fs.readdirSync(f.absolute(".obsidian")), []);
});

test("删除记录同样经过路径校验", async (t) => {
  const f = await fixture(t);
  assert.ok(await f.reader.connect(1, "shelf"));
  const index = structuredClone(f.reader.preferences.index);
  f.api.entries = [{ path: "../无效.md", rev: 1, deleted: true, hash }];
  await f.reader.sync();
  assert.match(f.reader.status, /路径不安全/);
  assert.deepEqual(f.reader.preferences.index, index);
  assert.deepEqual(fs.readFileSync(f.absolute("正式资料/" + remotePath)), Buffer.from(content));
});
