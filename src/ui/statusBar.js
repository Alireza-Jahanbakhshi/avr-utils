// status bar items
const vscode = require("vscode");
const { events, ExtensionEvents } = require("../util/events");
const { getSelectedMMCUDevice } = require("../core/deviceManager");

const buildButton = vscode.window.createStatusBarItem(
  vscode.StatusBarAlignment.Right,
  4
);
const uploadButton = vscode.window.createStatusBarItem(
  vscode.StatusBarAlignment.Right,
  3
);
const selectDeviceButton = vscode.window.createStatusBarItem(
  vscode.StatusBarAlignment.Right,
  2
);
const serialButton = vscode.window.createStatusBarItem(
  vscode.StatusBarAlignment.Right,
  1
);

const allButtons = [buildButton, uploadButton, selectDeviceButton, serialButton];

function configureButtons() {
  buildButton.text = `$(play) Build`;
  buildButton.tooltip = "AVR Utils: Build / Compile (F4)";
  buildButton.command = "avr-utils.compileProject";

  uploadButton.text = `$(cloud-upload) Upload`;
  uploadButton.tooltip = "AVR Utils: Upload to Microcontroller (F5)";
  uploadButton.command = "avr-utils.uploadToMicrocontroller";

  serialButton.text = `$(plug) Serial`;
  serialButton.tooltip = "AVR Utils: Open Serial Monitor";
  serialButton.command = "avr-utils.openSerialMonitor";

  updateDeviceButton(getSelectedMMCUDevice());
}

function buildUp() {
  configureButtons();
  // Visibility is controlled by the active editor language.
  showOrHideStatusBarUI(false);
}

/**
 * @param {boolean} isAvrcContext - Boolean indicating if the context is avr-c or asm
 */
function showOrHideStatusBarUI(isAvrcContext) {
  if (isAvrcContext) {
    allButtons.forEach((button) => button.show());
  } else {
    allButtons.forEach((button) => button.hide());
  }
}

function update() {
  updateDeviceButton(getSelectedMMCUDevice());
}

function updateDeviceButton(device) {
  if (device) {
    selectDeviceButton.text = `$(circuit-board) ${device}`;
    selectDeviceButton.tooltip = `Compiling for ${device} — click to change device`;
  } else {
    selectDeviceButton.text = `$(circuit-board) Select Device`;
    selectDeviceButton.tooltip = "Select a device to compile for";
  }
  selectDeviceButton.command = "avr-utils.selectDevice";
}

function cleanup() {
  allButtons.forEach((button) => button.dispose());
}

events.on(ExtensionEvents.DEVICE_SELECTED, updateDeviceButton);
events.on(ExtensionEvents.EXTENSION_ACTIVATED, buildUp);
events.on(ExtensionEvents.EXTENSION_DEACTIVATED, cleanup);
events.on(ExtensionEvents.IS_AVRC_CONTEXT, showOrHideStatusBarUI);
events.on(ExtensionEvents.COMPILATION_STARTED, () => {
  buildButton.text = `$(sync~spin) Building...`;
});
events.on(ExtensionEvents.COMPILATION_FAILED, () => {
  buildButton.text = `$(error) Build Failed`;
});
events.on(ExtensionEvents.COMPILATION_FINISHED, () => {
  buildButton.text = `$(play) Build`;
});
