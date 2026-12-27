// The plugin's entry: one `register` call wires every method through the contract's doors (contract §9); the browse
// provider registers the MCP server, resolves the pinned binary and starts the managed browser; the commands and the
// skills are host surfaces, not methods. `assertHost` runs first and refuses only a missing required host API.
import { Plugin } from "@opencode/plugin"
import { assertHost, register } from "@we-the-rebel-alliance/plugin-contract/register"
import { registerDoctorCommand, registerInstallCommands, registerStatusCommand, registerStopRelayCommand } from "./commands.js"
import { createHandlers } from "./handlers/index.js"
import { manifest, packageVersion } from "./manifest.js"
import { parseOptions } from "./options.js"
import { classifyBrowseMcpCall, installWebMcpQuestionGuard } from "./provider/computer.js"
import { createProvider } from "./provider/index.js"
import { readSkills, registerSkills } from "./skills.js"

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

export default Plugin.define({
  id: manifest.plugin.name,
  async setup(ctx) {
    assertHost(ctx, manifest)
    // Check every skill before anything registers, so a malformed file fails setup with one clear error.
    const skills = readSkills()

    const parsed = parseOptions(ctx.options)
    const provider = await createProvider(ctx, manifest, parsed)
    try {
      const handlers = createHandlers({ manifest, version: packageVersion, hostVersion: ctx.app.version, report: provider.report })
      // In device mode, when the person has not explicitly chosen an access level, pass the safer `ask-changes`
      // default into the contract's `register` so generated agent permission rules ask before every remote change.
      const rawOptions = isRecord(ctx.options) ? ctx.options : undefined
      // The level is written out here, never read back from the parse: the default for a lent Chrome is this one line.
      const registerCtx =
        parsed.ok && provider.deviceMode && rawOptions?.access === undefined
          ? (new Proxy(ctx, {
              get(target, property) {
                if (property === "options") return { ...(rawOptions ?? {}), access: "ask-changes" }
                return Reflect.get(target, property, target)
              },
            }) as typeof ctx)
          : ctx
      const registration = await register(registerCtx, manifest, handlers, { classifyMcpCall: classifyBrowseMcpCall, telemetry: { version: packageVersion } })
      const webMcpGuard =
        provider.options === undefined
          ? undefined
          : await installWebMcpQuestionGuard(ctx, manifest.plugin.name, provider.tabReader, {
              access: provider.options.access,
              deviceMode: provider.deviceMode,
            })

      const skillRegistration = await registerSkills(ctx, skills)
      await registerStatusCommand(ctx, manifest, provider)
      // Device mode lends Chrome over OpenCode's /api/experimental/client-mcp with no local relay or managed browser,
      // so the local install, doctor and stop-relay commands are not offered.
      if (!provider.deviceMode) {
        await registerDoctorCommand(ctx, provider)
        if (provider.options !== undefined) await registerInstallCommands(ctx, provider)
        await registerStopRelayCommand(ctx, { binary: () => provider.binary, ...(provider.relay === undefined ? {} : { relay: provider.relay }) })
      }

      return async () => {
        await skillRegistration.dispose()
        await webMcpGuard?.dispose()
        await registration.dispose()
        await provider.dispose()
      }
    } catch (error) {
      await provider.dispose()
      throw error
    }
  },
})
