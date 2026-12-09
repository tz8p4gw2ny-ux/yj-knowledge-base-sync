import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";

const build = buildSync({
  entryPoints: [fileURLToPath(new URL("../src/main.ts", import.meta.url))],
  bundle: true, platform: "node", format: "cjs", external: ["obsidian"], write: false,
});
const load = new Function("require", "module", "exports", build.outputFiles[0].text);
const server = "https://fixture.example";
const oldBinding = { server, account: "old-employee", libraryId: 1, name: "样例库", layout: "shelf" };
const options = { confirmHttp: false, rememberAccount: false, rememberPassword: false };

function fixture({ files = [], folders = [], index = [], lastSuccess = 0, selected = oldBinding, failCatalog = false, rejectLogin = false } = {}) {
  const secrets = new Map();
  const calls = [];
  const urls = {
    "/ping": { app: "obsisync" },
    "/auth/login": { token: "fixture-session" },
    "/auth/logout": {},
    "/vaults": { vaults: [{ id: 1, name: "样例库" }] },
  };
  const module = { exports: {} };
  load(() => ({
    Plugin: class { constructor(app) { this.app = app; } },
    normalizePath: (path) => path.normalize("NFC"),
    Platform: { isDesktopApp: false },
    Modal: class {},
    PluginSettingTab: class {},
    requestUrl: async ({ url }) => {
      const route = new URL(url).pathname.replace(/^\/api\/v1/, "");
      calls.push(route);
      if (rejectLogin && route === "/auth/login") return { status: 401 };
      if (failCatalog && route === "/vaults/1/changes") return { status: 503 };
      assert.ok(route in urls, route);
      return { status: 200, json: urls[route] };
    },
  }), module, module.exports);
  const rootFiles = [];
  const reader = new module.exports.default({
    secretStorage: { getSecret: (key) => secrets.get(key) ?? null, setSecret: (key, value) => secrets.set(key, value) },
    vault: {
      configDir: ".obsidian",
      getFiles: () => rootFiles,
      adapter: {
        stat: async () => files.length || folders.length ? { type: "folder" } : null,
        list: async (path) => path ? { files, folders } : { files: rootFiles, folders: [".obsidian", ...folders] },
      },
    },
  });
  reader.manifest = { name: "Fixture" };
  Object.assign(reader.preferences, { selected, index, lastSuccess });
  const writes = [];
  reader.saveData = async (value) => { writes.push(value); };
  return { reader, calls, writes, secrets };
}

test("another account can retry an abandoned first connection only after successful authentication", async () => {
  const { reader, writes } = fixture();
  await reader.login(server, "new-employee", "fixture-password", { ...options, rememberPassword: true });
  assert.equal(reader.preferences.selected, null);
  assert.equal(writes.at(-1).rememberedAccount, null);
  assert.deepEqual(writes.at(-1).rememberedPassword, { server, account: "new-employee" });
  assert.doesNotMatch(JSON.stringify(writes), /fixture-password|fixture-session/);

  const rejected = fixture({ rejectLogin: true });
  await assert.rejects(rejected.reader.login(server, "new-employee", "wrong", options), /账号或密码错误/);
  assert.equal(rejected.reader.preferences.selected, oldBinding);
  assert.deepEqual(rejected.writes, []);
});

test("an established or partially downloaded connection keeps its binding", async () => {
  for (const setup of [
    { lastSuccess: 1 },
    { index: [{ path: "根目录/", hash: null }] },
    { files: ["正式资料/已下载.md"] },
    { folders: ["已下载目录"], selected: { ...oldBinding, layout: "source" } },
  ]) {
    const { reader, calls } = fixture(setup);
    await assert.rejects(reader.login(server, "new-employee", "fixture-password", options), /仍绑定账号「old-employee」/);
    assert.deepEqual(calls, []);
  }
});

test("a saved equivalent server address still works for its original account", async () => {
  const { reader } = fixture({ selected: { ...oldBinding, server: "https://FIXTURE.example:443/" }, lastSuccess: 1 });
  await reader.login(server, oldBinding.account, "fixture-password", { ...options, rememberAccount: true });
  assert.equal(reader.preferences.selected.server, server);
  assert.deepEqual(reader.preferences.rememberedAccount, { server, account: oldBinding.account });
  assert.equal(reader.preferences.rememberedPassword, null);
});

test("a failed first download does not lock a vault with local notes outside the official folder", async () => {
  const { reader } = fixture({ selected: null, failCatalog: true });
  reader.app.vault.getFiles = () => [{ path: "个人工作稿/笔记.md" }];
  await reader.login(server, "new-employee", "fixture-password", options);
  assert.equal(await reader.connect(1, "shelf"), null);
  assert.equal(reader.preferences.selected, null);
  assert.match(reader.status, /同步服务暂时不可用/);
});
