export type InstalledTermination = { file: string; name: string };
export type ConfigItem = { id: string; name: string };
export type ConfigSource = "installed" | "local";
export type InstalledConfig = {
  id: string;
  name: string;
  description: string;
  source: ConfigSource;
  terminations: InstalledTermination[];
  items: ConfigItem[];
};
