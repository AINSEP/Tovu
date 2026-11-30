import { app } from "electron";
import { installWebsiteSharedRuntime } from "../website-shared-runtime.ts";

// A static main import links its website dependencies before this body can install the resolver.
if (app.isPackaged) installWebsiteSharedRuntime({ appPath: app.getAppPath(), resourcesPath: process.resourcesPath });
await import("./index.ts");
