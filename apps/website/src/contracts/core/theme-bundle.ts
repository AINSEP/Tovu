type Candidate = { version: string; enabled: boolean; conflict?: string };
export type BundlePackage = { id: string; version: string; digest: string; conflict?: string; warning?: string };
export type BundlePorts = {
  installed: (id: string) => Promise<Candidate | undefined>;
  preview: (id: string) => Promise<BundlePackage | undefined>;
  install: (id: string, digest: string) => Promise<void>;
  enable: (id: string) => Promise<void>;
  restore: (id: string, version: string, added: boolean) => Promise<void>;
};
