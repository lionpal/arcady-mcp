import { createHash } from "node:crypto";
import { openAsBlob } from "node:fs";
import { lstat } from "node:fs/promises";
import { extname, resolve } from "node:path";
import {
  headerBytes,
  maxUpload,
  prepareUpload,
  readHeader,
  readTable,
} from "@arcady/sdk/archive";

export class UserError extends Error {}

export async function inspect(cwd: string, zipPath = "world.zip") {
  const path = resolve(cwd, zipPath);
  if (
    extname(path).toLowerCase() !== ".zip" ||
    path.includes("\0") ||
    /^[\\/]{2}/.test(zipPath) ||
    (process.platform === "win32" &&
      (!/^[a-z]:/i.test(path) || path.slice(2).includes(":")))
  ) {
    throw new UserError("Choose a local ZIP file.");
  }
  const file = await lstat(path).catch(() => null);
  if (!file?.isFile() || file.nlink !== 1) {
    throw new UserError(
      "Cannot read the ZIP. Pass the absolute path to a regular file.",
    );
  }
  if (!file.size || file.size > maxUpload)
    throw new UserError("Use a nonempty ZIP up to 1 GB.");
  // The SDK unpacks into new blobs. Hash and upload the same immutable bytes.
  const body = await prepareUpload(await openAsBlob(path)).catch(() => {
    throw new UserError(
      "Invalid ZIP. Put world.js at the root beside its assets. Check paths, compression and size with arcady-pack.",
    );
  });
  const header = readHeader(await body.slice(0, headerBytes).arrayBuffer());
  if (!header) throw new UserError("Missing Arcady package header.");
  const codeStart = headerBytes + header.index;
  const table = readTable(
    await body.slice(headerBytes, codeStart).arrayBuffer(),
    codeStart + header.code,
    body.size,
  );
  const hash = createHash("sha256");
  for await (const chunk of body.stream()) hash.update(chunk);
  return {
    body,
    summary: {
      sha256: hash.digest("hex"),
      zipBytes: file.size,
      uploadBytes: body.size,
      codeBytes: header.code,
      assets: table.size,
    },
  };
}
