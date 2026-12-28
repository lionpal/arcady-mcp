import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { ZipWriter, Uint8ArrayWriter, TextReader } from "@zip.js/zip.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../dist/server.js";

const client = () => new Client({ name: "test", version: "1" });
const token = "test-only";
const assetHost = "https://example.r2.cloudflarestorage.com/blob";
const call = (c, name, args = {}) => c.callTool({ name, arguments: args });
const text = (r) => r.content[0].text;
async function build(dir, code = "throw Error('must never execute')") {
  const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  await zip.add("world.js", new TextReader(code));
  await zip.add("art/star.svg", new TextReader("<svg/>"));
  await writeFile(join(dir, "world.zip"), await zip.close());
}
async function setup(t, request) {
  const project = await mkdtemp(join(tmpdir(), "arcady-mcp-"));
  const c = client();
  t.after(async () => {
    await c.close();
    await rm(project, { recursive: true, force: true });
  });
  if (request) {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer({ project, token, request }).connect(a);
    await c.connect(b);
  } else {
    await c.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ["dist/index.js"],
        env: { ARCADY_PROJECT: project, ARCADY_TOKEN: "" },
      }),
    );
  }
  return { c, project };
}
test("stdio without a token provides the SDK guide and checks ZIPs offline", async (t) => {
  const { c, project } = await setup(t);
  assert.deepEqual((await c.listTools()).tools.map((x) => x.name).sort(), [
    "check_world",
    "sdk_guide",
  ]);
  const section = "Run Slingshot in the web simulator";
  assert.ok(text(await call(c, "sdk_guide")).includes(section));
  assert.match(text(await call(c, "sdk_guide", { section })), /My Worlds/);
  assert.equal((await call(c, "check_world")).isError, true);
  await writeFile(join(project, "world.zip"), "broken");
  assert.equal((await call(c, "check_world")).isError, true);
  await build(project);
  assert.equal(JSON.parse(text(await call(c, "check_world"))).assets, 1);
});
async function fixture(t, request) {
  const { c, project } = await setup(t, request);
  await build(project);
  const { sha256, uploadBytes } = JSON.parse(
    text(await call(c, "check_world")),
  );
  return {
    c,
    project,
    uploadBytes,
    args: { world: "star", version: "1.0.0", sha256 },
  };
}
test("only the approved package goes to storage, with storage credentials", async (t) => {
  const calls = [];
  const { c, args, uploadBytes } = await fixture(t, async (url, init) => {
    calls.push({ url: String(url), ...init });
    return calls.length === 1
      ? Response.json({
          url: assetHost,
          id: "reservation",
          headers: { authorization: "signed" },
        })
      : new Response();
  });
  const result = await call(c, "upload_world", args);
  assert.equal(JSON.parse(text(result)).version, args.version);
  assert.equal(calls.length, 3);
  const [reserve, put, complete] = calls;
  for (const req of calls) assert.equal(req.redirect, "error");
  for (const [step, req] of [
    ["versions", reserve],
    ["complete", complete],
  ]) {
    assert.equal(req.url, "https://arcady.app/api/dev/" + step + "/star/1.0.0");
    assert.equal(req.headers.Authorization, "Bearer " + token);
  }
  assert.equal(JSON.parse(reserve.body).bytes, uploadBytes);
  assert.equal(put.body.size, uploadBytes);
  assert.equal(put.method, "PUT");
  assert.equal(put.url, assetHost);
  assert.deepEqual(put.headers, { authorization: "signed" });
  assert.equal(await put.body.slice(0, 8).text(), "ARCADY01");
  assert.equal(JSON.parse(complete.body).id, "reservation");
});
test("changed bytes and invalid IDs never reserve storage", async (t) => {
  let calls = 0;
  const { c, args, project } = await fixture(t, async () => {
    calls++;
    throw Error();
  });
  assert.ok(
    (await call(c, "upload_world", { ...args, world: "../other" })).isError,
  );
  await build(project, "changed");
  assert.match(text(await call(c, "upload_world", args)), /changed/);
  assert.equal(calls, 0);
});
for (const failure of ["host", "duplicate", "token", "storage", "transport"]) {
  test(
    "rejects " + failure + " without leaking credentials or completing",
    async (t) => {
      let count = 0;
      const { c, args } = await fixture(t, async () => {
        count++;
        if (failure === "transport") throw Error(token);
        if (failure === "duplicate" || failure === "token")
          return new Response(token, {
            status: failure === "duplicate" ? 409 : 401,
          });
        if (count === 2) return new Response(token, { status: 403 });
        return Response.json({
          id: "id",
          url:
            failure === "host"
              ? "https://example.r2.cloudflarestorage.com.invalid"
              : assetHost,
          headers: { authorization: token },
        });
      });
      const result = await call(c, "upload_world", args);
      assert.equal(result.isError, true);
      assert.ok(!JSON.stringify(result).includes(token));
      assert.equal(count, failure === "storage" ? 2 : 1);
    },
  );
}

test("listing returns only the owner's build metadata without needing a ZIP", async (t) => {
  const { c } = await setup(t, async (url, options) => {
    assert.equal(url, "https://arcady.app/api/dev/versions");
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Bearer " + token);
    return Response.json({
      builds: [["star", "1.1", 1024]],
      prefix: "omit",
      namespaces: ["omit"],
    });
  });
  assert.deepEqual(JSON.parse(text(await call(c, "list_builds"))), [
    { world: "star", version: "1.1", bytes: 1024 },
  ]);
});
test("revoked token produces an error, not an empty build list", async (t) => {
  const { c } = await setup(
    t,
    async () => new Response(token, { status: 401 }),
  );
  const result = await call(c, "list_builds");
  assert.equal(result.isError, true);
  assert.match(text(result), /401/);
  assert.ok(!text(result).includes(token));
});
