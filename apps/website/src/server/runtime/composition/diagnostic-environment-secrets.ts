import { startupSecretEnvironment } from "#src/platform/secrets/startup-secrets";

/** Apply the same exact-value masking to development traces and installed failure records. */
export function diagnosticEnvironmentSecrets({ env }: { env: NodeJS.ProcessEnv }, _optional = {}): string[] {
  return Object.entries(startupSecretEnvironment({ env })).flatMap(([key, value]) =>
    value && /(?:^|_)(?:KEY|SECRET|TOKEN|PASSWORD|DSN|DATABASE_URL|DESKTOP_LAUNCH_COOKIE)$/i.test(key) ? [value] : []);
}
