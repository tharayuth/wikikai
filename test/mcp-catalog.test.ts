import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../src/mcp/server.js";
import type { ToolHandlers } from "../src/mcp/handlers.js";

// The tools/list response is what every MCP client loads, usually once per
// session, so its size is a cost paid over and over. These tests keep it from
// quietly growing back.

async function listTools() {
  const handlers = new Proxy({}, { get: () => async () => ({}) }) as ToolHandlers;
  const server = createMcpServer(handlers);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "catalog-test", version: "0" });
  await client.connect(b);
  const { tools } = await client.listTools();
  await client.close();
  return tools;
}

describe("MCP tool catalog", () => {
  it("stays within its size budget", async () => {
    const size = JSON.stringify(await listTools()).length;
    // ≈ 4 characters per token. Raising the budget needs a reason: every
    // client pays for it at the start of every session. It rose from 40,000 for
    // `module` and `column` on the task tools, from 41,000 for the four note tools,
    // from 44,000 for the two project tools, from 45,000 for the two file tools and
    // `project` and `folder` on uploads, from 47,000 for board instructions, from
    // 48,000 for task comments, and from 49,000 for the three app tools: by then every description held only what an agent
    // needs to call the tool correctly.
    expect(size, `catalog is ${size} chars`).toBeLessThan(52_500);
  });

  it("gives every tool a description", async () => {
    for (const t of await listTools()) {
      expect(t.description?.length, t.name).toBeGreaterThan(20);
    }
  });

  it("sends real line breaks, not escaped ones", async () => {
    for (const t of await listTools()) {
      expect(t.description, t.name).not.toContain("\\n");
    }
  });

  it("exposes the note tools, with no way to delete for good", async () => {
    const names = (await listTools()).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["add_note", "list_notes", "get_note", "edit_note"]));
    expect(names).not.toContain("delete_note");
  });

  it("exposes the task tools, with no way to delete", async () => {
    const names = (await listTools()).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["add_task", "list_tasks", "get_task", "edit_task", "add_task_comment", "edit_board_instructions"]));
    expect(names).not.toContain("delete_task");
    expect(names).not.toContain("delete_task_comment");
  });

  it("exposes the file tools, with no way to delete", async () => {
    const names = (await listTools()).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["list_files", "edit_file"]));
    expect(names).not.toContain("delete_file");
  });

  it("exposes the app tools, with no way to delete", async () => {
    const names = (await listTools()).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["add_app", "read_app", "edit_app"]));
    expect(names).not.toContain("delete_app");
  });

  it("does not expose internal-only fields", async () => {
    const tools = await listTools();
    for (const name of ["add_image", "add_file"]) {
      const schema = tools.find((t) => t.name === name)!.inputSchema;
      const fields = Object.keys(schema.properties ?? {});
      expect(fields, name).not.toContain("data_base64");
      expect(fields, name).not.toContain("filename");
      expect(schema.required, name).toContain("path");
    }
  });
});
