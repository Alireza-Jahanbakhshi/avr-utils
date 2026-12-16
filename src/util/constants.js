const path = require("path");
const vscode = require("vscode");
const fs = require("fs");
const {
  getWorkspaceFolderPath,
  getWorkspaceName,
} = require("../core/workspaceManager");
const { getExtensionRootPath } = require("./fileSystem");

/** Just a utility function to handle redundancy of Microchip/Atmel Studio redundant folders */
function redundantDirectory() {
  let dir = "";
  try {
    if (fs.existsSync(path.join(getWorkspaceFolderPath(), getWorkspaceName()))) {
      dir = getWorkspaceName();
    }
  } catch (_) {
    dir = "";
  }
  return dir;
}

/** Directory where build artifacts (.elf / .hex) are written. */
function getDebugDirectory() {
  return path.join(getWorkspaceFolderPath(), redundantDirectory(), "Debug");
}

const currentFileExtension = () =>
  path.extname(vscode.window.activeTextEditor.document.fileName);

/** @type {Map<string, import('vscode').Location[]>} */
let previousPINDefinitions = new Map();

let cachedDeviceFile = null;
let cachedDeviceFilePath = null;

function findDeviceFile() {
  const candidates = [];
  try {
    const root = getExtensionRootPath();
    if (root) {
      candidates.push(path.join(root, "storage", "device_and_file.json"));
    }
  } catch (_) {
    // ignore
  }
  // Works when bundled into dist/extension.js
  candidates.push(path.join(__dirname, "storage", "device_and_file.json"));
  // Works when running directly from src/util
  candidates.push(path.join(__dirname, "..", "storage", "device_and_file.json"));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function devicesAndHeaderFiles() {
  const filePath = findDeviceFile();
  if (!filePath) {
    return {};
  }
  if (cachedDeviceFile && cachedDeviceFilePath === filePath) {
    return cachedDeviceFile;
  }
  try {
    cachedDeviceFile = JSON.parse(fs.readFileSync(filePath, "utf8"));
    cachedDeviceFilePath = filePath;
  } catch (err) {
    console.error("Failed to read device list:", err);
    cachedDeviceFile = {};
  }
  return cachedDeviceFile;
}

let cachedDeviceNames = null;
let cachedDeviceNamesFile = null;

function fullMMCUDeviceList() {
  const filePath = findDeviceFile();
  if (cachedDeviceNames && cachedDeviceNamesFile === filePath) {
    return cachedDeviceNames;
  }
  cachedDeviceNames = Object.keys(devicesAndHeaderFiles());
  cachedDeviceNamesFile = filePath;
  return cachedDeviceNames;
}

/**
 *
 * @param {vscode.Position} pos
 */
function sendCursorTo(pos) {
  vscode.window.activeTextEditor.selection = new vscode.Selection(pos, pos);
}

module.exports = {
  redundantDirectory,
  getDebugDirectory,
  currentFileExtension,
  previousPINDefinitions,
  devicesAndHeaderFiles,
  fullMMCUDeviceList,
  sendCursorTo,
};
