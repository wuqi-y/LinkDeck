import { createContext, useContext } from 'react';
import { useStore } from 'zustand';
import type { Workspace, WorkspaceState } from './workspace.ts';
export const WorkspaceContext = createContext<Workspace | null>(null);
export function useWorkspace() {
  const workspace = useContext(WorkspaceContext);
  if (!workspace) throw new Error('WorkspaceProvider 缺失');
  return workspace;
}
export function useWorkspaceState<T>(selector: (state: WorkspaceState) => T) {
  return useStore(useWorkspace().store, selector);
}
