import type Database from "better-sqlite3";
export declare function proofBlobKey(required: { marker: string }, optional?: Record<string, never>): string;
export declare function writeProofContent(required: {
  db: Database.Database; uploadsDir: string; marker: string;
}, optional?: Record<string, never>): void;
export declare function readProofContent(required: {
  db: Database.Database; uploadsDir: string; marker: string; freshMarker: string;
}, optional?: Record<string, never>): { databaseOk: boolean; seedUploadOk: boolean; addedUploadOk: boolean };
