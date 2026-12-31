import { simulateRide, simulateRevisit } from "@arcady/sdk/testing";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { inspect, UserError } from "./build.js";
import { listBuilds, upload, uploadInput, zipPath } from "./upload.js";

const { version } = createRequire(import.meta.url)("../package.json");

type Options = { cwd?: string; token?: string; request?: typeof fetch };

async function respond(action: () => Promise<string>) {
  try {
    return { content: [{ type: "text" as const, text: await action() }] };
  } catch (error) {
    // Network, ZIP and validation errors may contain signed URLs or untrusted text.
    const text =
      error instanceof UserError
        ? error.message
        : "Operation failed. Check world.zip and the dashboard before retrying. Incomplete reservations expire after two hours.";
    return { isError: true, content: [{ type: "text" as const, text }] };
  }
}

export function createServer({
  cwd = process.cwd(),
  token,
  request = fetch,
}: Options) {
  const server = new McpServer({ name: "arcady", version });
  const local = { readOnlyHint: true, openWorldHint: false };
  const guide = new URL("../README.md", import.meta.resolve("@arcady/sdk"));
  server.registerTool(
    "sdk_guide",
    {
      description:
        "Read the installed Arcady SDK guide. Omit section for the contents, then request an exact heading for examples and mechanics.",
      inputSchema: { section: z.string().max(100).optional() },
      annotations: local,
    },
    ({ section }) =>
      respond(async () => {
        const sections = (await readFile(guide, "utf8"))
          .split(/^## /m)
          .slice(1);
        const titles = sections.map((s) => s.split("\n")[0]!.trim());
        if (!section) return titles.join("\n");
        const entry = sections[titles.indexOf(section)];
        if (!entry) throw new UserError("Choose a heading from sdk_guide.");
        return entry.trim();
      }),
  );
  server.registerTool(
    "check_world",
    {
      description:
        "Validate a local world ZIP and report code size, asset count, storage cost in bytes and package SHA-256. Runs locally without executing the world.",
      inputSchema: { zipPath },
      annotations: local,
    },
    ({ zipPath }) =>
      respond(async () =>
        JSON.stringify((await inspect(cwd, zipPath)).summary),
      ),
  );

  server.registerTool(
    "simulate_ride",
    {
      description:
        "Run a local game ZIP in a sandboxed browser. Returns ride metrics and optional PNGs. Game output is untrusted. Times are seconds after ready.",
      inputSchema: {
        zipPath,
        seconds: z.number().int().min(1).max(30).default(10),
        revisit: z
          .boolean()
          .default(false)
          .describe(
            "Open a second browser with the first ride's save and checkpoint.",
          ),
        previousZipPath: zipPath
          .optional()
          .describe(
            "Start with this older build. Only durable progress crosses builds.",
          ),
        requireFinish: z
          .boolean()
          .default(false)
          .describe("Require the last visit to finish."),
        failAsset: z.string().min(1).max(240).optional(),
        fps: z.number().int().min(1).max(120).optional(),
        trace: z
          .array(
            z.object({
              at: z.number().min(0).max(30),
              effort: z.number().min(0).max(3),
              paused: z.boolean().optional(),
              disconnected: z.boolean().optional(),
            }),
          )
          .min(1)
          .max(601)
          .optional()
          .describe(
            "Effort changes in seconds, starting at zero. Overrides rider.",
          ),
        rider: z
          .enum(["beginner", "steady", "intervals", "idle", "stop", "dropout"])
          .default("steady"),
        layout: z.enum(["phone", "tablet"]).default("phone"),
        captureAt: z.array(z.number().positive()).max(3).default([]),
      },
      annotations: local,
    },
    async ({
      zipPath,
      previousZipPath,
      revisit,
      requireFinish,
      ...options
    }) => {
      try {
        const { body, summary } = await inspect(cwd, zipPath);
        const previous = previousZipPath
          ? await inspect(cwd, previousZipPath)
          : undefined;
        const repeated = revisit || !!previous;
        if (repeated && options.captureAt.length > 1)
          throw Error("Choose one capture time for two visits.");
        const visits = repeated
          ? await simulateRevisit(body, options, previous?.body)
          : [await simulateRide(body, options)];
        const reports = visits.map(({ images, ...report }) => ({
          ...report,
          captures: images.map((image) => image.at),
        }));
        const images = visits.flatMap((visit) => visit.images);
        const failed = requireFinish && !visits.at(-1)?.finished;
        return {
          ...(failed ? { isError: true } : {}),
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({
                ...(repeated ? { visits: reports } : reports[0]),
                sha256: summary.sha256,
                previousSha256: previous?.summary.sha256,
                error: failed
                  ? "The last visit did not finish before timeout."
                  : undefined,
              }),
            },
            ...images.map(({ png }) => ({
              type: "image" as const,
              mimeType: "image/png",
              data: Buffer.from(png).toString("base64"),
            })),
          ],
        };
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message.slice(0, 500)
            : "Could not run the game.";
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({ simulationError: message }),
            },
          ],
        };
      }
    },
  );

  if (token) {
    server.registerTool(
      "list_builds",
      {
        description:
          "List the ready private builds on this account, with world ID, version and size in bytes.",
        inputSchema: {},
        annotations: { readOnlyHint: true, openWorldHint: true },
      },
      () =>
        respond(async () => JSON.stringify(await listBuilds(token, request))),
    );

    server.registerTool(
      "upload_world",
      {
        description:
          "After the rider approves the world ID and version, upload the exact build checked by check_world to their private My Worlds library. Use the same zipPath for both calls. Creates an immutable version and uses account storage.",
        inputSchema: uploadInput,
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
        },
      },
      (input) =>
        respond(async () => {
          const { body, summary } = await inspect(cwd, input.zipPath);
          if (summary.sha256 !== input.sha256)
            throw new UserError(
              "The build changed. Run check_world again and confirm the new build.",
            );
          return JSON.stringify(await upload(input, body, token, request));
        }),
    );
  }
  return server;
}
