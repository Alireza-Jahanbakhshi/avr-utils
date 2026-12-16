const vscode = require("vscode");
const path = require("path");
const fs = require("fs");
const { getToolchainDirectory } = require("../../util/toolchain");
const {
  executedWithinWorkspace,
  getWorkspaceFolderPath,
  getWorkspaceName,
} = require("../../core/workspaceManager");
const {
  loadProjectConfig,
  saveOrUpdateProjectConfig,
} = require("../../util/fileSystem");
const {
  getDebugDirectory,
  fullMMCUDeviceList,
  previousPINDefinitions,
} = require("../../util/constants");
const { listSerialPorts } = require("../../util/serialPorts");
const { resetIncludeDirectory } = require("../../providers/documentLinkProvider");
const { events, ExtensionEvents } = require("../../util/events");
const getAvrdude = require("../tools/getAvrdude");
const runAvrdude = require("../tools/runAvrdude");
const { getOutputChannel } = require("../../ui/outputChannel");

/**
 * Find the actual MCU from avrdude's signature output, e.g.
 * `Device signature = 1E 95 0F (ATmega328P, ATA6614Q, LGT8F328P)`
 * @param {string} text
 * @returns {{ mcu: string, label: string } | null}
 */
function detectMcuFromSignature(text) {
  const sigMatch =
    /Device signature\s*=\s*[^(\r\n]*\(([^)]+)\)/i.exec(text || "");
  if (!sigMatch) return null;
  const known = new Set(fullMMCUDeviceList());
  const candidates = sigMatch[1]
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  for (const candidate of candidates) {
    const normalized = candidate.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (known.has(normalized)) {
      return { mcu: normalized, label: candidate };
    }
  }
  return null;
}

function summarizeUploadError(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const errorLine =
    lines.find(
      (line) => /^Error:/i.test(line) || /expected signature/i.test(line)
    ) || lines[0];
  return (errorLine || "avrdude failed")
    .replace(/^Error:\s*/i, "")
    .slice(0, 240);
}

/**
 * @param {any} projectConfig
 * @param {string} hexFilePath
 */
async function uploadWithSavedSettings(projectConfig, hexFilePath) {
  if (!projectConfig.uploadSettings) return false;
  let programmer = projectConfig.uploadSettings.programmer;
  let port = projectConfig.uploadSettings.port;

  // If programmer is missing, cannot proceed
  if (!programmer) return false;

  // If programmer requires port and port is missing, cannot proceed
  if (programmer !== "usbasp" && !port) return false;

  await doUpload(hexFilePath, projectConfig);
  return true;
}

/**
 * @param {any} projectConfig
 * @param {string} hexFilePath
 */
async function promptAndSaveUploadSettings(projectConfig, hexFilePath) {
  let programmer = await getProgrammer(
    projectConfig.uploadSettings
      ? projectConfig.uploadSettings.programmer
      : null
  );
  if (!programmer) return;

  let port = undefined;
  if (programmer !== "usbasp") {
    port = await getPort(
      projectConfig.uploadSettings ? projectConfig.uploadSettings.port : null
    );
    if (!port) return;
  }

  projectConfig = saveOrUpdateProjectConfig({
    uploadSettings: {
      programmer,
      ...(port && { port }),
    },
  });

  await doUpload(hexFilePath, projectConfig);
}

async function uploadToMicrocontroller(withPrompt = false) {
  try {
    if (!executedWithinWorkspace()) return;

    const buildResult = await vscode.commands.executeCommand(
      "avr-utils.compileProject"
    );
    if (buildResult && buildResult.success === false) {
      return;
    }

    const projectName = getWorkspaceName();
    const hexFilePath = path.join(getDebugDirectory(), `${projectName}.hex`);

    if (!fs.existsSync(hexFilePath)) {
      vscode.window.showErrorMessage(
        `Compiled hex file not found at ${hexFilePath}. Please compile the project first.`
      );
      return;
    }

    let projectConfig = loadProjectConfig();

    while (!projectConfig.mcu) {
      const option = await vscode.window.showWarningMessage(
        "No microcontroller selected. Please select a microcontroller to continue.",
        "Select",
        "Cancel"
      );
      if (option === "Cancel" || !option) return;
      await vscode.commands.executeCommand("avr-utils.selectDevice");
      projectConfig = loadProjectConfig();
    }

    if (withPrompt) {
      await promptAndSaveUploadSettings(projectConfig, hexFilePath);
      return;
    }
    // Try immediate upload with saved settings
    const didUpload = await uploadWithSavedSettings(projectConfig, hexFilePath);
    if (!didUpload) {
      // Prompt user for settings, save, and upload
      await promptAndSaveUploadSettings(projectConfig, hexFilePath);
    }
  } catch (error) {
    vscode.window.showErrorMessage(`Error: ${error.message}`);
    console.error("Unexpected error:", error);
  }
}

function findBundledAvrdude() {
  const binDir = path.join(getToolchainDirectory(), "bin");
  const names =
    process.platform === "win32" ? ["avrdude.exe", "avrdude"] : ["avrdude"];
  for (const name of names) {
    const candidate = path.join(binDir, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

async function resolveAvrdude() {
  let avrdudePath = findBundledAvrdude();
  if (avrdudePath) {
    return { avrdudePath, useSystemAvrdude: false };
  }

  const action = await vscode.window.showWarningMessage(
    "avrdude was not found in the AVR toolchain.",
    "Download avrdude",
    "Use system avrdude",
    "Cancel"
  );

  if (action === "Download avrdude") {
    await getAvrdude();
    avrdudePath = findBundledAvrdude();
    if (avrdudePath) {
      return { avrdudePath, useSystemAvrdude: false };
    }
    const useSystem = await vscode.window.showErrorMessage(
      "avrdude installation failed or the binary could not be located.",
      "Use system avrdude"
    );
    if (useSystem === "Use system avrdude") {
      return { avrdudePath: "avrdude", useSystemAvrdude: true };
    }
    return null;
  }
  if (action === "Use system avrdude") {
    return { avrdudePath: "avrdude", useSystemAvrdude: true };
  }
  return null;
}

/**
 * @param {string} hexFilePath
 * @param {any} savedSettings
 * @param {boolean} [allowMcuSwitch=true]
 */
async function doUpload(hexFilePath, savedSettings, allowMcuSwitch = true) {
  let { programmer } = savedSettings.uploadSettings;
  let port = savedSettings.uploadSettings.port;
  const output = getOutputChannel();
  try {
    const resolved = await resolveAvrdude();
    if (!resolved) return;
    const { avrdudePath, useSystemAvrdude } = resolved;

    let args = ["-c", programmer, "-p", savedSettings.mcu];
    if (programmer !== "usbasp" && port) {
      args.push("-P", port);
    }

    const fuseSettings = savedSettings.uploadSettings.fuse || {};
    const defaultFuses =
      programmer === "usbasp" && savedSettings.mcu === "atmega16"
        ? {
            lfuse: "0xE4",
            hfuse: "0x99",
          }
        : {};
    const fuses = {
      ...defaultFuses,
      ...(savedSettings.uploadSettings.fuse ||
        fuseSettings[savedSettings.mcu] ||
        {}),
    };

    if (fuses.lfuse) args.push("-U", `lfuse:w:${fuses.lfuse}:m`);
    if (fuses.hfuse) args.push("-U", `hfuse:w:${fuses.hfuse}:m`);
    if (fuses.efuse) args.push("-U", `efuse:w:${fuses.efuse}:m`);
    args.push(
      "-U",
      `flash:w:${hexFilePath}:i`,
      "-U",
      `flash:v:${hexFilePath}:i`
    );

    output.appendLine(`[Upload] ${avrdudePath} ${args.join(" ")}`);

    let uploadError = null;
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: "Uploading to AVR Microcontroller...",
        cancellable: false,
      },
      async () => {
        try {
          await runAvrdude(avrdudePath, args, useSystemAvrdude, (chunk) =>
            output.append(chunk)
          );
          output.appendLine("[Upload] Upload successful.");
          vscode.window.showInformationMessage("Upload successful!");
        } catch (error) {
          uploadError = error;
          output.appendLine("[Upload] Upload failed.");
          console.error("Upload error:", error.message);
        }
      }
    );

    if (!uploadError) return;

    const errorText = uploadError.message || String(uploadError);
    const expectedMcu = savedSettings.mcu;
    const detected = detectMcuFromSignature(errorText);

    // The selected MCU does not match the chip that answered on the port.
    if (
      allowMcuSwitch &&
      detected &&
      detected.mcu !== expectedMcu &&
      fullMMCUDeviceList().includes(detected.mcu)
    ) {
      output.show(true);
      const switchLabel = `Switch to ${detected.label} & Upload`;
      const choice = await vscode.window.showErrorMessage(
        `The connected chip is ${detected.label}, but this project is configured for ${expectedMcu}.`,
        switchLabel,
        "Select Device"
      );

      if (choice === switchLabel) {
        previousPINDefinitions.clear();
        events.emit(ExtensionEvents.DEVICE_SELECTED, detected.mcu, false);
        resetIncludeDirectory();

        const buildResult = await vscode.commands.executeCommand(
          "avr-utils.compileProject"
        );
        if (buildResult && buildResult.success === false) return;

        const updatedConfig = loadProjectConfig();
        await doUpload(hexFilePath, updatedConfig, false);
        return;
      }
      if (choice === "Select Device") {
        await vscode.commands.executeCommand("avr-utils.selectDevice");
      }
      return;
    }

    output.show(true);
    vscode.window.showErrorMessage(
      `Upload failed: ${summarizeUploadError(errorText)}`
    );
  } catch (error) {
    output.appendLine(`[Upload] Error: ${summarizeUploadError(error.message)}`);
    vscode.window.showErrorMessage(
      `Error: ${summarizeUploadError(error.message)}`
    );
    console.error("Unexpected error:", error);
  }
}

/**
 * @param {string} savedProgrammer
 */
async function getProgrammer(savedProgrammer) {
  const defaultProgrammer = savedProgrammer || "usbasp";
  const programmers = [
    { label: "usbasp", description: "USBasp - common USB programmer" },
    { label: "avrisp2", description: "AVR ISP mkII / AVRISP mkII" },
    { label: "avrisp", description: "AVR ISP" },
    { label: "arduino", description: "Arduino as ISP" },
    { label: "usbtiny", description: "USBtiny programmer" },
    { label: "stk500v1", description: "STK500 v1 (Arduino Uno as ISP)" },
    { label: "stk500v2", description: "STK500 v2" },
    { label: "wiring", description: "Wiring bootloader" },
    { label: "dragon_isp", description: "AVR Dragon ISP" },
    { label: "dragon_dw", description: "AVR Dragon debugWIRE" },
    { label: "jtag1", description: "JTAG ICE (mkI)" },
    { label: "jtag2", description: "JTAG ICE mkII" },
    { label: "pickit2", description: "PICkit 2" },
    { label: "ponyser", description: "PonyProg serial adapter" },
    { label: "buspirate", description: "Bus Pirate" },
    { label: "Custom...", description: "Enter a custom programmer" },
  ];
  if (
    savedProgrammer &&
    !programmers.some((p) => p.label === savedProgrammer)
  ) {
    programmers.unshift({ label: savedProgrammer, description: "Saved programmer" });
  }

  const selected = await vscode.window.showQuickPick(programmers, {
    placeHolder: `Select programmer (saved: ${defaultProgrammer})`,
    title: "Select Programmer Type",
    matchOnDescription: true,
  });
  if (!selected) return undefined;

  return selected.label === "Custom..."
    ? await vscode.window.showInputBox({
        prompt: "Enter custom programmer",
        placeHolder: defaultProgrammer,
      })
    : selected.label;
}

/**
 * @param {string} savedPort
 */
async function getPort(savedPort) {
  const defaultPort =
    savedPort || (process.platform === "win32" ? "COM3" : "/dev/ttyUSB0");
  const detected = await listSerialPorts();
  const ports = detected.map((p) => ({
    label: p.path,
    description: [p.manufacturer, p.serialNumber].filter(Boolean).join(" ") || "Detected serial port",
  }));

  if (savedPort && !ports.some((p) => p.label === savedPort)) {
    ports.unshift({ label: savedPort, description: "Saved port" });
  }
  if (ports.length === 0) {
    ports.push({ label: defaultPort, description: "Default port" });
  }
  ports.push({ label: "Custom...", description: "Enter a port manually" });

  const selected = await vscode.window.showQuickPick(ports, {
    placeHolder: `Select port (default: ${defaultPort})`,
    title: "Select Port",
    matchOnDescription: true,
  });
  if (!selected) return undefined;

  return selected.label === "Custom..."
    ? await vscode.window.showInputBox({
        prompt: "Enter custom port",
        placeHolder: defaultPort,
      })
    : selected.label;
}

module.exports = { uploadToMicrocontroller };
