import {
  version,
  license,
  homepage,
  bugs,
  repository,
} from "../../package.json";
import { productName } from "../../src-tauri/tauri.conf.json";

export const app_info = {
  name: productName,
  version,
  license,
};

const repository_url = repository.url
  .replace(/^git\+/, "")
  .replace(/\.git$/, "");

export const app_links = {
  project: homepage,
  issues: bugs.url,
  license: `${repository_url}/blob/HEAD/LICENSE.txt`,
  notices: `${repository_url}/blob/HEAD/THIRD_PARTY_NOTICES.md`,
} as const;

export type AppLink = keyof typeof app_links;
