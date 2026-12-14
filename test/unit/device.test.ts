// The device mode contract for OpenCode 2.5.1 `/api/experimental/client-mcp` (Decision 0054): only the 13-tool safe
// remote allowlist may be exposed or called on a remote desktop browser, disallowed high-risk tools and local-path
// arguments fail closed with `DEVICE_TOOL_REFUSED`, and the schemas match the pinned `browse` 0.4.0 fixture.
import { describe, expect, test } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  assertDeviceToolAllowed,
  assertDeviceToolCall,
  assertNoDeviceLocalPath,
  browseToolDefinitions,
  DEVICE_ALLOWED_TOOLS,
  deviceToolDefinitions,
  isDeviceToolAllowed,
} from "../../src/provider/device.js"

/**
 * The high-risk tools device mode refuses remotely: arbitrary script execution, laptop file reads, raw network capture,
 * settings changes, WebMCP, recording, PDF export, emulation and demonstration.
 */
const REFUSED = ["execute", "eval", "upload", "network", "settings", "webmcp", "recording", "pdf", "emulate", "demonstrate"]

const root = fileURLToPath(new URL("../..", import.meta.url))
const live = JSON.parse(readFileSync(join(root, "test/fixtures/live-tools.json"), "utf8")) as {
  tools: { name: string; description: string; inputSchema: Record<string, unknown> }[]
}

describe("the tools and safe remote allowlist", () => {
  test("carry the server's own names, descriptions and input schemas", () => {
    expect(browseToolDefinitions.map((tool) => tool.name)).toEqual(live.tools.map((tool) => tool.name))
    for (const tool of browseToolDefinitions) {
      const recorded = live.tools.find((candidate) => candidate.name === tool.name)
      expect({ name: tool.name, description: tool.description, input: tool.inputSchema }).toEqual({
        name: recorded?.name,
        description: recorded?.description,
        input: recorded?.inputSchema,
      })
    }
  })

  test("deviceToolDefinitions returns only the 13 allowlisted safe remote tools for /api/experimental/client-mcp", () => {
    const tools = deviceToolDefinitions()
    expect(tools).toHaveLength(13)
    expect(tools.map((tool) => tool.name).sort()).toEqual([...DEVICE_ALLOWED_TOOLS].sort())
    expect(tools.some((tool) => tool.name === "status")).toBe(false)
    for (const refused of REFUSED) {
      expect(tools.some((tool) => tool.name === refused)).toBe(false)
      expect(isDeviceToolAllowed(refused)).toBe(false)
    }
    for (const allowed of DEVICE_ALLOWED_TOOLS) {
      expect(isDeviceToolAllowed(allowed)).toBe(true)
    }
  })

  test("refuses every disallowed remote tool (fail closed)", () => {
    for (const forbidden of [...REFUSED, "drag", "dialog", "console", "screenshot_diff", "status", "unknown_future_tool"]) {
      expect(() => assertDeviceToolAllowed(forbidden)).toThrow(/^DEVICE_TOOL_REFUSED: .*not permitted in device mode.* Next step: /)
      expect(() => assertDeviceToolCall(forbidden, {})).toThrow(/^DEVICE_TOOL_REFUSED: /)
    }
  })

  test("refuses a screenshot that would save a file on the person's computer (fail closed)", () => {
    expect(() => assertNoDeviceLocalPath("screenshot", { tab: 1, path: "/Users/joe/shot.png" })).toThrow(
      /^DEVICE_TOOL_REFUSED: Tool "screenshot" does not take "path" in device mode on a remote browser: .* Next step: Call screenshot without "path"/,
    )
    expect(() => assertDeviceToolCall("screenshot", { tab: 1, path: "" })).toThrow(/^DEVICE_TOOL_REFUSED: /)
    expect(() => assertDeviceToolCall("screenshot", { tab: 1, path: "shot.png" })).toThrow(/^DEVICE_TOOL_REFUSED: /)
    // Without the argument the call is permitted.
    expect(() => assertDeviceToolCall("screenshot", { tab: 1, path: undefined })).not.toThrow()
    expect(() => assertDeviceToolCall("screenshot", { tab: 1, path: null })).not.toThrow()
    expect(() => assertDeviceToolCall("navigate", { url: "https://example.test" })).not.toThrow()
  })
})
