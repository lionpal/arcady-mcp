import { z } from "zod";
import { UserError } from "./build.js";

import { uploadBuild, UploadError } from "./uploadBuild.js";

export const zipPath = z
  .string()
  .min(1)
  .optional()
  .describe(
    "Local ZIP path, absolute or relative to the server working directory. Defaults to ./world.zip.",
  );

export const uploadInput = z
  .object({
    zipPath,
    world: z.string().regex(/^[a-z0-9][a-z0-9-]{1,47}$/),
    version: z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,63}$/),
    sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .describe("Package digest returned by check_world"),
  })
  .strict();

const library = z.object({
  builds: z.array(
    z.tuple([z.string(), z.string(), z.number().int().positive()]),
  ),
});
export async function listBuilds(token: string, request: typeof fetch) {
  const res = await request("https://arcady.app/api/dev/versions", {
    method: "GET",
    redirect: "error",
    signal: AbortSignal.timeout(30000),
    headers: { Authorization: "Bearer " + token },
  });
  if (!res.ok)
    throw new UserError(
      "Could not list builds (HTTP " +
        res.status +
        "). Check your token and Developer Mode.",
    );
  const { builds } = library.parse(await res.json());
  return builds.map(([world, version, bytes]) => ({ world, version, bytes }));
}

export async function upload(
  input: z.infer<typeof uploadInput>,
  body: Blob,
  token: string,
  request: typeof fetch,
) {
  try {
    await uploadBuild(input.world, input.version, body, { token, request });
  } catch (error) {
    if (error instanceof UploadError) throw new UserError(error.message);
    throw error;
  }
  return {
    world: input.world,
    version: input.version,
    bytes: body.size,
    ride: "https://arcady.app/my-worlds",
  };
}
