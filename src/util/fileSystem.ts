const fs = require("fs");
const path = require("path");
const { events, ExtensionEvents } = require("./events");
const { getWorkspace, getWorkspaceFolderPath } = require("../core/workspaceManager");
const { getSetting } = require("../services/storageService");

/**
 * @param {Object} objectToSave - The JSON object to save or update.
 * @param {string} jsonFilePath - A JSON file path to save the JSON object to.
 */
function saveOrUpdateJSONObject(objectToSave: object, jsonFilePath: string) {
  if (!objectToSave || !jsonFilePath) return;

  let oldObject: any = {};
  try {
    if (fs.existsSync(jsonFilePath)) {
      oldObject = JSON.parse(fs.readFileSync(jsonFilePath, "utf8")) || {};
    }
  } catch (_) {
    oldObject = {};
  }

  // Preserve nested settings while updating them.
  const newObject: any = { ...oldObject, ...objectToSave };
  for (const nestedKey of ["uploadSettings", "serialSettings"]) {
    const incoming = (objectToSave as any)[nestedKey];
    if (incoming && typeof incoming === "object" && !Array.isArray(incoming)) {
      newObject[nestedKey] = { ...(oldObject[nestedKey] || {}), ...incoming };
    }
  }

  try {
    fs.mkdirSync(path.dirname(jsonFilePath), { recursive: true });
    fs.writeFileSync(jsonFilePath, JSON.stringify(newObject, null, 2), "utf8");
  } catch (err) {
    console.error("Failed to save AVR project config:", err);
  }
  return newObject;
}

/** The avr_project.json fields */
export class ProjectSettings {
  mcu?: string;
  isAssembly?: boolean;
  uploadSettings?: {
    port?: string;
    programmer?: string;
    fuse?: object;
  };
  serialSettings?: {
    port?: string;
    baudrate?: string;
    lineEnding?: string;
    timestamps?: boolean;
  };
}

events.on(
  ExtensionEvents.DEVICE_SELECTED,
  (mcu: string, isAssembly: boolean) => {
    if (!getWorkspace() || !mcu) return;
    saveOrUpdateProjectConfig({ mcu, isAssembly });
  }
);

function projectConfigPath() {
  return path.join(getWorkspaceFolderPath(), ".vscode", "avr_project.json");
}

export function saveOrUpdateProjectConfig(
  config: ProjectSettings
): ProjectSettings {
  if (!getWorkspace()) return config;
  return saveOrUpdateJSONObject(config, projectConfigPath());
}

export function loadProjectConfig(): ProjectSettings {
  if (!getWorkspace()) return {};
  const pathToAvrUtilsFile = projectConfigPath();
  let projectConfig: any = {};
  try {
    if (fs.existsSync(pathToAvrUtilsFile)) {
      projectConfig = JSON.parse(fs.readFileSync(pathToAvrUtilsFile, "utf8")) || {};
    }
  } catch (err) {
    console.error("Failed to read AVR project config:", err);
    projectConfig = {};
  }
  // handle the older api
  if (projectConfig.avrDevice) {
    projectConfig.mcu = projectConfig.avrDevice;
  }
  if (!projectConfig.isAssembly) {
    projectConfig.isAssembly = false;
  }
  return projectConfig;
}

export const getExtensionRootPath = () => getSetting("extensionRootPath");
