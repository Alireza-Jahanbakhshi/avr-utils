const { cProvider, asmProvider } = require("./providers/completionsProvider");
const { includeDirProvider } = require("./providers/documentLinkProvider");
const { definitions } = require("./providers/definitionProvider");
const { diagnosticsCollection } = require("./providers/diagnosticsProvider");
const { events, ExtensionEvents } = require("./util/events");
const { getExtensionContext } = require("./core/contextManager");

/** @param {import("vscode").ExtensionContext} context */
function register(context) {
  const disposables = [
    cProvider,
    asmProvider,
    includeDirProvider,
    definitions,
    diagnosticsCollection,
  ];
  context.subscriptions.push(...disposables);
}

events.on(ExtensionEvents.EXTENSION_CONTEXT, (ctx) => {
  register(ctx);
});
