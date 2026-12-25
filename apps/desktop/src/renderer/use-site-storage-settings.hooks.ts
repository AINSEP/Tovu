import { useCallback, useEffect, useState } from 'react';
import { useSiteFolders } from './use-site-folders.hooks.js';

/** Native preload effects remain in useSiteFolders; this hook only owns settings drafts/dialog.
 * Env-controlled paths are disabled and never sent by the renderer; placement still works with overrides.
 * @complexity O(1) draft state; each save sends one placement enum.
 */
export function useSiteStorageSettings(_required = {}, { useFolders = useSiteFolders }: { useFolders?: typeof useSiteFolders } = {}) {
  const settings = useFolders({});
  const [open, setOpen] = useState(false);
  const [databases, setDatabases] = useState<'inSite' | 'appData'>('inSite');
  useEffect(() => {
    setDatabases(settings.folders.databases ?? 'inSite');
  }, [settings.folders]);
  const save = useCallback(() => settings.saveSettings({ databases }), [settings, databases]);
  return { ...settings, warningError: !open && settings.folders.warning ? settings.error : null, chooseHome: settings.setHome, open, show: () => {
      settings.clearError();
      setDatabases(settings.folders.databases ?? 'inSite');
      setOpen(true);
    }, close: () => { settings.clearError(); setOpen(false); },
    databases, setDatabases, save,
    useAppData: () => settings.saveSettings({ databases: 'appData' }),
  };
}
