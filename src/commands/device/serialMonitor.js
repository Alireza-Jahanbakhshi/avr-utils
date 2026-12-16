// @ts-nocheck
const vscode = require("vscode");
const crypto = require("crypto");
const { SerialPort } = require("serialport");
const {
  saveOrUpdateProjectConfig,
  loadProjectConfig,
} = require("../../util/fileSystem");
const { getWorkspace } = require("../../core/workspaceManager");
const { listSerialPorts } = require("../../util/serialPorts");

const BAUD_RATES = [
  "300", "1200", "2400", "4800", "9600", "19200", "38400", "57600",
  "115200", "230400", "250000", "500000", "1000000",
];
const MAX_PENDING_LINES = 2000;
const FLUSH_INTERVAL_MS = 40;

/** @type {vscode.WebviewPanel | null} */
let panel = null;
/** @type {import('serialport').SerialPort | null} */
let port = null;
let activePortPath = "";
let activeBaudRate = "";
let isPaused = false;
let rxBuffer = "";
let skipLeadingLF = false;
let pendingLines = [];
let flushTimer = null;
let partialTimer = null;
let rateTimer = null;
let linesThisSecond = 0;
let lastStatTime = Date.now();
let defaultPortSetting = "";
let defaultBaudSetting = "9600";

function safeLoadConfig() {
  try {
    if (!getWorkspace()) return {};
    return loadProjectConfig() || {};
  } catch (_) {
    return {};
  }
}

function getSerialDefaults() {
  const projectConfig = safeLoadConfig();
  const saved = projectConfig.serialSettings || {};
  const settings = vscode.workspace.getConfiguration("avr-utils");
  return {
    port: saved.port || settings.get("serial.defaultPort", "") || "",
    baudRate: String(
      saved.baudrate || settings.get("serial.defaultBaudRate", "9600") || "9600"
    ),
    lineEnding: saved.lineEnding || settings.get("serial.lineEnding", "Newline") || "Newline",
    timestamps:
      saved.timestamps !== undefined
        ? !!saved.timestamps
        : !!settings.get("serial.timestamps", false),
  };
}

function persistSerialSettings(partial) {
  try {
    if (!getWorkspace()) return;
    const clean = {};
    if (partial.port) clean.port = String(partial.port);
    if (partial.baudRate) clean.baudrate = String(partial.baudRate);
    if (partial.lineEnding) clean.lineEnding = String(partial.lineEnding);
    if (partial.timestamps !== undefined) {
      clean.timestamps = !!partial.timestamps;
    }
    if (Object.keys(clean).length) {
      saveOrUpdateProjectConfig({ serialSettings: clean });
    }
  } catch (err) {
    console.error("Failed to save serial settings:", err);
  }
}

function postMessage(message) {
  if (panel) {
    panel.webview.postMessage(message).then(undefined, () => {});
  }
}

function postSystemLine(text, className) {
  postMessage({
    type: "line",
    line: { text, ts: Date.now(), kind: className || "system" },
  });
}

async function openSerialMonitor() {
  if (panel) {
    panel.reveal(vscode.ViewColumn.Beside, true);
    return;
  }

  const defaults = getSerialDefaults();
  defaultPortSetting = defaults.port;
  defaultBaudSetting = defaults.baudRate;

  panel = vscode.window.createWebviewPanel(
    "avr-utils.serialMonitor",
    "Serial Monitor",
    vscode.ViewColumn.Beside,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [],
    }
  );

  panel.webview.html = getWebviewContent({
    defaults,
    baudRates: BAUD_RATES,
  });

  panel.webview.onDidReceiveMessage((message) => {
    handleWebviewMessage(message).catch((err) => {
      postSystemLine(`Error: ${err.message}`, "error");
    });
  });

  panel.onDidDispose(() => {
    cleanupSession();
    panel = null;
  });
}

async function handleWebviewMessage(message) {
  if (!message || !panel) return;
  switch (message.type) {
    case "ready":
      await sendPorts();
      postMessage({
        type: "status",
        connected: !!(port && port.isOpen),
        port: activePortPath,
        baudRate: activeBaudRate,
      });
      break;
    case "refresh-ports":
      await sendPorts();
      break;
    case "connect":
      await connectPort(message);
      break;
    case "disconnect":
      await disconnectPort("Disconnected.");
      break;
    case "write":
      writeToPort(message.payload, message.lineEnding);
      break;
    case "preferences":
      persistSerialSettings({
        lineEnding: message.lineEnding,
        timestamps: message.timestamps,
      });
      break;
    case "clear":
      pendingLines = [];
      break;
    case "set-pause":
      isPaused = !!message.payload;
      if (port && port.isOpen) {
        if (isPaused) port.pause();
        else port.resume();
      }
      break;
  }
}

function formatPortLabel(portInfo) {
  const extra = [portInfo.manufacturer, portInfo.serialNumber]
    .filter(Boolean)
    .join(" • ");
  return extra ? `${portInfo.path} — ${extra}` : portInfo.path;
}

async function sendPorts() {
  const rawPorts = await listSerialPorts();
  const ports = rawPorts.map((p) => ({
    path: p.path,
    label: formatPortLabel(p),
  }));
  const known = new Set(ports.map((p) => p.path));
  if (defaultPortSetting && !known.has(defaultPortSetting)) {
    ports.unshift({
      path: defaultPortSetting,
      label: `${defaultPortSetting} (saved)`,
    });
  }
  if (activePortPath && !known.has(activePortPath)) {
    ports.unshift({
      path: activePortPath,
      label: `${activePortPath} (connected)`,
    });
  }
  postMessage({ type: "ports", ports });
}

function clearTimers() {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (partialTimer) {
    clearTimeout(partialTimer);
    partialTimer = null;
  }
  if (rateTimer) {
    clearInterval(rateTimer);
    rateTimer = null;
  }
}

function flushPendingLines() {
  flushTimer = null;
  if (!panel || pendingLines.length === 0) return;
  const batch = pendingLines;
  pendingLines = [];
  postMessage({ type: "data", lines: batch });
}

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(flushPendingLines, FLUSH_INTERVAL_MS);
}

function queueLine(text) {
  pendingLines.push({ text, ts: Date.now(), kind: "rx" });
  linesThisSecond++;
  if (pendingLines.length > MAX_PENDING_LINES) {
    pendingLines.splice(0, pendingLines.length - MAX_PENDING_LINES);
  }
  scheduleFlush();
}

function onSerialData(chunk) {
  if (isPaused) return;
  let text = chunk.toString("utf8");
  if (skipLeadingLF && text.startsWith("\n")) {
    text = text.slice(1);
  }
  skipLeadingLF = false;
  rxBuffer += text;

  if (rxBuffer.length > 8192) {
    // Device is streaming without newlines; flush to avoid unbounded memory.
    queueLine(rxBuffer);
    rxBuffer = "";
    return;
  }

  let match;
  const splitter = /\r\n|\r|\n/g;
  let start = 0;
  while ((match = splitter.exec(rxBuffer))) {
    queueLine(rxBuffer.slice(start, match.index));
    start = match.index + match[0].length;
    if (match[0] === "\r" && match.index === rxBuffer.length - 1) {
      // Trailing CR could be the first half of a CRLF split across chunks.
      skipLeadingLF = true;
    }
  }
  if (start > 0) {
    rxBuffer = rxBuffer.slice(start);
  }
  if (rxBuffer.length > 0) {
    // Flush a partial line if the device stops sending without a newline.
    if (partialTimer) clearTimeout(partialTimer);
    partialTimer = setTimeout(() => {
      partialTimer = null;
      if (rxBuffer) {
        const partial = rxBuffer;
        rxBuffer = "";
        queueLine(partial);
      }
    }, 150);
  }
}

function clearPortListeners(p) {
  try {
    p.removeAllListeners("data");
    p.removeAllListeners("error");
    p.removeAllListeners("close");
  } catch (_) {
    // ignore
  }
}

async function disconnectPort(reason, silent) {
  clearTimers();
  const current = port;
  port = null;
  activePortPath = "";
  activeBaudRate = "";
  isPaused = false;
  // Flush any partial line.
  if (rxBuffer) {
    queueLine(rxBuffer);
    rxBuffer = "";
  }
  skipLeadingLF = false;
  if (current) {
    clearPortListeners(current);
    await new Promise((resolve) => {
      if (!current.isOpen) {
        resolve();
        return;
      }
      current.close(() => resolve());
    });
  }
  if (panel) {
    panel.title = "Serial Monitor";
    postMessage({
      type: "status",
      connected: false,
      port: "",
      baudRate: "",
    });
    if (!silent && reason) {
      postSystemLine(reason, "system");
    }
  }
}

async function connectPort(message) {
  const targetPath = String(message.port || "").trim();
  const baudRate = String(message.baudRate || defaultBaudSetting || "9600");
  const baud = parseInt(baudRate, 10);

  if (!targetPath) {
    postSystemLine("Please select or enter a serial port.", "error");
    postMessage({ type: "status", connected: false });
    return;
  }
  if (!Number.isFinite(baud) || baud <= 0) {
    postSystemLine(`Invalid baud rate: ${baudRate}`, "error");
    postMessage({ type: "status", connected: false });
    return;
  }

  await disconnectPort(undefined, true);

  const newPort = new SerialPort({
    path: targetPath,
    baudRate: baud,
    autoOpen: false,
  });

  try {
    await new Promise((resolve, reject) => {
      newPort.open((err) => (err ? reject(err) : resolve()));
    });
  } catch (err) {
    try {
      newPort.removeAllListeners();
    } catch (_) {
      // ignore
    }
    postSystemLine(`Failed to open ${targetPath}: ${err.message}`, "error");
    postMessage({ type: "status", connected: false });
    return;
  }

  port = newPort;
  activePortPath = targetPath;
  activeBaudRate = baudRate;
  defaultPortSetting = targetPath;
  defaultBaudSetting = baudRate;
  isPaused = false;
  rxBuffer = "";
  skipLeadingLF = false;
  linesThisSecond = 0;
  lastStatTime = Date.now();

  newPort.on("data", onSerialData);
  newPort.on("error", (err) => {
    if (port === newPort) {
      postSystemLine(`Serial port error: ${err.message}`, "error");
    }
  });
  newPort.on("close", () => {
    if (port === newPort) {
      disconnectPort("Serial port closed.", false);
    }
  });

  flushPendingLines();
  postMessage({
    type: "status",
    connected: true,
    port: targetPath,
    baudRate,
  });
  postSystemLine(`Connected to ${targetPath} @ ${baud} baud`, "system");
  panel.title = `Serial Monitor — ${targetPath}`;

  persistSerialSettings({
    port: targetPath,
    baudRate,
    lineEnding: message.lineEnding,
    timestamps: message.timestamps,
  });

  rateTimer = setInterval(() => {
    const now = Date.now();
    const seconds = Math.max(0.001, (now - lastStatTime) / 1000);
    const rate = linesThisSecond / seconds;
    linesThisSecond = 0;
    lastStatTime = now;
    postMessage({ type: "rate", value: rate.toFixed(1) });
  }, 1000);
}

function writeToPort(payload, lineEnding) {
  if (!port || !port.isOpen) {
    postSystemLine("Not connected. Connect to a port first.", "error");
    return;
  }
  let data = String(payload === undefined || payload === null ? "" : payload);
  if (lineEnding === "Newline") data += "\n";
  else if (lineEnding === "Carriage Return") data += "\r";
  else if (lineEnding === "Both") data += "\r\n";

  if (data.length === 0) return;

  port.write(data, (err) => {
    if (err) {
      postSystemLine(`Write error: ${err.message}`, "error");
    }
  });
  if (String(payload).length > 0) {
    postMessage({
      type: "line",
      line: { text: String(payload), ts: Date.now(), kind: "tx" },
    });
  }
}

function cleanupSession() {
  clearTimers();
  const current = port;
  port = null;
  activePortPath = "";
  activeBaudRate = "";
  pendingLines = [];
  rxBuffer = "";
  if (current) {
    clearPortListeners(current);
    try {
      if (current.isOpen) current.close(() => {});
    } catch (_) {
      // ignore
    }
  }
}

function escapeJsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

function getWebviewContent({ defaults, baudRates }) {
  const nonce = crypto.randomBytes(16).toString("base64");
  const configJson = escapeJsonForScript({
    defaults,
    baudRates,
  });

  return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Serial Monitor</title>
    <style nonce="${nonce}">
        :root { color-scheme: light dark; }
        * { box-sizing: border-box; }
        html, body {
            height: 100%;
            margin: 0;
            padding: 0;
        }
        body {
            display: flex;
            flex-direction: column;
            overflow: hidden;
            font-family: var(--vscode-font-family, 'Segoe UI', sans-serif);
            font-size: var(--vscode-font-size, 13px);
            color: var(--vscode-foreground, #cccccc);
            background: var(--vscode-editor-background, #1e1e1e);
        }
        .toolbar {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 6px;
            padding: 8px 10px;
            background: var(--vscode-sideBar-background, var(--vscode-editorWidget-background, #252526));
            border-bottom: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.28));
        }
        .toolbar .spacer { flex: 1 1 auto; }
        select, input[type="text"], input[type="number"] {
            font-family: inherit;
            font-size: 12px;
            color: var(--vscode-input-foreground, #cccccc);
            background: var(--vscode-input-background, #3c3c3c);
            border: 1px solid var(--vscode-input-border, transparent);
            border-radius: 4px;
            padding: 5px 7px;
            outline: none;
            min-height: 28px;
        }
        select:focus, input:focus { border-color: var(--vscode-focusBorder, #007acc); }
        select:disabled, input:disabled { opacity: 0.55; cursor: default; }
        button {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            font-family: inherit;
            font-size: 12px;
            font-weight: 500;
            min-height: 28px;
            padding: 5px 11px;
            border: none;
            border-radius: 4px;
            cursor: pointer;
            color: var(--vscode-button-foreground, #ffffff);
            background: var(--vscode-button-background, #0e639c);
        }
        button:hover { background: var(--vscode-button-hoverBackground, #1177bb); }
        button:active { opacity: 0.85; }
        button.secondary {
            color: var(--vscode-button-secondaryForeground, #cccccc);
            background: var(--vscode-button-secondaryBackground, #3a3d41);
        }
        button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground, #45494e); }
        button.danger { background: var(--vscode-inputValidation-errorBackground, #b52020); color: #ffffff; }
        button.danger:hover { filter: brightness(1.1); }
        button:disabled { opacity: 0.45; cursor: default; }
        .checkbox-label {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            font-size: 12px;
            color: var(--vscode-descriptionForeground, #9d9d9d);
            user-select: none;
            white-space: nowrap;
        }
        .checkbox-label input { accent-color: var(--vscode-button-background, #0e639c); }
        .status {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            font-size: 12px;
            color: var(--vscode-descriptionForeground, #9d9d9d);
            white-space: nowrap;
        }
        .dot {
            width: 8px;
            height: 8px;
            border-radius: 50%;
            background: var(--vscode-testing-iconFailed, #f14c4c);
            display: inline-block;
        }
        .dot.connected {
            background: var(--vscode-testing-iconPassed, #73c991);
            box-shadow: 0 0 5px var(--vscode-testing-iconPassed, #73c991);
        }
        #rate {
            font-size: 11px;
            color: var(--vscode-descriptionForeground, #9d9d9d);
            font-variant-numeric: tabular-nums;
            min-width: 74px;
            text-align: right;
            margin-left: auto;
        }
        .custom-port { display: none; width: 130px; }
        .custom-port.visible { display: inline-block; }
        #output {
            flex: 1 1 auto;
            overflow-y: auto;
            padding: 8px 12px;
            font-family: var(--vscode-editor-font-family, Consolas, 'Courier New', monospace);
            font-size: var(--vscode-editor-font-size, 13px);
            line-height: 1.5;
            white-space: pre-wrap;
            word-break: break-word;
            overflow-wrap: anywhere;
        }
        .line { display: flex; gap: 8px; }
        .line .ts {
            flex: 0 0 auto;
            color: var(--vscode-editorLineNumber-foreground, #6e7681);
            user-select: none;
            font-size: 0.9em;
            opacity: 0.85;
        }
        body.hide-timestamps .line .ts { display: none; }
        .line .txt { flex: 1 1 auto; }
        .line.tx .txt { color: var(--vscode-terminal-ansiCyan, #4fc1ff); }
        .line.system .txt { color: var(--vscode-descriptionForeground, #9d9d9d); font-style: italic; }
        .line.error .txt { color: var(--vscode-errorForeground, #f14c4c); }
        #emptyState {
            color: var(--vscode-descriptionForeground, #9d9d9d);
            font-family: var(--vscode-font-family, 'Segoe UI', sans-serif);
            font-style: italic;
            padding: 6px 2px;
        }
        .input-bar {
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 8px 10px;
            background: var(--vscode-sideBar-background, var(--vscode-editorWidget-background, #252526));
            border-top: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.28));
        }
        #input {
            flex: 1 1 auto;
            min-height: 30px;
            font-family: var(--vscode-editor-font-family, Consolas, 'Courier New', monospace);
            font-size: 13px;
        }
        #sendBtn { min-height: 30px; }
    </style>
</head>
<body>
    <div class="toolbar">
        <select id="portSelect" title="Serial port" aria-label="Serial port"></select>
        <button class="secondary" id="refreshBtn" title="Refresh serial ports" aria-label="Refresh serial ports">&#8635;</button>
        <input class="custom-port" id="customPort" type="text" placeholder="COM3 or /dev/ttyUSB0" title="Custom serial port" aria-label="Custom serial port" />
        <select id="baudSelect" title="Baud rate" aria-label="Baud rate"></select>
        <button id="connectBtn">Connect</button>
        <button class="secondary" id="clearBtn" title="Clear output">Clear</button>
        <label class="checkbox-label" title="Automatically scroll to newest output">
            <input type="checkbox" id="autoscroll" checked /> Auto-scroll
        </label>
        <label class="checkbox-label" title="Show timestamps">
            <input type="checkbox" id="timestamps" /> Timestamps
        </label>
        <select id="lineEnding" title="Line ending for sent data" aria-label="Line ending">
            <option value="None">No line ending</option>
            <option value="Newline">Newline</option>
            <option value="Carriage Return">Carriage Return</option>
            <option value="Both">Both NL &amp; CR</option>
        </select>
        <label class="checkbox-label" title="Pause incoming data">
            <input type="checkbox" id="pause" disabled /> Pause
        </label>
        <span class="status"><span id="statusDot" class="dot"></span><span id="statusText">Disconnected</span></span>
        <span id="rate">0 lines/s</span>
    </div>
    <div id="output" role="log" aria-live="polite">
        <div id="emptyState">Select a port and click Connect to start monitoring.</div>
    </div>
    <div class="input-bar">
        <input id="input" type="text" placeholder="Type a message and press Enter..." aria-label="Message to send" disabled />
        <button id="sendBtn" disabled>Send</button>
    </div>

    <script nonce="${nonce}">
        (function () {
            const vscode = acquireVsCodeApi();
            const CONFIG = ${configJson};
            const CUSTOM_VALUE = "__custom__";
            const MAX_LINES = 5000;
            const MAX_BUFFERED_CHARS = 400000;

            const output = document.getElementById('output');
            const emptyState = document.getElementById('emptyState');
            const portSelect = document.getElementById('portSelect');
            const customPort = document.getElementById('customPort');
            const refreshBtn = document.getElementById('refreshBtn');
            const baudSelect = document.getElementById('baudSelect');
            const connectBtn = document.getElementById('connectBtn');
            const clearBtn = document.getElementById('clearBtn');
            const autoscroll = document.getElementById('autoscroll');
            const timestamps = document.getElementById('timestamps');
            const lineEnding = document.getElementById('lineEnding');
            const pause = document.getElementById('pause');
            const statusDot = document.getElementById('statusDot');
            const statusText = document.getElementById('statusText');
            const rate = document.getElementById('rate');
            const input = document.getElementById('input');
            const sendBtn = document.getElementById('sendBtn');

            let connected = false;
            let connecting = false;
            let totalChars = 0;
            let history = [];
            let historyIndex = 0;

            // Populate baud rates.
            for (const b of CONFIG.baudRates) {
                const opt = document.createElement('option');
                opt.value = b;
                opt.textContent = b;
                baudSelect.appendChild(opt);
            }
            baudSelect.value = CONFIG.defaults.baudRate || '9600';
            lineEnding.value = CONFIG.defaults.lineEnding || 'Newline';
            timestamps.checked = !!CONFIG.defaults.timestamps;
            document.body.classList.toggle('hide-timestamps', !timestamps.checked);

            function setConnected(next, portName, baudRate) {
                connected = !!next;
                connecting = false;
                statusDot.classList.toggle('connected', connected);
                statusText.textContent = connected
                    ? (portName || 'Connected') + (baudRate ? ' @ ' + baudRate : '')
                    : 'Disconnected';
                connectBtn.textContent = connected ? 'Disconnect' : 'Connect';
                connectBtn.classList.toggle('danger', connected);
                connectBtn.disabled = connecting;
                portSelect.disabled = connected;
                customPort.disabled = connected;
                refreshBtn.disabled = connected;
                baudSelect.disabled = connected;
                input.disabled = !connected;
                sendBtn.disabled = !connected;
                pause.disabled = !connected;
                if (!connected) pause.checked = false;
                if (connected) input.focus();
            }

            function updateCustomVisibility() {
                const isCustom = portSelect.value === CUSTOM_VALUE;
                customPort.classList.toggle('visible', isCustom);
                if (isCustom) customPort.focus();
            }

            function populatePorts(ports) {
                const previous = portSelect.value;
                portSelect.innerHTML = '';
                const paths = [];
                for (const p of ports) {
                    const opt = document.createElement('option');
                    opt.value = p.path;
                    opt.textContent = p.label || p.path;
                    portSelect.appendChild(opt);
                    paths.push(p.path);
                }
                const customOpt = document.createElement('option');
                customOpt.value = CUSTOM_VALUE;
                customOpt.textContent = 'Custom...';
                portSelect.appendChild(customOpt);

                if (previous && previous !== CUSTOM_VALUE && paths.includes(previous)) {
                    portSelect.value = previous;
                } else if (CONFIG.defaults.port && paths.includes(CONFIG.defaults.port)) {
                    portSelect.value = CONFIG.defaults.port;
                } else if (paths.length === 1) {
                    portSelect.value = paths[0];
                } else if (paths.length === 0) {
                    portSelect.value = CUSTOM_VALUE;
                }
                updateCustomVisibility();
            }

            function formatTime(ts) {
                const d = new Date(ts);
                const pad = (n, w) => String(n).padStart(w || 2, '0');
                return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) + '.' + pad(d.getMilliseconds(), 3);
            }

            function createLineElement(line) {
                const row = document.createElement('div');
                row.className = 'line ' + (line.kind || 'rx');
                const ts = document.createElement('span');
                ts.className = 'ts';
                ts.textContent = formatTime(line.ts || Date.now());
                const txt = document.createElement('span');
                txt.className = 'txt';
                txt.textContent = line.text === undefined || line.text === null ? '' : String(line.text);
                row.appendChild(ts);
                row.appendChild(txt);
                return row;
            }

            function removeEmptyState() {
                if (emptyState && emptyState.parentNode) {
                    emptyState.parentNode.removeChild(emptyState);
                }
            }

            function appendLines(lines) {
                if (!lines || !lines.length) return;
                removeEmptyState();
                const fragment = document.createDocumentFragment();
                for (const line of lines) {
                    const el = createLineElement(line);
                    fragment.appendChild(el);
                    totalChars += (line.text ? String(line.text).length : 0) + 12;
                }
                output.appendChild(fragment);

                while (output.childElementCount > MAX_LINES || (totalChars > MAX_BUFFERED_CHARS && output.childElementCount > 50)) {
                    const first = output.firstElementChild;
                    if (!first) break;
                    totalChars -= (first.textContent ? first.textContent.length : 0);
                    output.removeChild(first);
                }
                if (autoscroll.checked) {
                    output.scrollTop = output.scrollHeight;
                }
            }

            function clearOutput() {
                output.innerHTML = '';
                totalChars = 0;
                vscode.postMessage({ type: 'clear' });
            }

            function getSelectedPort() {
                if (portSelect.value === CUSTOM_VALUE) {
                    return customPort.value.trim();
                }
                return portSelect.value;
            }

            portSelect.addEventListener('change', updateCustomVisibility);

            refreshBtn.addEventListener('click', () => {
                vscode.postMessage({ type: 'refresh-ports' });
            });

            connectBtn.addEventListener('click', () => {
                if (connecting) return;
                if (connected) {
                    vscode.postMessage({ type: 'disconnect' });
                    return;
                }
                const port = getSelectedPort();
                if (!port) {
                    appendLines([{ text: 'Please select or enter a serial port.', ts: Date.now(), kind: 'error' }]);
                    return;
                }
                connecting = true;
                connectBtn.disabled = true;
                connectBtn.textContent = 'Connecting...';
                vscode.postMessage({
                    type: 'connect',
                    port,
                    baudRate: baudSelect.value,
                    lineEnding: lineEnding.value,
                    timestamps: timestamps.checked,
                });
            });

            clearBtn.addEventListener('click', clearOutput);

            timestamps.addEventListener('change', () => {
                document.body.classList.toggle('hide-timestamps', !timestamps.checked);
                vscode.postMessage({
                    type: 'preferences',
                    lineEnding: lineEnding.value,
                    timestamps: timestamps.checked,
                });
            });

            lineEnding.addEventListener('change', () => {
                vscode.postMessage({
                    type: 'preferences',
                    lineEnding: lineEnding.value,
                    timestamps: timestamps.checked,
                });
            });

            pause.addEventListener('change', () => {
                vscode.postMessage({ type: 'set-pause', payload: pause.checked });
            });

            function sendInput() {
                if (!connected) return;
                const value = input.value;
                if (!value && lineEnding.value === 'None') return;
                vscode.postMessage({
                    type: 'write',
                    payload: value,
                    lineEnding: lineEnding.value,
                });
                if (value) {
                    history.push(value);
                    if (history.length > 100) history.shift();
                    historyIndex = history.length;
                }
                input.value = '';
            }

            sendBtn.addEventListener('click', sendInput);
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    sendInput();
                } else if (e.key === 'ArrowUp' && history.length) {
                    e.preventDefault();
                    historyIndex = Math.max(0, historyIndex - 1);
                    input.value = history[historyIndex] || '';
                } else if (e.key === 'ArrowDown' && history.length) {
                    e.preventDefault();
                    historyIndex = Math.min(history.length, historyIndex + 1);
                    input.value = historyIndex >= history.length ? '' : history[historyIndex];
                }
            });

            window.addEventListener('message', (event) => {
                const msg = event.data;
                if (!msg || typeof msg !== 'object') return;
                switch (msg.type) {
                    case 'ports':
                        populatePorts(msg.ports || []);
                        break;
                    case 'data':
                        appendLines(msg.lines || []);
                        break;
                    case 'line':
                        appendLines([msg.line]);
                        break;
                    case 'status':
                        setConnected(msg.connected, msg.port, msg.baudRate);
                        if (!msg.connected) rate.textContent = '0 lines/s';
                        break;
                    case 'rate':
                        rate.textContent = msg.value + ' lines/s';
                        break;
                }
            });

            vscode.postMessage({ type: 'ready' });
        })();
    </script>
</body>
</html>`;
}

module.exports = { openSerialMonitor };
