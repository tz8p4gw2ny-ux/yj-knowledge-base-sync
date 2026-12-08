import assert from "node:assert/strict";
import { test } from "node:test";
import { assertEmptyOfficialFolder, assertSelection, checkVaultConfigPath, refreshShelf, retentionFrom } from "../src/offline.ts";
import { LibraryService, checksum, endpoint, uniquePath } from "../src/service.ts";
import { approvedCitation, authorizationPage, officialPath, workbenchAddress } from "../src/workbench.ts";
import { containsUserFiles } from "../src/mobile-guide.ts";
import { deploymentFrom, loginTarget, readDeployment } from "../src/deployment.ts";
import guide from "../src/mobile-guide.json" with { type: "json" };

const bytes = (text) => new TextEncoder().encode(text).buffer;
const plain = (document) => new TextDecoder().decode(document);

export class TrialFiles {
  documents = new Map();
  folders = new Set();
  async read(path) { return this.documents.get(path) ?? null; }
  exists(path) { return this.documents.has(path) || this.folders.has(path); }
  async write(path, content) { this.documents.set(path, content); }
  async move(from, to) {
    this.documents.set(to, this.documents.get(from));
    this.documents.delete(from);
  }
  async remove(path) { this.documents.delete(path); }
  async makeFolder(path) {
    if (this.folders.has(path)) return false;
    this.folders.add(path);
    return true;
  }
  async moveEmptyFolder(from, to) {
    if (!this.folders.delete(from)) return false;
    this.folders.add(to);
    return true;
  }
}

test("blocks unsafe paths, accepts Unicode names and prevents changing a bound selection", () => {
  assert.throws(() => uniquePath("../another.md"));
  assert.throws(() => uniquePath("a/..\\another.md"));
  assert.throws(() => uniquePath(".obsidian/plugins/main.js"));
  assert.throws(() => uniquePath("C:/temp.md"));
  assert.equal(uniquePath("施工/交底.md"), "施工/交底.md");
  assert.throws(() => endpoint("http://employee:password@server"));
  const trial = { server: "http://mock.test", account: "模拟技术部", libraryId: 7, name: "试点" };
  assert.doesNotThrow(() => assertSelection(null, trial));
  assert.throws(() => assertSelection(trial, { ...trial, libraryId: 8 }), /已绑定/);
  assert.doesNotThrow(() => assertSelection(trial, trial));
});

test("only an absent or empty official folder is allowed for an initial shelf", async () => {
  const probe = (type, entries = { files: [], folders: [] }) => ({
    async stat(path) {
      assert.equal(path, "正式资料");
      return type ? { type } : null;
    },
    async list(path) {
      assert.equal(path, "正式资料");
      assert.equal(type, "folder");
      return entries;
    },
  });
  await assertEmptyOfficialFolder(probe(null));
  await assertEmptyOfficialFolder(probe("folder"));
  await assert.rejects(assertEmptyOfficialFolder(probe("file")), /重命名该文件/);
  await assert.rejects(assertEmptyOfficialFolder(probe("folder", { files: ["正式资料/个人.md"], folders: [] })), /目录重命名留存/);
  await assert.rejects(assertEmptyOfficialFolder(probe("folder", { files: [], folders: ["正式资料/子目录"] })), /目录重命名留存/);
});

test("does not overwrite an unmanaged file that appears during the first download", async () => {
  const fs = new TrialFiles();
  const path = "交底.md";
  const target = "正式资料/" + path;
  const draft = bytes("个人笔记");
  const approved = bytes("审核版");
  await assert.rejects(refreshShelf(fs, [], new Map([[path, await checksum(approved)]]), async () => {
    await fs.write(target, draft);
    return approved;
  }, async () => assert.fail("a conflicting file must not be registered as managed"),
  () => false, "shelf", retentionFrom({ edited: false })), /同名文件/);
  assert.deepEqual(fs.documents, new Map([[target, draft]]));
});

test("handles multi-page catalogs and verifies content matches its digest", async () => {
  const fresh = bytes("新版本");
  const hash = await checksum(fresh);
  const pages = [
    [{ path: "文件.md", hash: "f".repeat(64), deleted: false, rev: 1 }],
    [{ path: "文件.md", hash, deleted: false, rev: 2 }],
  ];
  const calls = [];
  const api = new LibraryService("https://mock.test", async (url, options) => {
    calls.push(options.method);
    if (url.endsWith("/vaults")) return { status: 200, data: { vaults: [{ id: 7, name: "试点" }] } };
    if (url.includes("/changes")) {
      const i = Number(new URL(url).searchParams.get("since"));
      return { status: 200, data: { changes: pages[i], head: 2, more: i === 0 } };
    }
    return { status: 200, bytes: fresh };
  }, "unit-token");
  assert.deepEqual((await api.catalog(7)).entries, new Map([["文件.md", hash]]));
  assert.equal(plain(await api.fetchFile(7, hash)), "新版本");
  await assert.rejects(api.fetchFile(7, "f".repeat(64)), /校验未通过/);
  assert.deepEqual(new Set(calls), new Set(["GET"]));
});

test("keeps drafts and replaces formal notes, including offline changes and retirements", async () => {
  const fs = new TrialFiles();
  const before = bytes("第一版");
  const after = bytes("第二版");
  const draft = bytes("我的改动");
  let index = [];
  const persist = async (value) => { index = value; };
  const file = "技术/说明.md";
  const target = "正式资料/" + file;
  await refreshShelf(fs, index, new Map([[file, await checksum(before)]]), async () => before, persist, () => false);
  await fs.write(target, draft);
  await fs.write("个人报告.md", draft);
  const result = await refreshShelf(fs, index, new Map([[file, await checksum(after)]]), async () => after, persist, () => false);
  assert.deepEqual(result, { downloaded: 1, createdFolders: 0, retired: 0, savedEdits: 1, discarded: 0 });
  assert.equal(plain(await fs.read(target)), "第二版");
  assert.equal(plain(await fs.read("个人报告.md")), "我的改动");
  assert.ok([...fs.documents].some(([path, data]) => path.startsWith("本地保留/") && plain(data) === "我的改动"));
  await refreshShelf(fs, index, new Map(), async () => assert.fail(), persist, () => false);
  assert.equal(await fs.read(target), null);
  assert.ok([...fs.documents].some(([path, data]) => path.startsWith("本地保留/") && plain(data) === "第二版"));
});

test("applies independent retention settings and protects uncertain removals", async () => {
  const original = bytes("正式版");
  const amended = bytes("本地工作稿");
  const newer = bytes("更新版");
  const hash = await checksum(original);
  const newerHash = await checksum(newer);
  assert.deepEqual(retentionFrom(undefined), { moved: true, withdrawn: true, edited: true });
  assert.deepEqual(retentionFrom({ edited: false }), { moved: true, withdrawn: true, edited: false });
  const scenarios = [
    { rename: true, moved: false, expectedArchive: false },
    { rename: true, withdrawn: false, expectedArchive: true },
    { withdrawn: false, expectedArchive: false },
    { moved: false, expectedArchive: true },
    { edit: true, rename: true, moved: false, withdrawn: false, expectedArchive: true },
    { edit: true, rename: true, edited: false, expectedArchive: false },
    { edit: true, update: true, edited: false, expectedArchive: false },
    { edit: true, update: true, expectedArchive: true },
    { rename: true, moved: false, ambiguous: true, expectedArchive: true },
    { withdrawn: false, full: true, expectedArchive: true },
  ];
  for (const scenario of scenarios) {
    const fs = new TrialFiles();
    const prior = "正式资料/旧路径.md";
    await fs.write(prior, scenario.edit ? amended : original);
    await fs.write("个人工作稿/个人报告.md", amended);
    const next = new Map();
    if (scenario.rename) next.set("新位置/新路径.md", hash);
    if (scenario.ambiguous) next.set("另一相同资料.md", hash);
    if (scenario.update) next.set("旧路径.md", newerHash);
    const outcome = await refreshShelf(fs, [{ path: "旧路径.md", hash }], next,
      async (digest) => digest === hash ? original : newer, async () => {}, () => false,
      "shelf", retentionFrom(scenario), !scenario.full);
    const archive = [...fs.documents].filter(([path]) => path.startsWith("本地保留/"));
    const label = JSON.stringify(scenario);
    assert.equal(archive.length, Number(scenario.expectedArchive), label);
    assert.equal(outcome.discarded, Number(!scenario.expectedArchive), label);
    if (archive.length) assert.equal(plain(archive[0][1]), plain(scenario.edit ? amended : original), label);
    assert.equal(fs.exists(prior), !!scenario.update, label);
    if (scenario.update) assert.equal(plain(await fs.read(prior)), "更新版", label);
    if (scenario.rename) assert.equal(plain(await fs.read("正式资料/新位置/新路径.md")), "正式版", label);
    assert.equal(plain(await fs.read("个人工作稿/个人报告.md")), "本地工作稿", label);
  }
});

test("a broken download leaves the existing file alone", async () => {
  const fs = new TrialFiles();
  const current = bytes("保留原版");
  await fs.write("正式资料/文件.md", current);
  await assert.rejects(refreshShelf(fs, [{ path: "文件.md", hash: await checksum(current) }],
    new Map([["文件.md", "0".repeat(64)]]), async () => { throw new Error("network"); }, async () => {}, () => false), /network/);
  assert.equal(plain(await fs.read("正式资料/文件.md")), "保留原版");
});

test("uses a revision cursor and re-reads the whole catalog when effective access changes", async () => {
  const seen = [];
  const hash = await checksum(bytes("正文"));
  let permission = "初始目录";
  let head = 2;
  const api = new LibraryService("https://mock.test", async (url) => {
    if (url.endsWith("/vaults")) return { status: 200, data: { vaults: [{ id: 7, name: "试点" }] } };
    const since = Number(new URL(url).searchParams.get("since"));
    seen.push(since);
    const changes = since ? [] : [{ path: permission + "/资料.md", hash, deleted: false, rev: head }];
    return { status: 200, data: { changes, head, more: false, role: "viewer", access: { rev: 1, rules: [{ path: permission }] } } };
  }, "unit-token");
  const first = await api.catalog(7);
  const initial = Array.from(first.entries, ([path, hash]) => ({ path, hash }));
  const same = await api.catalog(7, first.cursor, initial);
  assert.deepEqual(same.entries, first.entries);
  assert.equal(same.incremental, true);
  permission = "重新授权目录";
  const changed = await api.catalog(7, first.cursor, initial);
  assert.equal(changed.incremental, false);
  assert.deepEqual([...changed.entries.keys()], ["重新授权目录/资料.md"]);
  head = 1;
  const rolledBack = await api.catalog(7, changed.cursor, [{ path: "旧目录/此文件不再可见.md", hash }]);
  assert.deepEqual([...rolledBack.entries.keys()], ["重新授权目录/资料.md"]);
  assert.deepEqual(seen, [0, 2, 2, 0, 2, 0]);
});

test("represents an empty published folder without creating a visible marker file", async () => {
  const fs = new TrialFiles();
  let index = [];
  const save = async (value) => { index = value; };
  const folder = "项目资料/待发布/";
  const first = await refreshShelf(fs, index, new Map([[folder, null]]), async () => assert.fail(), save, () => false);
  assert.equal(first.createdFolders, 1);
  assert.equal(index[0].path, folder);
  assert.ok(fs.folders.has("正式资料/" + folder.slice(0, -1)));
  assert.equal(fs.documents.size, 0);
  await refreshShelf(fs, index, new Map(), async () => assert.fail(), save, () => false);
  assert.ok([...fs.folders].some((path) => path.startsWith("本地保留/")));
  assert.equal(index.length, 0);
});

test("keeps original vault-root paths in a new source-layout vault", async () => {
  const fs = new TrialFiles();
  const policy = bytes("# 验收\n[[制度/审核流程]]\n![[附件/清单.pdf]]");
  const companion = bytes("引用目标");
  const content = new Map([
    ["案例/交底.md", policy], ["制度/审核流程.md", companion], ["附件/清单.pdf", companion],
  ]);
  const hashes = new Map();
  const blobs = new Map();
  for (const [path, data] of content) {
    const hash = await checksum(data);
    hashes.set(path, hash);
    blobs.set(hash, data);
  }
  const result = await refreshShelf(fs, [], hashes, async (hash) => blobs.get(hash), async () => {}, () => false, "source");
  assert.equal(result.downloaded, 3);
  assert.deepEqual(fs.documents, content);
  assert.equal(officialPath("案例/交底.md", "source"), "案例/交底.md");
  await assert.rejects(refreshShelf(fs, [], new Map([["个人工作稿/冲突.md", await checksum(companion)]]),
    async () => assert.fail(), async () => {}, () => false, "source"), /请选择/);
  assert.deepEqual(fs.documents, content);
  const prior = { server: "http://localhost", account: "u", libraryId: 1, name: "总工办" };
  assert.throws(() => assertSelection(prior, { ...prior, layout: "source" }), /已绑定/);
});

test("links to the authenticated workbench and certifies only the current approved bytes", async () => {
  const path = "施工交接/交底表 100%.md";
  const payload = bytes("正式版本");
  const digest = await checksum(payload);
  const current = new Map([[path, digest]]);
  const server = "http://127.0.0.1:9120";
  assert.equal(workbenchAddress(server), server + "/workbench");
  assert.equal(new URL(workbenchAddress(server, 5, path)).searchParams.get("path"), path);
  const source = await approvedCitation(server, 5, "总工办", path, current, payload);
  assert.match(source.text, /总工办/);
  assert.ok(source.text.includes(digest));
  assert.ok(!source.link.includes("token"));
  await assert.rejects(approvedCitation(server, 5, "总工办", path, current, bytes("员工工作稿")), /不一致/);
  await assert.rejects(approvedCitation(server, 5, "总工办", path, new Map(), payload), /已不在/);
  assert.throws(() => officialPath("个人报告.md"), /正式资料/);
});

test("allows the bundled visible mobile guide without allowing an existing note or an edited guide", async () => {
  const welcome = { path: guide.path, text: guide.text };
  const previousWelcome = { path: guide.legacy.path, text: guide.legacy.text };
  const personal = { path: "我的笔记.md", text: "个人稿" };
  const read = async (file) => file.text;
  assert.equal(await containsUserFiles([], read), false);
  assert.equal(await containsUserFiles([welcome], read), false);
  assert.equal(await containsUserFiles([previousWelcome], read), false);
  assert.equal(await containsUserFiles([personal], read), true);
  assert.equal(await containsUserFiles([{ ...welcome, text: "我已编辑这份文件" }], read), true);
  assert.equal(await containsUserFiles([welcome, personal], read), true);
});

test("uses the administrator preset in a new vault without redirecting an existing vault", () => {
  const preset = deploymentFrom({ server: "http://pilot.example.test:18080/", name: " 部门试点 ", allowHttpPilot: true });
  assert.deepEqual(loginTarget(preset), {
    server: "http://pilot.example.test:18080", name: "部门试点", allowHttpPilot: false,
  });
  assert.equal(loginTarget(preset, preset.server), preset);
  assert.deepEqual(loginTarget(preset, "http://127.0.0.1:19482"), {
    server: "http://127.0.0.1:19482", name: "当前仓库的知识库", allowHttpPilot: false,
  });
  assert.equal(deploymentFrom({ server: "http://pilot.example.test", name: "试点", allowHttpPilot: "true" }).allowHttpPilot, false);
  assert.throws(() => deploymentFrom({ server: "http://employee:secret@pilot.example.test", name: "试点" }));
});

test("imports only address and name and discards legacy HTTP bypass flags", () => {
  const profile=readDeployment(JSON.stringify({server:"http://127.0.0.1:19197/",name:"本机演练",allowHttpPilot:true}));
  assert.deepEqual(profile, {server:"http://127.0.0.1:19197",name:"本机演练",allowHttpPilot:false});
  assert.throws(() => readDeployment('{"server":"https://demo.example","name":"部门","token":"sample"}'), /令牌/);
  assert.throws(() => readDeployment('{"server":"https://user:password@demo.example","name":"部门"}'), /服务器地址/);
  assert.throws(() => readDeployment("invalid json"), /无法读取/);
});

test("keeps the authorization panel useful on an older server and never mistakes unsupported history for an empty list", async () => {
  const calls = [];
  const gateway = new LibraryService("http://localhost:18080", async (url, options) => {
    calls.push(options.method);
    if (url.endsWith("/vaults")) return { status: 200, data: { vaults: [{ id: 7, name: "总工办" }] } };
    if (url.includes("/changes?")) return { status: 200, data: {
      role: "viewer", access: { rev: 1, rules: [{ path: "", level: "none" }, { path: "制度", level: "read" }] },
    } };
    return { status: 404 };
  }, "session");
  assert.equal(await gateway.authorizationSummary(), null);
  assert.deepEqual(await gateway.libraries(), [{ id: 7, name: "总工办" }]);
  assert.deepEqual(await gateway.libraryPermission(7), {
    role: "viewer", rules: [{ path: "", level: "none" }, { path: "制度", level: "read" }],
  });
  assert.ok(calls.every((method) => method === "GET"));
  assert.equal(authorizationPage("http://localhost:18080"), "http://localhost:18080/workbench?view=request#request");
  assert.equal(authorizationPage("http://localhost:18080", 7), "http://localhost:18080/workbench/7/manage?section=access");
});

test("protects custom vault settings directories during sync", () => {
  assert.throws(() => checkVaultConfigPath("Settings", "settings"), /配置目录冲突/);
  assert.throws(() => checkVaultConfigPath("settings/plugins/main.js", "Settings"), /配置目录冲突/);
  assert.doesNotThrow(() => checkVaultConfigPath("settings-guide/setup.md", "settings"));
  assert.doesNotThrow(() => checkVaultConfigPath("正式资料/settings/readme.md", "settings"));
});
