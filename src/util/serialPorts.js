const { SerialPort } = require("serialport");

function normalizePorts(ports) {
  return (ports || [])
    .filter((port) => port && port.path)
    .map((port) => ({
      path: port.path,
      manufacturer: port.manufacturer || port.friendlyName || "",
      serialNumber: port.serialNumber || "",
      vendorId: port.vendorId,
      productId: port.productId,
    }));
}

/**
 * List available serial ports. Falls back to the native auto-detect binding if
 * the high level `SerialPort.list()` call fails.
 * @returns {Promise<{path: string, manufacturer: string, serialNumber: string, vendorId?: string, productId?: string}[]>}
 */
async function listSerialPorts() {
  try {
    return normalizePorts(await SerialPort.list());
  } catch (_) {
    try {
      const { autoDetect } = require("@serialport/bindings-cpp");
      return normalizePorts(await autoDetect().list());
    } catch (__) {
      return [];
    }
  }
}

module.exports = {
  listSerialPorts,
};
