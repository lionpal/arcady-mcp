# Arcady MCP

Build a game you can play on your exercise bike. Your coding assistant can look up the [Arcady SDK](https://www.npmjs.com/package/@arcady/sdk), check the world you built and upload a private version to [My Worlds](https://arcady.app/my-worlds).

Try asking it this in a [Slingshot](https://github.com/lionpal/slingshot) checkout.

> Make the cargo tug easier to follow. Look up how effort bands work in the SDK, then widen the band and update the tests. Run npm run check and check_world. Tell me how big the build is and wait for me to approve an upload as slingshot 1.0.1.

## Connect your editor

Install Node.js 22 or later. Add this entry to your MCP client's local configuration. For VS Code, use `servers` as the top-level key in `.vscode/mcp.json` and add `"type": "stdio"` to the entry.

```json
{
  "mcpServers": {
    "arcady": {
      "command": "npx",
      "args": ["--yes", "--ignore-scripts", "@arcady/mcp@latest"],
      "env": {
        "ARCADY_TOKEN": "your-upload-token"
      }
    }
  }
}
```

One setup works for all your worlds. Your assistant can pass a local ZIP path to the checker, simulator and uploader. The default is `./world.zip`.

**To list and upload builds**, turn on Developer Mode in the [dashboard](https://arcady.app/develop/dashboard), accept the private upload rules and create an upload token. Use your client's secret settings to pass it to the server as `ARCADY_TOKEN`. Restart the server after changing the environment. Keep the token out of chat, source control and shared settings.

For example, [VS Code can prompt for it](https://code.visualstudio.com/docs/agents/reference/mcp-configuration). Add this property alongside `servers` and set `ARCADY_TOKEN` to `"${input:arcadyToken}"` inside the server's `env` object.

```json
{
  "inputs": [
    {
      "id": "arcadyToken",
      "type": "promptString",
      "description": "Arcady upload token",
      "password": true
    }
  ]
}
```

This token lets you list your builds and upload new ones. Revoke it in the dashboard if it leaks.

250 MB free for everyone. You can keep multiple versions of each game. To replace a version at the storage limit, use the [dashboard](https://arcady.app/develop/dashboard).

## Tools

| Tool           | What it does                                                                                                                                        |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sdk_guide`    | Lists headings from the bundled SDK README. Pass an exact heading as `section` to read the examples.                                                |
| `check_world`  | Checks `zipPath` with the same SDK packager used by the CLI. Returns code size, ZIP size, asset count, storage bytes and the SHA-256 of the upload. |
| `simulate_ride` | Runs a local ZIP for up to 30 seconds in a sandboxed browser. Returns ride metrics and up to three screenshots. |
| `list_builds`  | Lists your ready builds by world ID, version and size. Requires a token.                                                                            |
| `upload_world` | Takes the same optional `zipPath`, `world`, `version` and the `sha256` returned by the check. Available only when configured with a token.          |

Set `revisit: true` to open a second browser with the first ride's checkpoint. To test an upgrade, give `previousZipPath` instead. Only durable progress crosses builds. Choose one screenshot time for paired rides. Use `requireFinish` to fail if the last ride never ends, or `failAsset` to simulate a missing model.

> Run simulate_ride twice with the same trace, once at 10 fps and once at 60. Compare scores and checkpoints. Use 12 seconds and this trace: [{"at":0,"effort":0.6},{"at":4,"effort":1.1},{"at":7,"effort":0.5}].

For local work you can omit the entire `env` block. Only `simulate_ride` runs game code. It needs Chrome, Edge or Playwright Chromium. Use `check_world` to inspect an unfamiliar ZIP first.

> Run simulate_ride on world.zip with rider "stop", layout "tablet", seconds 8 and captureAt [1, 4, 7]. Compare the three frames. Does the ship slow down and then recover?

For a complete ride, run `npx arcady-test world.zip --seconds 900 --require-finish` in a project with the SDK installed.

Keep tool approval enabled for `upload_world`. Each upload adds an immutable private version. If you rebuild, run the check again. The server verifies the exact bytes before requesting storage. The Arcady token goes only to Arcady. Storage receives a separate signed request.

The upload token can't download, delete or replace versions. Check your library in My Worlds after an interrupted upload. Retry the same file and version to resume an interrupted upload. Reservations expire after two hours of inactivity.

## Try it with Slingshot

```sh
git clone https://github.com/lionpal/slingshot.git
cd slingshot
npm ci
npm run check
```

Ask your assistant to run `check_world`. Run `list_builds` to choose an unused version, approve the upload, then open **My Worlds → Ride** in your browser. Move the effort slider to fly without a bike. The [developer guide](https://arcady.app/develop) shows the controls, packaging rules and how to build your own world.

## Work on the server

```sh
npm ci
npm test
npm pack
```

Tests exercise a real stdio client and simulate the upload API and storage. They require no account. To use a local build, set the command to `node` and pass the absolute path to `dist/index.js` as its only argument.

[MIT license](LICENSE).
