import { version, license } from "../../package.json";
import { productName } from "../../src-tauri/tauri.conf.json";

export const app_info = {
  name: productName,
  version,
  license,
};

export type AppLink = "project" | "issues" | "license" | "notices";
