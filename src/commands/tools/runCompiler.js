const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const {
  getWorkspaceName,
  getWorkspaceFolderPath,
} = require("../../core/workspaceManager");
const { events, ExtensionEvents } = require("../../util/events");
const { getDebugDirectory } = require("../../util/constants");
const { getToolchainDirectory } = require("../../util/toolchain");
const { getSelectedMMCUDevice } = require("../../core/deviceManager");
const {
  generateDiagnostics,
  clearDiagnostics,
} = require("../../providers/diagnosticsProvider");
const { getOutputChannel } = require("../../ui/outputChannel");

/** Resolve a toolchain binary name (adds .exe on Windows when present). */
function toolPath(binDir, name) {
  if (process.platform === "win32") {
    const withExe = path.join(binDir, `${name}.exe`);
    if (fs.existsSync(withExe)) return withExe;
  }
  const plain = path.join(binDir, name);
  if (fs.existsSync(plain)) return plain;
  if (process.platform === "win32") {
    const withExe = path.join(binDir, `${name}.exe`);
    if (fs.existsSync(withExe)) return withExe;
  }
  return plain;
}

/**
 * Spawn a process without a shell (faster and safe with spaces in paths).
 * @returns {Promise<{code: number, stdout: string, stderr: string}>}
 */
function runTool(command, args) {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    let child;
    try {
      child = spawn(command, args, {
        windowsHide: true,
        shell: false,
      });
    } catch (err) {
      finish({ code: -1, stdout, stderr: err.message });
      return;
    }

    child.stdout.on("data", (data) => {
      stdout += data.toString();
    });
    child.stderr.on("data", (data) => {
      stderr += data.toString();
    });
    child.on("error", (err) => {
      finish({ code: -1, stdout, stderr: stderr || err.message });
    });
    child.on("close", (code) => {
      finish({ code: code === null ? -1 : code, stdout, stderr });
    });
  });
}

function quoteArg(arg) {
  return /\s/.test(arg) ? `"${arg}"` : arg;
}

async function compile(editor = vscode.window.activeTextEditor) {
  if (!editor) {
    vscode.window.showErrorMessage("Open a source file to build.");
    return { success: false };
  }

  const workspacePath = getWorkspaceFolderPath();
  const workspaceName = getWorkspaceName();
  const doc = editor.document;
  const ext = path.extname(doc.fileName).toLowerCase();
  const isC = ext === ".c";

  const buildDir = getDebugDirectory();
  try {
    await fs.promises.mkdir(buildDir, { recursive: true });
  } catch (err) {
    vscode.window.showErrorMessage(
      `Failed to create build directory: ${err.message}`
    );
    return { success: false };
  }

  const toolchainBin = path.join(getToolchainDirectory(), "bin");
  const elfPath = path.join(buildDir, `${workspaceName}.elf`);
  const hexPath = path.join(buildDir, `${workspaceName}.hex`);
  const output = getOutputChannel();
  const device = getSelectedMMCUDevice();

  events.emit(ExtensionEvents.COMPILATION_STARTED);

  return await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `Building ${path.basename(doc.fileName)}...`,
      cancellable: false,
    },
    async () => {
      output.appendLine(
        `[Build] ${new Date().toLocaleTimeString()} ${doc.fileName}`
      );

      let compileResult;
      if (isC) {
        const config = vscode.workspace.getConfiguration("avr-utils");
        const optimization = config.get("build.optimization", "-Os");
        const extraFlags = config.get("build.extraFlags", ["-Wall"]) || [];
        const args = [
          "-x",
          "c",
          `-mmcu=${device}`,
          optimization,
          ...extraFlags,
          `-I${workspacePath}`,
          `-I${path.dirname(doc.fileName)}`,
          doc.fileName,
          "-o",
          elfPath,
        ];
        const gcc = toolPath(toolchainBin, "avr-gcc");
        output.appendLine(
          `${gcc} ${args.map(quoteArg).join(" ")}`
        );
        compileResult = await runTool(gcc, args);
      } else {
        const as = toolPath(toolchainBin, "avr-as");
        const args = [
          "-o",
          elfPath,
          `-I${workspacePath}`,
          `-I${path.dirname(doc.fileName)}`,
          doc.fileName,
        ];
        output.appendLine(`${as} ${args.map(quoteArg).join(" ")}`);
        compileResult = await runTool(as, args);
      }

      if (compileResult.code !== 0) {
        const combined = [compileResult.stdout, compileResult.stderr]
          .filter(Boolean)
          .join("\n")
          .trim();
        output.appendLine(combined || "Build failed with no output.");
        generateDiagnostics(combined);
        output.show(true);
        vscode.window.showErrorMessage(
          "Build failed. Check the Problems panel for details."
        );
        events.emit(ExtensionEvents.COMPILATION_FAILED);
        return { success: false, output: combined };
      }

      // Convert the ELF to an Intel HEX file.
      const objcopy = toolPath(toolchainBin, "avr-objcopy");
      const objcopyArgs = [
        "-O",
        "ihex",
        "-R",
        ".eeprom",
        "-R",
        ".fuse",
        "-R",
        ".lock",
        "-R",
        ".signature",
        "-R",
        ".user_signatures",
        elfPath,
        hexPath,
      ];
      output.appendLine(`${objcopy} ${objcopyArgs.map(quoteArg).join(" ")}`);
      const objcopyResult = await runTool(objcopy, objcopyArgs);
      if (objcopyResult.code !== 0) {
        const combined = [objcopyResult.stdout, objcopyResult.stderr]
          .filter(Boolean)
          .join("\n")
          .trim();
        output.appendLine(combined || "avr-objcopy failed with no output.");
        output.show(true);
        vscode.window.showErrorMessage(
          "Build failed while creating the HEX file. See the AVR Utils output."
        );
        events.emit(ExtensionEvents.COMPILATION_FAILED);
        return { success: false, output: combined };
      }

      clearDiagnostics();
      let sizeInfo = "";
      try {
        const stat = await fs.promises.stat(hexPath);
        sizeInfo = ` (${stat.size} bytes HEX)`;
      } catch (_) {
        // ignore
      }
      output.appendLine(`Build succeeded${sizeInfo}: ${hexPath}`);
      vscode.window.showInformationMessage(`Build completed${sizeInfo}`);
      events.emit(ExtensionEvents.COMPILATION_FINISHED);
      return { success: true, elfPath, hexPath };
    }
  );
}

module.exports = compile;
