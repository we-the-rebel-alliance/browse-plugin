import { Plugin } from "@opencode/plugin/tui"
import { shortReason } from "./redact.js"
import { createSignal } from "solid-js"
import { errorText, SERVER_NAME } from "./constants.js"
import { formatReport, ReportRpc, type Report } from "./report.js"

const TUI_ID = "browse.tui"
const TITLE = "Browse status"
const KEYS = "r refresh · esc close"

type Context = Plugin.Context

/** The view's text: the /browse-status report without its heading, which the dialog title carries, and the keys. */
export function viewMessage(result: { readonly status: Report } | { readonly error: unknown }) {
  return `${reportOf(result)}\n\n${KEYS}`
}

function reportOf(result: { readonly status: Report } | { readonly error: unknown }) {
  if ("status" in result) return formatReport(result.status).split("\n").slice(1).join("\n")
  const { error } = result
  const type = typeof error === "object" && error !== null && "type" in error ? error.type : undefined
  // The server part could not read the status; it says why and what to do.
  if (type === "unavailable") {
    const { message, data } = error as { message?: unknown; data?: { nextStep?: unknown } }
    if (typeof message === "string" && typeof data?.nextStep === "string") return `${message} Next step: ${data.nextStep}`
  }
  // No server part answers: the plugin did not start there, and the host's plugin list says why.
  if (type === "rpc.unavailable" || type === "rpc.method_not_found") {
    return errorText("STATUS_UNAVAILABLE", "The Browse plugin is not running on this OpenCode server.", "Run /plugins to see why it did not start.")
  }
  // The host's text, cut as status cuts a failure's reason: one line, redacted, at most 160 characters.
  const reason = shortReason(typeof error === "object" && error !== null && "message" in error ? String(error.message) : String(error))
  return errorText("STATUS_UNAVAILABLE", `Could not read Browse's status${reason ? ` (${reason})` : ""}.`, "Restart OpenCode, then run /browse again.")
}

/** The members of the TUI context the view uses. */
interface ViewContext {
  readonly location: Context["location"]
  readonly client: Pick<Context["client"], "rpc">
  readonly data: Pick<Context["data"], "on">
  readonly ui: { readonly dialog: Pick<Context["ui"]["dialog"], "alert" | "set" | "clear"> }
  readonly keymap: Pick<Context["keymap"], "layer">
}

export function setupView(context: ViewContext) {
  let open: number | undefined
  let latest = 0
  /** The event listeners, held only while the view is open. */
  let stops: (() => void)[] = []
  const unsubscribe = () => {
    for (const stop of stops.splice(0)) stop()
  }
  const subscribe = () => {
    if (stops.length) return
    stops = [
      context.data.on("mcp.status.changed", (event) => {
        if (event.data.server === SERVER_NAME) refresh()
      }),
      // Status events can be missed while the TUI is reconnecting.
      context.data.on("server.connected", refresh),
      context.data.on("agent.updated", refresh),
    ]
  }
  // The refresh key is live only while the view is open, so `r` never reaches it from anywhere else.
  const [shown, setShown] = createSignal(false)
  /** Opens the view; with `refresh`, redraws it only while it is open. A new dialog replaces the shown one. */
  const show = async (refresh: boolean) => {
    if (refresh && open === undefined) return
    const request = ++latest
    const location = context.location
    const result = await context.client
      .rpc(ReportRpc)
      .report({}, location ? { location } : {})
      // The host validates the output against the contract's schema before it answers.
      .then((status) => ({ status: status as Report }), (error: unknown) => ({ error }))
    // The newest request wins, and a refresh never reopens a view the user closed meanwhile.
    if (request !== latest || (refresh && open === undefined)) return
    open = request
    setShown(true)
    subscribe()
    // The alert closes on Esc; replacing it with a newer one closes it too.
    void context.ui.dialog.alert({ title: TITLE, message: viewMessage(result) }).then(() => {
      if (open !== request) return
      open = undefined
      setShown(false)
      unsubscribe()
    })
    // Showing resets the size; the rule list in the agent fix reads better wide.
    context.ui.dialog.set({ size: "large" })
  }
  const refresh = () => void show(true)

  // Called from setup itself, because keymap layers need the host's reactive owner. Global, because the palette
  // and slash completion list only the commands reachable from their own input mode.
  context.keymap.layer(() => ({
    mode: "global",
    commands: [
      {
        id: "browse.status",
        title: "Browse: Status",
        description: "The mode, binary, relay, extension, tools and the next step for Browse",
        group: "Browse",
        palette: true,
        slash: { name: "browse" },
        run: () => show(false),
      },
      { id: "browse.status.refresh", title: "Refresh Browse status", group: "Browse", bind: "r", enabled: shown, run: refresh },
    ],
  }))
  return () => {
    unsubscribe()
    if (open === undefined) return
    open = undefined
    setShown(false)
    context.ui.dialog.clear()
  }
}

export default Plugin.define({ id: TUI_ID, setup: setupView })
