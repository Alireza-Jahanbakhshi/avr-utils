const vscode = require("vscode");
const compileProject = require("./commands/build/compile");
const getToolchain = require("./commands/tools/getToolchain");
const createProject = require("./commands/project/create");
const openMicrochipStudioProject = require("./commands/project/open");
const { uploadToMicrocontroller } = require("./commands/build/upload");
const { openSerialMonitor } = require("./commands/device/serialMonitor");
const { selectDevice } = require("./commands/device/select");
const { events, ExtensionEvents } = require("./util/events");
const { getExtensionContext } = require("./core/contextManager");

let registered = false;

function registerCommands() {
  if (registered) return;
  registered = true;

  const disposables = [
    vscode.commands.registerCommand("avr-utils.compileProject", (editor) =>
      compileProject(editor && editor.document ? editor : undefined)
    ),
    vscode.commands.registerCommand("avr-utils.getToolchain", getToolchain),
    vscode.commands.registerCommand("avr-utils.createProject", createProject),
    vscode.commands.registerCommand("avr-utils.selectDevice", selectDevice),
    vscode.commands.registerCommand(
      "avr-utils.openMicrochipStudioProject",
      openMicrochipStudioProject
    ),
    vscode.commands.registerCommand(
      "avr-utils.uploadToMicrocontroller",
      () => uploadToMicrocontroller()
    ),
    vscode.commands.registerCommand(
      "avr-utils.uploadToMicrocontroller.alt",
      () => uploadToMicrocontroller(true)
    ),
    vscode.commands.registerCommand(
      "avr-utils.openSerialMonitor",
      openSerialMonitor
    ),
  ];

  const context = getExtensionContext();
  if (context) {
    context.subscriptions.push(...disposables);
  }
}

events.on(ExtensionEvents.EXTENSION_ACTIVATED, registerCommands);
