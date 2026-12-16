const vscode = require("vscode");

/** @type {vscode.OutputChannel | undefined} */
let channel;

function getOutputChannel() {
  if (!channel) {
    channel = vscode.window.createOutputChannel("AVR Utils");
  }
  return channel;
}

function disposeOutputChannel() {
  if (channel) {
    channel.dispose();
    channel = undefined;
  }
}

module.exports = {
  getOutputChannel,
  disposeOutputChannel,
};
