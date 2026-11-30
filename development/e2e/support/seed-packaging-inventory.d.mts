export interface SeedFile { path: string; size: number; sha256: string }
export interface SeedInventory { siteCount: number; files: SeedFile[] }
export declare function collectSeedInventory(required: {
  directory: string; packaged?: boolean;
}, optional?: Record<string, never>): Promise<SeedInventory>;
export declare function inspectSeedImage(required: {
  stockDirectory: string; sitesDirectory: string;
}, optional?: Record<string, never>): Promise<{ sitesEmpty: boolean; inventory: SeedInventory }>;
