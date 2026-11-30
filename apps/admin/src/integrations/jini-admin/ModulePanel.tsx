import type { useModulePanel, ModulePanelProps } from './modules.hooks';
export function ModulePanel({ useModulePanelHook, ...props }: ModulePanelProps & { useModulePanelHook: typeof useModulePanel }) {
  const vm = useModulePanelHook(props);
  return <>{vm.content}</>;
}
