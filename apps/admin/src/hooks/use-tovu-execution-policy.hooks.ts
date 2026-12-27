import { useEffect, useRef, useState } from 'react';
import type { ExecutionConfig } from "@jini-ai/core/contracts/execution";
import type { AdminDeploymentOverview } from "@jini-ai/admin/deployment/api/deployment-api.types";
import { deploymentApi } from "@/features/deployment/deployment-host-ports";
import { effectiveExecutionConfig, localCliAllowed, preserveSavedExecutionMode, DEPLOYED_LOCAL_CLI_NOTE } from '@/lib/tovu-execution-policy';
import { isDesktopAdmin } from '@/features/settings/ai-agent-presentation';
import { t } from '@jini-ai/admin/screens/settings/settings-execution-i18n';
import '@/styles/local-cli-policy.css';

type RuntimeSnapshot = Pick<AdminDeploymentOverview, 'mode'>;

interface TovuExecutionPolicy {
  allowed: boolean;
  /** A saved Local CLI choice is waiting for the runtime read. Optional: Jini's Settings binding
   * types the policy by the fields it reads, and this one is only for Tovu's own adapter. */
  undecided?: boolean;
  config: ExecutionConfig;
  readAllowedForSend: () => Promise<boolean>;
  visibility: string;
  note: string | null;
  preserveChange: (next: ExecutionConfig) => ExecutionConfig;
  subtitleKey: string;
}

function deployedLocalCliNote({ allowed, mode, config, locale }: {
  allowed: boolean; mode: RuntimeSnapshot["mode"] | undefined; config: ExecutionConfig; locale: string;
}) {
  return !allowed && mode === 'production' && config.mode === 'local-cli'
    ? t({ locale, key: DEPLOYED_LOCAL_CLI_NOTE }) : null;
}

/** Tovu's deployment policy shared by every execution entry point; all host IO is injectable.
 * A failed read leaves the gate closed. Cleanup prevents a late response changing another mount.
 * No execution-setting write occurs here: the displayed fallback is not a preference migration. */
export function useTovuExecutionPolicy(
  { config, locale }: { config: ExecutionConfig; locale: string },
  { desktop = isDesktopAdmin({}), loadRuntime = deploymentApi.getDeploymentOverview }: {
    desktop?: boolean; loadRuntime?: () => Promise<RuntimeSnapshot>;
  } = {},
): TovuExecutionPolicy {
  const [mode, setMode] = useState<RuntimeSnapshot['mode']>();
  const [settled, setSettled] = useState(false);
  const loader = useRef(loadRuntime);
  const pending = useRef<Promise<RuntimeSnapshot | undefined> | null>(null);
  useEffect(() => {
    if (desktop) return undefined;
    let live = true;
    pending.current = loader.current().then(
      (snapshot) => {
        if (live) { setMode(snapshot.mode); setSettled(true); }
        return snapshot;
      },
      // Unknown capability stays hidden; a reload can retry discovery.
      () => { if (live) setSettled(true); return undefined; },
    );
    return () => { live = false; };
  }, [desktop]);
  const allowed = localCliAllowed({ mode, desktop });
  const effective = effectiveExecutionConfig({ config, allowed });
  return {
    allowed,
    undecided: !desktop && !settled && config.mode === 'local-cli',
    config: effective,
    readAllowedForSend: async () => {
      const snapshot = await pending.current;
      return localCliAllowed({ mode: snapshot?.mode ?? mode, desktop });
    },
    visibility: allowed ? 'available' : 'hidden',
    note: deployedLocalCliNote({ allowed, mode, config, locale }),
    // The shared tab reports its entire projected config on every field edit. Restore only mode.
    preserveChange: (next: ExecutionConfig) => preserveSavedExecutionMode({ saved: config, next, allowed }),
    subtitleKey: allowed ? 'Choose Local CLI or BYOK.' : 'Use your own API credentials',
  };
}
