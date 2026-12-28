#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.js";

const server = createServer({
  token: process.env.ARCADY_TOKEN?.trim(),
});
await server.connect(new StdioServerTransport());
