# Releasing Arcady MCP

Run npm test and inspect npm pack --dry-run. Commit and push the version. Publish with npm publish --access public before updating the site or announcing the release.

Confirm npm view @arcady/mcp@latest version matches package.json. In an empty directory start npx --yes --ignore-scripts @arcady/mcp@latest and check initialize, tools/list and check_world against a built ZIP. The installer in the guide and README always uses the npm name. GitHub is for source and release notes.
