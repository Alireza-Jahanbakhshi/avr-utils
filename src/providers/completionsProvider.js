const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const { getToolchainIncludesDirectory } = require("../util/toolchain");
const { getSelectedMMCUDevice } = require("../core/deviceManager");
const { devicesAndHeaderFiles } = require("../util/constants");
const { events, ExtensionEvents } = require("../util/events");

const C_SELECTOR = { language: "avr-c" };
const ASM_SELECTOR = { language: "asm" };
const SKIPPED_DIRS = new Set([
  ".git",
  ".vscode",
  "node_modules",
  "Debug",
  "build",
  "out",
  "dist",
]);

// ---------------------------------------------------------------------------
// Cached file listings for #include completion
// ---------------------------------------------------------------------------

/** @type {Map<string, { time: number, files: string[] }>} */
const fileListCache = new Map();

function collectFiles(root, extension, options = {}) {
  const results = [];
  const maxFiles = options.maxFiles || 4000;
  const maxDepth = options.maxDepth === undefined ? 6 : options.maxDepth;
  const skip = options.skip || SKIPPED_DIRS;

  function walk(dir, rel, depth) {
    if (results.length >= maxFiles || depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      const name = entry.name;
      if (entry.isDirectory()) {
        if (skip.has(name) || name.startsWith(".")) continue;
        walk(path.join(dir, name), rel ? `${rel}/${name}` : name, depth + 1);
      } else if (
        entry.isFile() &&
        name.toLowerCase().endsWith(extension.toLowerCase())
      ) {
        results.push(rel ? `${rel}/${name}` : name);
      }
    }
  }

  walk(root, "", 0);
  return results;
}

function getFileList(directory, extension, ttl, options) {
  const key = `${directory}|${extension}|${options && options.maxDepth}`;
  const cached = fileListCache.get(key);
  const now = Date.now();
  if (cached && now - cached.time < ttl) {
    return cached.files;
  }
  const files = collectFiles(directory, extension, options);
  fileListCache.set(key, { time: now, files });
  return files;
}

function clearFileListCache() {
  fileListCache.clear();
}

events.on(ExtensionEvents.WORKSPACE_CHANGED, clearFileListCache);
events.on(ExtensionEvents.WORKSPACE_READY, clearFileListCache);
events.on(ExtensionEvents.DEVICE_SELECTED, () => {
  deviceSymbolCache.clear();
});

function makeIncludeItems(files, typed, range, endChar, sortPrefix) {
  const lowerTyped = typed.toLowerCase();
  const items = [];
  for (const file of files) {
    const lower = file.toLowerCase();
    if (lowerTyped) {
      // Match prefix or path segment prefix (e.g. "io" matches "avr/io.h").
      const lastSlash = lower.lastIndexOf("/");
      const base = lastSlash >= 0 ? lower.slice(lastSlash + 1) : lower;
      if (
        !lower.startsWith(lowerTyped) &&
        !base.startsWith(lowerTyped) &&
        !lower.includes(`/${lowerTyped}`)
      ) {
        continue;
      }
    }
    const item = new vscode.CompletionItem(file, vscode.CompletionItemKind.File);
    item.insertText = `${file}${endChar}`;
    item.range = range;
    item.filterText = file;
    item.sortText = `${sortPrefix}${file}`;
    items.push(item);
  }
  return items;
}

function toolchainIncludeItems(typed, range, endChar) {
  const dir = getToolchainIncludesDirectory();
  if (!fs.existsSync(dir)) return [];
  const files = getFileList(dir, ".h", 5 * 60 * 1000, { maxDepth: 5 });
  return makeIncludeItems(files, typed, range, endChar, "1");
}

function workspaceIncludeItems(document, typed, range, endChar) {
  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  if (!folder) return [];
  const root = folder.uri.fsPath;
  const files = getFileList(root, ".h", 10 * 1000, { maxDepth: 6 });
  const items = makeIncludeItems(files, typed, range, endChar, "0");
  const seen = new Set(items.map((item) => item.label));

  // Also offer headers next to the current file (common for `#include "local.h"`).
  const docDir = path.dirname(document.uri.fsPath);
  if (docDir !== root && fs.existsSync(docDir)) {
    let localFiles = [];
    try {
      localFiles = fs
        .readdirSync(docDir, { withFileTypes: true })
        .filter(
          (entry) =>
            entry.isFile() && entry.name.toLowerCase().endsWith(".h")
        )
        .map((entry) => entry.name)
        .sort();
    } catch (_) {
      localFiles = [];
    }
    for (const file of localFiles) {
      if (seen.has(file)) continue;
      if (typed && !file.toLowerCase().startsWith(typed.toLowerCase())) {
        continue;
      }
      const item = new vscode.CompletionItem(
        file,
        vscode.CompletionItemKind.File
      );
      item.insertText = `${file}${endChar}`;
      item.range = range;
      item.filterText = file;
      item.sortText = `0${file}`;
      items.unshift(item);
    }
  }
  return items;
}

// ---------------------------------------------------------------------------
// Device header symbol cache (macros / vectors / functions for selected MCU)
// ---------------------------------------------------------------------------

/** @type {Map<string, { mtimeMs: number, names: string[] }>} */
const deviceSymbolCache = new Map();

function getDeviceSymbols() {
  const device = getSelectedMMCUDevice();
  if (!device) return [];
  const headerFile = devicesAndHeaderFiles()[device];
  if (!headerFile) return [];
  const headerPath = path.join(
    getToolchainIncludesDirectory(),
    "avr",
    headerFile
  );
  let stat;
  try {
    stat = fs.statSync(headerPath);
  } catch (_) {
    return [];
  }
  const cached = deviceSymbolCache.get(headerPath);
  if (cached && cached.mtimeMs === stat.mtimeMs) {
    return cached.names;
  }
  let names = [];
  try {
    const content = fs.readFileSync(headerPath, "utf8");
    const found = new Set();
    const lines = content.split(/\r?\n/);
    const defineRe = /^\s*#\s*define\s+([A-Za-z_]\w*)(?!\()/;
    const funcRe =
      /^\s*(?:extern\s+)?(?:void|int|char|short|long|float|double|signed|unsigned|uint\d+_t|int\d+_t|size_t)\s+\**\s*([A-Za-z_]\w*)\s*\(/;
    for (const line of lines) {
      const dm = line.match(defineRe);
      if (dm) {
        found.add(dm[1]);
        continue;
      }
      const fm = line.match(funcRe);
      if (fm) found.add(fm[1]);
    }
    names = Array.from(found).sort();
  } catch (_) {
    names = [];
  }
  deviceSymbolCache.set(headerPath, { mtimeMs: stat.mtimeMs, names });
  return names;
}

// ---------------------------------------------------------------------------
// AVR C curated completions and snippets
// ---------------------------------------------------------------------------

const C_KEYWORDS = [
  "auto", "break", "case", "char", "const", "continue", "default", "do",
  "double", "else", "enum", "extern", "float", "for", "goto", "if", "inline",
  "int", "long", "register", "restrict", "return", "short", "signed", "sizeof",
  "static", "struct", "switch", "typedef", "union", "unsigned", "void",
  "volatile", "while", "bool", "true", "false", "uint8_t", "uint16_t",
  "uint32_t", "int8_t", "int16_t", "int32_t", "size_t",
];

const AVR_C_SNIPPETS = [
  {
    label: "main",
    detail: "AVR main() skeleton",
    documentation: "Create a complete `main` function with an infinite loop.",
    insertText:
      "int main(void) {\n\t${1:/* initialization */}\n\n\twhile (1) {\n\t\t${0}\n\t}\n}",
  },
  {
    label: "while1",
    detail: "Infinite while(1) loop",
    documentation: "Infinite loop used in embedded programs.",
    insertText: "while (1) {\n\t${0}\n}",
  },
  {
    label: "for",
    detail: "for loop",
    documentation: "Standard for loop.",
    insertText:
      "for (${1:uint8_t} ${2:i} = 0; ${2:i} < ${3:count}; ${2:i}++) {\n\t${0}\n}",
  },
  {
    label: "if",
    detail: "if statement",
    documentation: "If statement block.",
    insertText: "if (${1:condition}) {\n\t${0}\n}",
  },
  {
    label: "ifelse",
    detail: "if / else statement",
    documentation: "If / else block.",
    insertText: "if (${1:condition}) {\n\t${2}\n} else {\n\t${0}\n}",
  },
  {
    label: "switch",
    detail: "switch statement",
    documentation: "Switch statement block.",
    insertText:
      "switch (${1:value}) {\n\tcase ${2:0}:\n\t\t${3:break;}\n\tdefault:\n\t\t${0}\n}",
  },
  {
    label: "isr",
    detail: "Interrupt Service Routine (ISR)",
    documentation:
      "Define an interrupt handler. Requires `#include <avr/interrupt.h>`.",
    insertText: "ISR(${1:USART_RX_vect}) {\n\t${0}\n}",
  },
  {
    label: "include_io",
    detail: "#include <avr/io.h>",
    documentation: "Include AVR I/O register definitions.",
    insertText: '#include <avr/io.h>',
  },
  {
    label: "include_delay",
    detail: "#include <util/delay.h>",
    documentation:
      "Include `_delay_ms()` / `_delay_us()` helpers (remember to define `F_CPU`).",
    insertText: '#include <util/delay.h>',
  },
  {
    label: "include_interrupt",
    detail: "#include <avr/interrupt.h>",
    documentation: "Include interrupt macros (`ISR`, `sei`, `cli`).",
    insertText: '#include <avr/interrupt.h>',
  },
  {
    label: "delay_ms",
    detail: "_delay_ms(ms)",
    documentation:
      "Busy-wait delay in milliseconds. Requires `<util/delay.h>` and `F_CPU`.",
    insertText: "_delay_ms(${1:100});",
  },
  {
    label: "delay_us",
    detail: "_delay_us(us)",
    documentation:
      "Busy-wait delay in microseconds. Requires `<util/delay.h>` and `F_CPU`.",
    insertText: "_delay_us(${1:100});",
  },
  {
    label: "bit_set",
    detail: "Set an I/O pin high",
    documentation: "Set a bit in a PORT register.",
    insertText: "PORT${1:B} |= (1 << ${2:PB0});",
  },
  {
    label: "bit_clear",
    detail: "Clear an I/O pin (low)",
    documentation: "Clear a bit in a PORT register.",
    insertText: "PORT${1:B} &= ~(1 << ${2:PB0});",
  },
  {
    label: "bit_toggle",
    detail: "Toggle an I/O pin",
    documentation: "Toggle a bit in a PORT register.",
    insertText: "PORT${1:B} ^= (1 << ${2:PB0});",
  },
  {
    label: "bit_read",
    detail: "Read an input pin",
    documentation: "Check whether an input pin is high.",
    insertText: "if (PIN${1:B} & (1 << ${2:PB0})) {\n\t${0}\n}",
  },
  {
    label: "io_output",
    detail: "Configure a pin as output",
    documentation: "Set a DDR bit to make a pin an output, then drive it high.",
    insertText:
      "DDR${1:B} |= (1 << ${2:PB0});\nPORT${1:B} |= (1 << ${2:PB0});",
  },
  {
    label: "io_input_pullup",
    detail: "Configure a pin as input with pull-up",
    documentation:
      "Set a DDR bit to input and enable the internal pull-up resistor.",
    insertText: "DDR${1:B} &= ~(1 << ${2:PB0});\nPORT${1:B} |= (1 << ${2:PB0});",
  },
  {
    label: "enum",
    detail: "enum definition",
    documentation: "Define an enumeration.",
    insertText: "typedef enum {\n\t${1:STATE_IDLE},\n\t${0}\n} ${2:State};",
  },
  {
    label: "struct",
    detail: "struct definition",
    documentation: "Define a structure.",
    insertText: "typedef struct {\n\t${0}\n} ${1:Name};",
  },
];

/** Curated AVR registers / macros for autocomplete even before a toolchain header is loaded. */
const AVR_KNOWN_MACROS = [
  "DDRB", "DDRC", "DDRD", "PORTB", "PORTC", "PORTD", "PINB", "PINC", "PIND",
  "DDRA", "PORTA", "PINA",
  "PB0", "PB1", "PB2", "PB3", "PB4", "PB5", "PB6", "PB7",
  "PC0", "PC1", "PC2", "PC3", "PC4", "PC5", "PC6", "PC7",
  "PD0", "PD1", "PD2", "PD3", "PD4", "PD5", "PD6", "PD7",
  "PA0", "PA1", "PA2", "PA3", "PA4", "PA5", "PA6", "PA7",
  "SREG", "SPL", "SPH", "MCUCR", "GICR", "GIFR", "TIMSK", "TIFR",
  "TCCR0A", "TCCR0B", "TCNT0", "OCR0A", "OCR0B",
  "TCCR1A", "TCCR1B", "TCNT1", "OCR1A", "OCR1B", "ICR1",
  "TCCR2A", "TCCR2B", "TCNT2", "OCR2A", "OCR2B",
  "UCSR0A", "UCSR0B", "UCSR0C", "UBRR0", "UDR0",
  "ADMUX", "ADCSRA", "ADCH", "ADCL",
  "WGM00", "WGM01", "WGM10", "WGM11", "WGM12", "WGM13",
  "CS00", "CS01", "CS02", "CS10", "CS11", "CS12",
  "TOIE0", "TOIE1", "OCIE0A", "OCIE1A", "RXCIE0", "TXCIE0", "UDRIE0", "RXEN0", "TXEN0",
  "ADEN", "ADSC", "ADPS0", "ADPS1", "ADPS2", "REFS0", "REFS1", "MUX0",
  "RXEN", "TXEN", "UCSZ0", "UCSZ1", "UCSZ2", "RXCIE", "UDRIE", "UDR0",
  "HIGH", "LOW", "INPUT", "OUTPUT", "INPUT_PULLUP",
];

const AVR_BUILTINS = [
  { label: "_delay_ms", detail: "avr-libc function", documentation: "Busy-wait for the given number of milliseconds. Requires `#include <util/delay.h>` and `F_CPU`.", insertText: "_delay_ms(${1:ms});", snippet: true },
  { label: "_delay_us", detail: "avr-libc function", documentation: "Busy-wait for the given number of microseconds. Requires `#include <util/delay.h>` and `F_CPU`.", insertText: "_delay_us(${1:us});", snippet: true },
  { label: "sei", detail: "avr-libc / interrupt", documentation: "Enable global interrupts (`SREG |= (1 << 7)`).", insertText: "sei();", snippet: true },
  { label: "cli", detail: "avr-libc / interrupt", documentation: "Disable global interrupts.", insertText: "cli();", snippet: true },
  { label: "_BV", detail: "avr-libc macro", documentation: "Bit value macro: `_BV(bit)` expands to `(1 << (bit))`.", insertText: "_BV(${1:bit})", snippet: true },
  { label: "bit_is_set", detail: "avr-libc macro", documentation: "Check if a bit is set in a register.", insertText: "bit_is_set(${1:register}, ${2:bit})", snippet: true },
  { label: "bit_is_clear", detail: "avr-libc macro", documentation: "Check if a bit is clear in a register.", insertText: "bit_is_clear(${1:register}, ${2:bit})", snippet: true },
  { label: "loop_until_bit_is_set", detail: "avr-libc macro", documentation: "Wait until a bit in a register becomes set.", insertText: "loop_until_bit_is_set(${1:register}, ${2:bit});", snippet: true },
  { label: "loop_until_bit_is_clear", detail: "avr-libc macro", documentation: "Wait until a bit in a register becomes clear.", insertText: "loop_until_bit_is_clear(${1:register}, ${2:bit});", snippet: true },
  { label: "ISR", detail: "avr-libc macro", documentation: "Interrupt Service Routine definition.", insertText: "ISR(${1:vector}) {\n\t${0}\n}", snippet: true },
  { label: "pgm_read_byte", detail: "avr/pgmspace.h", documentation: "Read a byte from flash / program memory.", insertText: "pgm_read_byte(${1:address})", snippet: true },
  { label: "pgm_read_word", detail: "avr/pgmspace.h", documentation: "Read a word from flash / program memory.", insertText: "pgm_read_word(${1:address})", snippet: true },
  { label: "PROGMEM", detail: "avr/pgmspace.h", documentation: "Place data in program memory (flash).", insertText: "PROGMEM", snippet: false },
  { label: "F_CPU", detail: "Clock frequency macro", documentation: "CPU clock frequency in Hz, used by `<util/delay.h>` and baud-rate calculations.", insertText: "F_CPU", snippet: false },
];

function makeCodeCompletions(document, position) {
  const wordRange = document.getWordRangeAtPosition(position, /[A-Za-z_]\w*/);
  const prefix = wordRange ? document.getText(wordRange) : "";
  const items = [];

  for (let i = 0; i < AVR_C_SNIPPETS.length; i++) {
    const snippet = AVR_C_SNIPPETS[i];
    const item = new vscode.CompletionItem(
      snippet.label,
      vscode.CompletionItemKind.Snippet
    );
    item.detail = snippet.detail;
    item.documentation = new vscode.MarkdownString(snippet.documentation);
    item.insertText = new vscode.SnippetString(snippet.insertText);
    item.sortText = `0${String(i).padStart(3, "0")}`;
    if (wordRange && prefix) {
      item.range = wordRange;
      item.filterText = snippet.label;
    }
    items.push(item);
  }

  for (const builtin of AVR_BUILTINS) {
    const item = new vscode.CompletionItem(
      builtin.label,
      builtin.snippet
        ? vscode.CompletionItemKind.Snippet
        : vscode.CompletionItemKind.Constant
    );
    item.detail = builtin.detail;
    item.documentation = new vscode.MarkdownString(builtin.documentation);
    item.insertText = builtin.snippet
      ? new vscode.SnippetString(builtin.insertText)
      : builtin.insertText;
    item.sortText = `1${builtin.label}`;
    items.push(item);
  }

  // AVR register / bit names: curated list + symbols from the selected device header.
  const seen = new Set();
  const pushMacro = (name, fromHeader) => {
    if (seen.has(name)) return;
    if (prefix && !name.toLowerCase().startsWith(prefix.toLowerCase())) return;
    seen.add(name);
    const item = new vscode.CompletionItem(name, vscode.CompletionItemKind.Variable);
    item.detail = fromHeader ? "AVR device symbol" : "AVR register / bit";
    item.sortText = `2${name}`;
    items.push(item);
  };

  // Avoid dumping every macro into an empty completion list; only filter by prefix
  // when the user has started typing, otherwise show the curated common ones.
  const headerSymbols = getDeviceSymbols();
  if (prefix) {
    for (const name of AVR_KNOWN_MACROS) pushMacro(name, false);
    for (const name of headerSymbols) pushMacro(name, true);
  } else {
    for (const name of AVR_KNOWN_MACROS) {
      seen.add(name);
      const item = new vscode.CompletionItem(
        name,
        vscode.CompletionItemKind.Variable
      );
      item.detail = "AVR register / bit";
      item.sortText = `2${name}`;
      items.push(item);
    }
  }

  for (const keyword of C_KEYWORDS) {
    if (prefix && !keyword.startsWith(prefix)) continue;
    const item = new vscode.CompletionItem(
      keyword,
      vscode.CompletionItemKind.Keyword
    );
    item.sortText = `3${keyword}`;
    items.push(item);
  }

  // Local symbols from the active document (#define / functions / labels)
  const text = document.getText();
  const localDefineRe = /^\s*#\s*define\s+([A-Za-z_]\w*)/gm;
  const localFuncRe = /^[ \t]*(?:static\s+|inline\s+|extern\s+)*[A-Za-z_]\w*(?:\s*\*)?\s+([A-Za-z_]\w*)\s*\([^\n;]*\)\s*\{/gm;
  const addLocal = (name) => {
    if (!name || seen.has(name)) return;
    if (prefix && !name.toLowerCase().startsWith(prefix.toLowerCase())) return;
    seen.add(name);
    const item = new vscode.CompletionItem(
      name,
      vscode.CompletionItemKind.Function
    );
    item.detail = "Symbol in this file";
    item.sortText = `1${name}`;
    items.push(item);
  };
  let m;
  while ((m = localDefineRe.exec(text))) addLocal(m[1]);
  while ((m = localFuncRe.exec(text))) addLocal(m[1]);

  return items;
}

// ---------------------------------------------------------------------------
// AVR Assembly completions
// ---------------------------------------------------------------------------

const ASM_INSTRUCTIONS = [
  ["nop", "No operation"],
  ["rjmp", "Relative jump"],
  ["ijmp", "Indirect jump to Z"],
  ["eijmp", "Extended indirect jump"],
  ["jmp", "Jump to address"],
  ["rcall", "Relative call"],
  ["icall", "Indirect call to Z"],
  ["eicall", "Extended indirect call"],
  ["call", "Call subroutine"],
  ["ret", "Return from subroutine"],
  ["reti", "Return from interrupt"],
  ["ldi", "Load immediate into register (r16-r31)"],
  ["mov", "Copy register"],
  ["movw", "Copy register pair"],
  ["lds", "Load direct from SRAM"],
  ["sts", "Store direct to SRAM"],
  ["ld", "Load indirect"],
  ["st", "Store indirect"],
  ["ldd", "Load indirect with displacement"],
  ["std", "Store indirect with displacement"],
  ["lpm", "Load program memory"],
  ["elpm", "Extended load program memory"],
  ["spm", "Store program memory"],
  ["in", "Load from I/O space"],
  ["out", "Store to I/O space"],
  ["push", "Push register onto stack"],
  ["pop", "Pop register from stack"],
  ["add", "Add without carry"],
  ["adc", "Add with carry"],
  ["adiw", "Add immediate to word"],
  ["sub", "Subtract without carry"],
  ["subi", "Subtract immediate"],
  ["sbc", "Subtract with carry"],
  ["sbci", "Subtract immediate with carry"],
  ["sbiw", "Subtract immediate from word"],
  ["mul", "Multiply unsigned"],
  ["muls", "Multiply signed"],
  ["mulsu", "Multiply signed with unsigned"],
  ["fmul", "Fractional multiply unsigned"],
  ["fmuls", "Fractional multiply signed"],
  ["fmulsu", "Fractional multiply signed with unsigned"],
  ["and", "Logical AND"],
  ["andi", "Logical AND with immediate"],
  ["or", "Logical OR"],
  ["ori", "Logical OR with immediate"],
  ["eor", "Exclusive OR"],
  ["com", "One's complement"],
  ["neg", "Two's complement"],
  ["sbr", "Set bits in register"],
  ["cbr", "Clear bits in register"],
  ["inc", "Increment"],
  ["dec", "Decrement"],
  ["tst", "Test for zero or minus"],
  ["clr", "Clear register"],
  ["ser", "Set register to 0xFF"],
  ["cp", "Compare"],
  ["cpc", "Compare with carry"],
  ["cpi", "Compare with immediate"],
  ["cpse", "Compare, skip if equal"],
  ["sbrc", "Skip if bit in register is cleared"],
  ["sbrs", "Skip if bit in register is set"],
  ["sbi", "Set bit in I/O register"],
  ["cbi", "Clear bit in I/O register"],
  ["sbic", "Skip if bit in I/O register is cleared"],
  ["sbis", "Skip if bit in I/O register is set"],
  ["breq", "Branch if equal (Z=1)"],
  ["brne", "Branch if not equal (Z=0)"],
  ["brcs", "Branch if carry set (C=1)"],
  ["brcc", "Branch if carry cleared (C=0)"],
  ["brsh", "Branch if same or higher (C=0)"],
  ["brlo", "Branch if lower (C=1)"],
  ["brmi", "Branch if minus (N=1)"],
  ["brpl", "Branch if plus (N=0)"],
  ["brge", "Branch if greater or equal (signed)"],
  ["brlt", "Branch if less than (signed)"],
  ["brhs", "Branch if half carry set"],
  ["brhc", "Branch if half carry cleared"],
  ["brts", "Branch if T flag set"],
  ["brtc", "Branch if T flag cleared"],
  ["brvs", "Branch if overflow set"],
  ["brvc", "Branch if overflow cleared"],
  ["brie", "Branch if interrupt enabled"],
  ["brid", "Branch if interrupt disabled"],
  ["brbs", "Branch if status bit set"],
  ["brbc", "Branch if status bit cleared"],
  ["lsl", "Logical shift left"],
  ["lsr", "Logical shift right"],
  ["rol", "Rotate left through carry"],
  ["ror", "Rotate right through carry"],
  ["asr", "Arithmetic shift right"],
  ["swap", "Swap nibbles"],
  ["bld", "Bit load from T flag"],
  ["bst", "Bit store into T flag"],
  ["bset", "Set status flag"],
  ["bclr", "Clear status flag"],
  ["sec", "Set carry"], ["clc", "Clear carry"],
  ["sez", "Set zero"], ["clz", "Clear zero"],
  ["sen", "Set negative"], ["cln", "Clear negative"],
  ["sev", "Set overflow"], ["clv", "Clear overflow"],
  ["ses", "Set sign"], ["cls", "Clear sign"],
  ["seh", "Set half carry"], ["clh", "Clear half carry"],
  ["set", "Set T flag"], ["clt", "Clear T flag"],
  ["sei", "Set global interrupt enable"], ["cli", "Clear global interrupt enable"],
  ["sleep", "Sleep mode"],
  ["wdr", "Watchdog reset"],
  ["break", "Break (debug)"],
  ["xch", "Exchange register with memory"],
  ["las", "Load and set"],
  ["lac", "Load and clear"],
  ["lat", "Load and toggle"],
];

const ASM_DIRECTIVES = [
  [".include", 'Include another assembly file'],
  [".device", "Define target device"],
  [".org", "Set location counter"],
  [".equ", "Define symbol constant"],
  [".set", "Define or redefine symbol"],
  [".def", "Define register alias"],
  [".undef", "Undefine register alias"],
  [".byte", "Emit bytes"],
  [".db", "Emit bytes"],
  [".word", "Emit words"],
  [".dw", "Emit words"],
  [".long", "Emit 32-bit values"],
  [".ascii", "Emit ASCII string"],
  [".asciz", "Emit null-terminated ASCII string"],
  [".section", "Switch section"],
  [".cseg", "Switch to code segment"],
  [".dseg", "Switch to data segment"],
  [".eseg", "Switch to EEPROM segment"],
  [".macro", "Begin macro definition"],
  [".endm", "End macro definition"],
  [".if", "Conditional assembly"],
  [".ifdef", "Conditional assembly if defined"],
  [".ifndef", "Conditional assembly if not defined"],
  [".else", "Conditional assembly else"],
  [".endif", "End conditional assembly"],
  [".global", "Export symbol"],
  [".extern", "Import external symbol"],
  [".list", "Enable listing"],
  [".nolist", "Disable listing"],
];

const ASM_SNIPPETS = [
  {
    label: "template",
    detail: "AVR assembly program skeleton",
    insertText:
      '.include "${1:m328pdef.inc}"\n\n.def ${2:tmp} = r16\n\n.org 0x0000\n\trjmp main\n\nmain:\n\t${0}\n\trjmp main\n',
  },
  {
    label: "include",
    detail: ".include directive",
    insertText: '.include "${1:file.inc}"',
  },
  {
    label: "org",
    detail: ".org directive",
    insertText: ".org ${1:0x0000}",
  },
  {
    label: "delay",
    detail: "Simple delay loop",
    insertText:
      "ldi\t${1:r16}, ${2:0xFF}\n${3:delay_loop}:\n\tdec\t${1:r16}\n\tbrne\t${3:delay_loop}",
  },
  {
    label: "isr",
    detail: "Interrupt vector entry",
    insertText:
      ".org\t${1:0x0002}\n\trjmp\t${2:ISR_Handler}\n\n${2:ISR_Handler}:\n\t${0}\n\treti",
  },
  {
    label: "forloop",
    detail: "Counted loop with register",
    insertText:
      "ldi\t${1:r16}, ${2:10}\n${3:loop}:\n\t${0}\n\tdec\t${1:r16}\n\tbrne\t${3:loop}",
  },
];

function makeAsmCompletions(document, position) {
  const wordRange = document.getWordRangeAtPosition(position, /[.A-Za-z_]\w*/);
  const prefix = wordRange ? document.getText(wordRange) : "";
  const items = [];

  for (const [label, detail] of ASM_INSTRUCTIONS) {
    if (prefix && !label.startsWith(prefix.toLowerCase())) continue;
    const item = new vscode.CompletionItem(
      label,
      vscode.CompletionItemKind.Keyword
    );
    item.detail = detail;
    item.sortText = `1${label}`;
    items.push(item);
  }

  for (const [label, detail] of ASM_DIRECTIVES) {
    if (prefix && !label.startsWith(prefix.toLowerCase())) continue;
    const item = new vscode.CompletionItem(
      label,
      vscode.CompletionItemKind.Keyword
    );
    item.detail = detail;
    item.sortText = `0${label}`;
    items.push(item);
  }

  for (const snippet of ASM_SNIPPETS) {
    const item = new vscode.CompletionItem(
      snippet.label,
      vscode.CompletionItemKind.Snippet
    );
    item.detail = snippet.detail;
    item.insertText = new vscode.SnippetString(snippet.insertText);
    item.sortText = `0${snippet.label}`;
    items.push(item);
  }

  for (let i = 0; i <= 31; i++) {
    const reg = `r${i}`;
    if (prefix && !reg.startsWith(prefix.toLowerCase())) continue;
    const item = new vscode.CompletionItem(reg, vscode.CompletionItemKind.Variable);
    item.detail = "Register";
    item.sortText = `2${reg}`;
    items.push(item);
  }
  for (const reg of ["XL", "XH", "YL", "YH", "ZL", "ZH", "SREG", "SPL", "SPH"]) {
    if (prefix && !reg.toLowerCase().startsWith(prefix.toLowerCase())) continue;
    const item = new vscode.CompletionItem(reg, vscode.CompletionItemKind.Variable);
    item.detail = "AVR register";
    item.sortText = `2${reg}`;
    items.push(item);
  }

  // Labels defined in the current file
  const text = document.getText();
  const labelRe = /^\s*([A-Za-z_][\w]*)\s*:/gm;
  const seen = new Set();
  let match;
  while ((match = labelRe.exec(text))) {
    const label = match[1];
    if (seen.has(label)) continue;
    if (prefix && !label.toLowerCase().startsWith(prefix.toLowerCase())) continue;
    seen.add(label);
    const item = new vscode.CompletionItem(
      label,
      vscode.CompletionItemKind.Function
    );
    item.detail = "Label in this file";
    item.sortText = `1${label}`;
    items.push(item);
  }

  return items;
}

// ---------------------------------------------------------------------------
// Provider registration
// ---------------------------------------------------------------------------

function provideAvrC(document, position, _token, context) {
  const line = document.lineAt(position.line).text;
  const linePrefix = line.slice(0, position.character);
  const trimmed = linePrefix.trimStart();

  const includeMatch = /^\s*#\s*include\s*([<"])([^>"]*)$/.exec(linePrefix);
  if (includeMatch) {
    const opening = includeMatch[1];
    const typed = includeMatch[2];
    const startChar = position.character - typed.length;
    const range = new vscode.Range(
      position.line,
      startChar,
      position.line,
      position.character
    );
    if (opening === "<") {
      return {
        isIncomplete: false,
        items: toolchainIncludeItems(typed, range, ">"),
      };
    }
    return {
      isIncomplete: false,
      items: workspaceIncludeItems(document, typed, range, '"'),
    };
  }

  // Do not pop code completions right after an include opening character.
  if (context && (context.triggerCharacter === "<" || context.triggerCharacter === '"')) {
    return undefined;
  }

  // Skip obvious comments.
  if (
    trimmed.startsWith("//") ||
    trimmed.startsWith("*") ||
    trimmed.startsWith("/*")
  ) {
    return undefined;
  }

  return {
    isIncomplete: false,
    items: makeCodeCompletions(document, position),
  };
}

function provideAsm(document, position) {
  const line = document.lineAt(position.line).text;
  const linePrefix = line.slice(0, position.character);
  if (linePrefix.trimStart().startsWith(";")) return undefined;
  return {
    isIncomplete: false,
    items: makeAsmCompletions(document, position),
  };
}

const cProvider = vscode.languages.registerCompletionItemProvider(
  C_SELECTOR,
  { provideCompletionItems: provideAvrC },
  "<",
  '"'
);

const asmProvider = vscode.languages.registerCompletionItemProvider(
  ASM_SELECTOR,
  { provideCompletionItems: provideAsm },
  "."
);

module.exports = {
  cProvider,
  asmProvider,
  defaultCompletions: cProvider,
  clearFileListCache,
};
