import assert from "node:assert/strict";
import { test } from "node:test";
import { restoreSession, saveSessionSettings } from "../src/session.ts";

test("moves a legacy session credential out of plugin data and clears it on logout", async () => {
  const secrets = new Map();
  const os = { getSecret: (key) => secrets.get(key) ?? null, setSecret: (key, token) => { assert.match(key, /^[a-z0-9-]{1,64}$/); secrets.set(key, token); } };
  const legacy = { server: "https://fixtures.example", account: "synthetic", token: "DEMO_ONLY" };
  const restored = await restoreSession(legacy, os);
  assert.equal(restored.token, legacy.token);
  assert.equal(await restoreSession({ ...legacy, server: "http://fixtures.example" }, os), null);
  assert.equal(await restoreSession({ ...legacy, server: "http://fixtures.example", confirmedHttp: true }, os).then(x => x.token), legacy.token);
  const data = [];
  const write = async (settings) => { data.push(settings); };
  await saveSessionSettings({ session: restored, revision: 3 }, null, os, write);
  assert.equal(JSON.stringify(data[0]).includes(legacy.token), false);
  assert.equal((await restoreSession(data[0].session, os)).token, legacy.token);
  const unsaved = { ...restored, token: "NEW_DEMO_ONLY" };
  await assert.rejects(saveSessionSettings({ session: unsaved }, restored, os, async () => { throw Error("write failed"); }));
  assert.equal((await restoreSession(data[0].session, os)).token, legacy.token);
  await saveSessionSettings({ session: null }, restored, os, write);
  assert.equal(await restoreSession(data[0].session, os), null);
});
