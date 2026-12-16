const vscode = require("vscode");
const path = require("path");
const {
  getWorkspaceName,
  getWorkspaceFolderPath,
  executedWithinWorkspace,
} = require("../../core/workspaceManager");
const {
  resetIncludeDirectory,
} = require("../../providers/documentLinkProvider");
const { getSelectedMMCUDevice } = require("../../core/deviceManager");
const {
  testToolchainExistence,
  manuallyLocateOrDownloadToolchain,
} = require("../../util/toolchain");
const runCompiler = require("../tools/runCompiler");

async function compileProject(editorArg) {
  if (!executedWithinWorkspace()) return { success: false };

  const editor = editorArg || vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showErrorMessage("Open a source file to build.");
    return { success: false };
  }

  const ext = path.extname(editor.document.fileName).toLowerCase();
  if (ext === ".h") {
    vscode.window.showWarningMessage(
      "Header files cannot be built directly. Open a .c or .asm file instead."
    );
    return { success: false };
  }

  await vscode.workspace.saveAll();

  if (!testToolchainExistence().success) {
    await manuallyLocateOrDownloadToolchain();
    resetIncludeDirectory();
    return { success: false };
  }

  if (!getSelectedMMCUDevice() && ext === ".c") {
    const action = await vscode.window.showErrorMessage(
      "No AVR device selected. Select a device to build for.",
      "Select Device"
    );
    if (action === "Select Device") {
      await vscode.commands.executeCommand("avr-utils.selectDevice");
    }
    if (!getSelectedMMCUDevice()) return { success: false };
  }

  return await runCompiler(editor);
}

module.exports = compileProject;
