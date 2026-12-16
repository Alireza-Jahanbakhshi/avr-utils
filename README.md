# AVR Utils

[![VS Code](https://img.shields.io/badge/VS%20Code-%5E1.75.0-007ACC?logo=visualstudiocode&logoColor=white)](https://code.visualstudio.com/)
[![Version](https://img.shields.io/badge/version-0.3.2-2dd4bf)](package.json)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

A complete AVR development toolkit for Visual Studio Code. Build firmware for AVR microcontrollers, upload it over common programmers, monitor serial output, and write code with AVR-aware completions and diagnostics - without leaving the editor.

This release rebuilds and extends the original AVR Utils extension structure with faster compilation, cached language tooling, a redesigned serial monitor, and safer flashing.

![AVR Utils overview](assets/readme/hero.png)

## Highlights in 0.3.2

- **Faster builds** - single-pass `avr-gcc` compile + link, direct process spawning without a shell, and `avr-objcopy` HEX generation.
- **Faster editor tooling** - cached toolchain header listings, cached source/header file scans, and cached symbol parsing for Go to Definition.
- **Smarter uploads** - verifies avrdude results correctly, removes duplicate output, and detects MCU signature mismatches with a one-click switch, rebuild, and upload flow.
- **Serial Monitor re-enabled** - fully rewritten theme-aware webview with port discovery, baud selection, timestamps, TX/RX styling, pause, and live data rate.
- **Rich IntelliSense** - AVR C snippets, register and bit completions, libc helpers, include completion, and AVR Assembly completions.
- **Better diagnostics** - compiler errors and warnings mapped to the Problems panel, plus a dedicated AVR Utils output channel.

## Features

### Projects

- Create a new AVR project with a ready-to-build `main.c` and `.vscode/avr_project.json`.
- Open and work with projects created in Microchip Studio / Atmel Studio, including redundant project folders.
- Project settings such as MCU, programmer, port, and serial preferences are stored per project.

### Build

![Build and upload pipeline](assets/readme/build-upload.png)

- Compiles the active `.c` file and links it to an ELF in one `avr-gcc` pass.
- Converts the ELF to Intel HEX with `avr-objcopy`.
- Supports AVR Assembly sources with `avr-as`.
- Build output is written to `Debug/<project>.elf` and `Debug/<project>.hex` (or the redundant project folder for Microchip Studio projects).
- Full build log is available in the **AVR Utils** output channel.
- Errors and warnings appear in the **Problems** panel.
- Status bar shows build progress, success, or failure.

### Upload

- Uploads the generated HEX file using `avrdude`.
- Saves programmer, port, MCU, and fuse settings in `.vscode/avr_project.json`.
- Detects a missing bundled avrdude and offers to download it automatically or use the system installation.
- Lists detected serial ports when selecting a programmer port.
- Supports common programmers including:

```text
usbasp, avrisp2, avrisp, arduino, usbtiny, stk500v1, stk500v2, wiring,
dragon_isp, dragon_dw, jtag1, jtag2, pickit2, ponyser, buspirate
```

- **MCU signature mismatch handling** - if avrdude reports a different chip than the selected device, the extension offers to switch to the detected MCU, rebuild the firmware for that target, and upload again.

### Serial Monitor

![Serial Monitor interface](assets/readme/serial-monitor.png)

Open the Serial Monitor beside the editor from the command palette, editor title bar, or status bar.

- Select a detected serial port or enter a custom port.
- Choose baud rate from 300 to 1,000,000.
- Connect and disconnect without closing the panel.
- Line ending options: None, Newline, Carriage Return, Both NL & CR.
- Auto-scroll and timestamp toggles.
- Pause and resume incoming data.
- Clear output and send history with Up/Down arrow keys.
- TX and RX lines are visually distinguished.
- Live lines-per-second indicator.
- Handles `\n`, `\r`, and `\r\n` line endings, including split packets and partial lines without a newline.
- Theme-aware styling that follows the active VS Code theme.
- Serial settings are saved per project.

### IntelliSense and Navigation

![IntelliSense and snippets](assets/readme/intellisense.png)

**AVR C**

- Snippets for `main`, `while(1)`, `for`, `if`, `if/else`, `switch`, `ISR`, delays, includes, pin setup, bit set/clear/toggle/read, structs, and enums.
- AVR register and bit-name completion, including symbols parsed from the selected MCU header.
- avr-libc helpers such as `_delay_ms`, `_delay_us`, `sei`, `cli`, `_BV`, `bit_is_set`, `pgm_read_byte`, and `PROGMEM`.
- Local `#define`, function, and typedef symbols.
- `#include <...>` completion for toolchain headers and `#include "..."` completion for workspace/local headers.
- Clickable include links.
- Go to Definition for device header symbols, included workspace headers, and symbols in the current file.

**AVR Assembly**

- Full AVR instruction completion with descriptions.
- Assembler directives, registers, local labels, and program templates.
- Improved syntax highlighting for instructions, directives, labels, registers, numbers, strings, and comments.
- Language configuration for `;` comments and pairs.

### Status Bar and Commands

The status bar shows quick actions while editing AVR files: **Build**, **Upload**, device selector, and **Serial**.

| Command | Keybinding | Description |
| --- | --- | --- |
| `AVR Utils: Create New Project` | - | Create a new AVR project |
| `AVR Utils: Open Microchip Project` | - | Open a Microchip Studio / Atmel Studio project |
| `AVR Utils: Build/Compile` | `F4` | Compile the active source file |
| `AVR Utils: Upload to Microcontroller` | `F5` | Build and upload using saved settings |
| `AVR Utils: Change Upload settings & Upload` | `Alt` + Upload | Configure programmer/port and upload |
| `AVR Utils: Select Device` | - | Choose the target AVR MCU |
| `AVR Utils: Open Serial Monitor` | - | Open the serial monitor panel |
| `AVR Utils: Download Toolchain` | - | Download and extract the AVR toolchain |

### Settings

| Setting | Default | Description |
| --- | --- | --- |
| `avr-utils.toolchain.path` | `~\Documents\AVR Utils\toolchain` | Path to the AVR toolchain containing `bin/avr-gcc` |
| `avr-utils.build.optimization` | `-Os` | Optimization flag passed to `avr-gcc` (`-Os`, `-O0`, `-O1`, `-O2`, `-O3`) |
| `avr-utils.build.extraFlags` | `["-Wall"]` | Extra flags passed to `avr-gcc`, for example `-DF_CPU=16000000UL` |
| `avr-utils.serial.defaultBaudRate` | `9600` | Default serial monitor baud rate |
| `avr-utils.serial.defaultPort` | `""` | Default serial port, for example `COM3` or `/dev/ttyUSB0` |
| `avr-utils.serial.lineEnding` | `Newline` | Line ending appended to sent data |
| `avr-utils.serial.timestamps` | `false` | Show timestamps in serial output |

## Installation

### From VSIX

Build or download `avr_utils.vsix`, then run:

```bash
code --install-extension avr_utils.vsix
```

Or in VS Code open **Extensions**, click the `...` menu, and choose **Install from VSIX...**.

### Requirements

- Visual Studio Code `^1.75.0`.
- AVR toolchain with `avr-gcc`, `avr-as`, and `avr-objcopy`.
- `avrdude` for uploading (the extension can download it into the toolchain `bin` directory).

## Project Structure

![Extension architecture](assets/readme/architecture.png)

```text
avr-utils/
|-- src/
|   |-- extension.js                 # Activation, context tracking, lifecycle events
|   |-- registerCommands.js          # Registers all extension commands
|   |-- registerProviders.js         # Registers completion, definition, link, diagnostics providers
|   |-- commands/
|   |   |-- build/
|   |   |   |-- compile.js           # Build precondition checks and flow
|   |   |   |-- upload.js            # Upload flow, avrdude invocation, MCU mismatch recovery
|   |   |-- device/
|   |   |   |-- select.js            # Device quick pick and project config loading
|   |   |   |-- serialMonitor.js     # Serial monitor webview, port I/O, settings
|   |   |-- project/
|   |   |   |-- create.js            # Project scaffolding
|   |   |   |-- open.js              # Microchip Studio project import
|   |   |-- tools/
|   |       |-- runCompiler.js       # avr-gcc / avr-as / avr-objcopy process runner
|   |       |-- runAvrdude.js        # avrdude process runner
|   |       |-- getToolchain.js      # Toolchain download and extraction
|   |       |-- getAvrdude.js        # avrdude download and extraction
|   |-- core/
|   |   |-- contextManager.js        # Extension context access
|   |   |-- workspaceManager.js      # Active workspace tracking
|   |   |-- deviceManager.js         # Selected MCU state
|   |-- providers/
|   |   |-- completionsProvider.js   # AVR C and assembly completions/snippets
|   |   |-- definitionProvider.js    # Cached Go to Definition
|   |   |-- diagnosticsProvider.js   # Compiler output to VS Code diagnostics
|   |   |-- documentLinkProvider.js  # Clickable #include paths
|   |-- services/
|   |   |-- storageService.js        # Cached settings management
|   |-- ui/
|   |   |-- statusBar.js             # Build, upload, device, serial actions
|   |   |-- outputChannel.js         # AVR Utils output channel
|   |-- util/
|   |   |-- constants.js             # Device database helpers, build paths, caches
|   |   |-- toolchain.js             # Toolchain paths, detection, validation
|   |   |-- fileSystem.ts            # Project config persistence and deep merge
|   |   |-- serialPorts.js           # Serial port discovery
|   |   |-- download.js              # Download helpers and redirects
|   |   |-- decompression.js         # ZIP / tar.gz extraction
|   |   |-- events.js                # Internal extension events
|   |-- storage/
|       |-- device_and_file.json     # MCU to device header mapping
|-- syntax/
|   |-- avr-c.json                   # AVR C grammar
|   |-- asm.json                     # AVR assembly grammar
|   |-- extra-config.json            # AVR C language configuration
|   |-- asm-config.json              # Assembly language configuration
|-- assets/
|   |-- icons/                       # Extension icons
|   |-- readme/                      # README diagrams and visuals
|-- dist/
|   |-- extension.js                 # Bundled extension entry (generated)
|   |-- storage/                     # Runtime device database
|-- esbuild.js                       # Bundle configuration
|-- package.json                     # Extension manifest and settings
```

## Development

```bash
# Install dependencies
npm install

# Build the extension bundle
npm run build

# Watch mode with source maps
npm run esbuild-watch

# Package the VSIX as avr_utils.vsix
npm run pack
```

The extension is bundled with esbuild. Native SerialPort modules are kept external and included in the VSIX through production dependencies.

## Credits

- Original AVR Utils authors: [Alireza Jahanbakhshi](https://github.com/Alireza-Jahanbakhshi) and [Daniel Strong Agani](https://github.com/StrongTheDev).
- This release is developed on top of the original AVR Utils extension architecture with performance, IntelliSense, upload reliability, documentation, and UI improvements.

## License

[MIT](LICENSE)
