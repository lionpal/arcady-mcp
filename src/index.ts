#!/usr/bin/env node
import { resolve } from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.js";

const server = createServer({
  project: resolve(process.env.ARCADY_PROJECT || "."),
  token: process.env.ARCADY_TOKEN?.trim(),
});
await server.connect(new StdioServerTransport());
