import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdir, rename, mkdtemp, rm, writeFile } from "node:fs/promises";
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
    await createServer({ cwd: project, token, request }).connect(a);
    await c.connect(b);
  } else {
    await c.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [join(process.cwd(), "dist/index.js")],
        cwd: project,
        env: { ARCADY_TOKEN: "" },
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
    "simulate_ride",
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
          part: 0,
          id: "reservation",
          headers: { authorization: "signed" },
        })
      : Response.json({ saved: true });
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
          part: 0,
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
      assert.equal(
        count,
        failure === "storage" ? 2 : failure === "transport" ? 5 : 1,
      );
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

test("one connection checks and uploads distinct ZIPs across projects", async (t) => {
  const uploaded = [];
  const { c, project } = await setup(t, async (url, init) => {
    if (init.method === "PUT") uploaded.push(await init.body.text());
    if (String(url).includes("/complete/"))
      return Response.json({ saved: true });
    return Response.json({
      url: assetHost,
      part: 0,
      id: "reservation",
      headers: {},
    });
  });
  for (const world of ["sun", "moon"]) {
    const dir = join(project, world);
    await mkdir(dir);
    await build(dir, "// game: " + world);
    const name = world + ".zip";
    await rename(join(dir, "world.zip"), join(dir, name));
    const zipPath = world === "sun" ? join(world, name) : join(dir, name);
    const { sha256 } = JSON.parse(
      text(await call(c, "check_world", { zipPath })),
    );
    const result = await call(c, "upload_world", {
      world,
      version: "1.0",
      zipPath,
      sha256,
    });
    assert.equal(JSON.parse(text(result)).world, world);
  }
  assert.deepEqual(
    uploaded.map((s) => s.slice(-9)),
    ["sun<svg/>", "oon<svg/>"],
  );
});
test("non-ZIP paths and remote shares are refused", async (t) => {
  const { c } = await setup(t);
  for (const zipPath of ["example.txt", "//host/share/file.zip"]) {
    assert.match(text(await call(c, "check_world", { zipPath })), /local ZIP/);
  }
});

test("simulate_ride executes only when requested and returns a phone PNG", async (t) => {
  const { c, project } = await setup(t);
  await build(project);
  assert.match(text(await call(c, "simulate_ride")), /must never execute/);
  await build(
    project,
    `
    const send = (type, extra = {}) => parent.postMessage({ type, v:1, from:'world', ...extra }, '*');
    addEventListener('message', ({data}) => {
      if (data.type === 'init') send('ready');
      if (data.type === 'ping') send('pong', {seq:data.seq});
    });
    send('hello', {manifest:{apiVersion:1, id:'sample', title:'Sample', machines:['bike']}});
  `,
  );
  const result = await call(c, "simulate_ride", { seconds: 2, captureAt: [1] });
  assert.deepEqual(JSON.parse(text(result)).captures, [1]);
  assert.equal(result.content[1].mimeType, "image/png");
  assert.equal(
    Buffer.from(result.content[1].data, "base64").readUInt32BE(16),
    390,
  );
});

test("simulate_ride reopens the checkpoint and reports incomplete runs", async (t) => {
  const { c, project } = await setup(t);
  await build(
    project,
    `
    const send = (type, extra = {}) => parent.postMessage({ type, v:1, from:'world', ...extra }, '*');
    addEventListener('message', ({data}) => {
      if (data.type === 'init') {
        send('ready');
        if (data.session.resume?.saved === '42') send('finish', {result:{score:42}});
        else send('save', {saved:'42'});
      }
      if (data.type === 'ping') send('pong', {seq:data.seq});
    });
    send('hello', {manifest:{apiVersion:1, id:'sample', title:'Sample', machines:['bike']}});
  `,
  );
  const options = {
    seconds: 1,
    fps: 10,
    requireFinish: true,
    trace: [{ at: 0, effort: 0.45 }],
  };
  const result = await call(c, "simulate_ride", { ...options, revisit: true });
  const { visits } = JSON.parse(text(result));
  assert.equal(visits[0].checkpoints, 1);
  assert.equal(visits[1].resumed, true);
  assert.equal(visits[1].score, 42);
  const unfinished = await call(c, "simulate_ride", options);
  assert.equal(unfinished.isError, true);
  assert.match(text(unfinished), /did not finish/);
});
