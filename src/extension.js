const vscode = require("vscode");
const path = require("path");
const { events, ExtensionEvents } = require("./util/events");

// Set the extension root path first so all services can resolve storage files.
const storageService = require("./services/storageService");
storageService.setSetting(
  storageService.Setting.EXTENSION_ROOT_PATH,
  path.dirname(__filename),
  true
);

// Register commands and providers (they subscribe to lifecycle events below).
require("./registerCommands");
require("./registerProviders");
require("./core/contextManager");
require("./core/workspaceManager");
require("./core/deviceManager");
require("./ui/statusBar");
require("./commands/device/select");

function setContextActive(editor) {
  const contextActive = !!(
    editor &&
    (editor.document.languageId === "avr-c" ||
      editor.document.languageId === "asm")
  );
  vscode.commands.executeCommand(
    "setContext",
    "avr-utils.contextActive",
    contextActive
  );
  events.emit(ExtensionEvents.IS_AVRC_CONTEXT, contextActive);
}

/**
 * @param {vscode.ExtensionContext} context
 */
function activate(context) {
  events.emit(ExtensionEvents.EXTENSION_CONTEXT, context);
  events.emit(ExtensionEvents.EXTENSION_ACTIVATED);

  setContextActive(vscode.window.activeTextEditor);
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      setContextActive(editor);
    })
  );

  console.log('"avr-utils" is now active!');
}

function deactivate() {
  events.emit(ExtensionEvents.EXTENSION_DEACTIVATED);
  vscode.commands.executeCommand(
    "setContext",
    "avr-utils.contextActive",
    false
  );
}

module.exports = {
  activate,
  deactivate,
};
