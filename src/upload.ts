import { z } from "zod";
import { UserError } from "./build.js";

const grantSchema = z.object({
  id: z.string().min(1),
  url: z.string().url(),
  headers: z.record(z.string(), z.string()),
});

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
  const post = async (step: "versions" | "complete", data: object) => {
    const res = await request(
      "https://arcady.app/api/dev/" +
        step +
        "/" +
        input.world +
        "/" +
        input.version,
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(30000),
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(data),
      },
    );
    if (res.status === 401)
      throw new UserError("Check the upload token in Developer Mode.");
    if (res.status === 403)
      throw new UserError("Check your Arcady Pass and enable Developer Mode.");
    if (res.status === 409)
      throw new UserError(
        "Check existing versions, pending uploads and available storage in the dashboard.",
      );
    if (!res.ok)
      throw new UserError(
        "Arcady " +
          step +
          " failed (HTTP " +
          res.status +
          "). Check the dashboard before retrying.",
      );
    return res;
  };
  const reservation = await post("versions", { bytes: body.size });
  const grant = grantSchema.parse(await reservation.json());
  const url = new URL(grant.url);
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    !url.hostname.endsWith(".r2.cloudflarestorage.com")
  )
    throw new UserError("Unexpected storage destination.");
  // R2 receives only the signed storage headers. Never forward the API token.
  const stored = await request(url, {
    method: "PUT",
    redirect: "error",
    headers: grant.headers,
    body,
    signal: AbortSignal.timeout(30 * 60 * 1000),
  });
  if (!stored.ok)
    throw new UserError(
      "Storage rejected the upload (HTTP " +
        stored.status +
        "). Check the dashboard before retrying.",
    );
  await post("complete", { id: grant.id });
  return {
    world: input.world,
    version: input.version,
    bytes: body.size,
    ride: "https://arcady.app/my-worlds",
  };
}
