/**
 * This file is for the extension's settings management.
 * It provides functions to set and get settings using the VSCode API.
 */

const vscode = require("vscode");

/** Immediate in-memory cache so writes are visible before the async config update finishes. */
const settingCache = new Map();

vscode.workspace.onDidChangeConfiguration((event) => {
  if (event.affectsConfiguration("avr-utils")) {
    // Drop cached overrides so external edits to settings.json win.
    settingCache.clear();
  }
});

/**
 * @param {string} key
 * @param {any} value
 */
function setSetting(key, value, global = false) {
  settingCache.set(key, value);
  const config = vscode.workspace.getConfiguration("avr-utils");
  const hasWorkspace = !!(
    vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length
  );
  const target = global
    ? vscode.ConfigurationTarget.Global
    : hasWorkspace
      ? vscode.ConfigurationTarget.WorkspaceFolder
      : vscode.ConfigurationTarget.Workspace;

  Promise.resolve(config.update(key, value, target)).catch((err) => {
    console.error(`Failed to update setting "${key}":`, err);
  });
}

/**
 * @param {string} key
 * @param {any} defaultValue
 */
function getSetting(key, defaultValue = undefined) {
  if (settingCache.has(key)) {
    return settingCache.get(key);
  }
  const config = vscode.workspace.getConfiguration("avr-utils");
  return config.get(key, defaultValue);
}

///////////////////////////
// Enum Of Keys to store //
///////////////////////////

class Setting {
  static TOOLCHAIN_DIRECTORY = "toolchain.path";

  static EXTENSION_ROOT_PATH = "extensionRootPath";
}

// Exports
module.exports = {
  setSetting,
  getSetting,
  Setting,
};
