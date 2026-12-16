const path = require("path");
const fs = require("fs");
const vscode = require("vscode");
const { events, ExtensionEvents } = require("../util/events");

// handling active workspace
/** @type {vscode.WorkspaceFolder} */
let activeWorkspace = null;

function getWorkspace() {
  return activeWorkspace;
}

function getWorkspaceName() {
  return getWorkspace().name;
}

function getWorkspaceFolderPath() {
  return getWorkspace().uri.fsPath;
}

let checkingWorkspace = false;
/** Helper function to ensure the caller only runs within a workspace */
function executedWithinWorkspace() {
  if (getWorkspace()) {
    return true;
  }
  const folders = vscode.workspace.workspaceFolders;
  if (folders && folders.length === 1) {
    events.emit(ExtensionEvents.WORKSPACE_READY, folders[0]);
    return !!getWorkspace();
  }
  if (folders && folders.length > 1 && !checkingWorkspace) {
    checkingWorkspace = true;
    processWorkspaceChange().finally(() => {
      checkingWorkspace = false;
    });
    return false;
  }
  vscode.window.showErrorMessage("Please open a workspace folder first.");
  return false;
}

async function selectWorkspace() {
  return await vscode.window.showWorkspaceFolderPick({
    placeHolder: "Select preferred workspace",
  });
}

async function processWorkspaceChange() {
  const folders = vscode.workspace.workspaceFolders;
  // Unload if no more folders
  if (!folders || folders.length === 0) {
    activeWorkspace = null;
    events.emit(ExtensionEvents.WORKSPACE_UNLOADED);
    return false;
  }
  // select first folder in workspace if any is left
  if (!activeWorkspace && folders.length == 1) {
    activeWorkspace = folders[0];
    events.emit(ExtensionEvents.WORKSPACE_READY, activeWorkspace);
    return true;
  }
  if (!activeWorkspace || !folders.some((f) => f.uri.fsPath === activeWorkspace.uri.fsPath)) {
    const wsp = await selectWorkspace();
    if (wsp) {
      events.emit(ExtensionEvents.WORKSPACE_READY, wsp);
      return true;
    }
  }
  return false;
}

////////////////////////////////////////////
// Listeners ///////////////////////////////
////////////////////////////////////////////

vscode.workspace.onDidChangeWorkspaceFolders(() => {
  events.emit(ExtensionEvents.WORKSPACE_CHANGED);
  processWorkspaceChange();
});

events.on(ExtensionEvents.WORKSPACE_READY, (_activeWorkspace) => {
  activeWorkspace = _activeWorkspace;
  if (!activeWorkspace) return;

  try {
    const pathtovscode = path.join(getWorkspaceFolderPath(), ".vscode");
    if (!fs.existsSync(pathtovscode)) {
      fs.mkdirSync(pathtovscode, { recursive: true });
    }
  } catch (err) {
    console.error("Failed to create .vscode directory:", err);
  }
});

events.on(ExtensionEvents.WORKSPACE_CHANGED, () => {
  processWorkspaceChange();
});

module.exports = {
  getWorkspace,
  getWorkspaceName,
  getWorkspaceFolderPath,
  executedWithinWorkspace,
  selectWorkspace,
  processWorkspaceChange,
};
