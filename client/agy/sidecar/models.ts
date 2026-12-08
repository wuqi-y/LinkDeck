import type { ModelOption } from '../../../shared/conversation.ts';
import type { ModelConfig, ModelReference, NativeInput, NativeModel } from '../types.ts';

const ORCHESTRATOR = 'Orchestrator';
export const ORCHESTRATOR_PREFIX = 'orchestrator:';

export interface ModelRoles { orchestrators: string[]; executors: string[] }
export interface ModelChoice extends NativeModel {
  orchestrator?: { planner: NativeModel; defaultExecutor: string; executors: Set<string> };
}

export function available(config: ModelConfig): NativeModel[] {
  return (config.clientModelConfigs || []).filter(m => !m.disabled && m.modelId && (m.modelOrAlias?.model || m.modelOrAlias?.alias));
}

export function isOrchestrator(model: NativeModel) {
  return /^gemini-pro-(?:coordinator|orchestrator(?:-.+)?)$/.test(model.modelId);
}

export function hasOrchestrator(config: ModelConfig) {
  return available(config).some(isOrchestrator);
}

export function modelRoles(flags: { keyString?: string; disabled?: boolean; string?: string }[]): ModelRoles | undefined {
  const enabled = flags.some(flag => flag.keyString === 'enable-orchestrator-model-selection' && !flag.disabled);
  const roleFlag = flags.find(flag => flag.keyString === 'orchestrator-model-roles' && !flag.disabled);
  if (!enabled || !roleFlag) return;
  const roles = JSON.parse(roleFlag.string ?? 'null') as Partial<ModelRoles> | null;
  if (!roles || ![roles.orchestrators, roles.executors].every(list => Array.isArray(list) && list.every(id => typeof id === 'string'))) {
    throw new Error('本机 Orchestrator 模型角色配置无效');
  }
  return roles as ModelRoles;
}

export function modelCatalog(config: ModelConfig, roles?: ModelRoles) {
  const native = available(config);
  const levels = new Map<string, { group: string; family: string; suffix: string; variant: string; order: number }>(Object.entries(config.groupedModels || {}).flatMap(([group, definition]) =>
    (definition.supportedThinkingLevels || []).map(({ thinkingSuffix: suffix, thinkingDisplayName }, order) => [
      `${group}-${suffix}`, { group, family: definition.displayName, suffix, variant: thinkingDisplayName, order },
    ] as const)));

  const families = new Map<string, { option: ModelOption; model: NativeModel; suffix?: string; order: number }[]>();
  for (const model of native) {
    const level = levels.get(model.modelId);
    const label = model.label || model.modelId;
    const parts = label.match(/^(.+?)\s*\(([^()]+)\)$/);
    const family = level?.family || parts?.[1] || label;
    const option = { id: model.modelId, family, variant: level?.variant || parts?.[2] || '', tag: model.tagTitle || '' };
    const key = level?.group || family;
    if (!families.has(key)) families.set(key, []);
    families.get(key)!.push({ option, model, suffix: level?.suffix, order: level?.order ?? 0 });
  }
  for (const family of families.values()) family.sort((a, b) => a.order - b.order);

  const roleModels = (ids: string[]) => ids.map(id => (families.get(id) || []).filter(item => item.suffix && item.model.modelOrAlias.model));
  const best = (family: ReturnType<typeof roleModels>[number]) => family.find(item => item.suffix === 'high') || family.at(-1);
  const planners = roleModels(roles?.orchestrators || []);
  const executorFamilies = roleModels(roles?.executors || []);
  const defaultExecutor = executorFamilies.map(best).find(Boolean)?.model.modelOrAlias.model;
  const executors = new Set(executorFamilies.flat().map(({ model }) => model.modelOrAlias.model!));
  const base = native.find(isOrchestrator);
  const expandOrchestrator = base && defaultExecutor && planners.some(group => group.length);
  const items = new Map<string, { choice: ModelChoice; option: ModelOption }>();
  let defaultOrchestrator = '';
  let addedOrchestrator = false;
  for (const family of families.values()) {
    if (expandOrchestrator && family.some(({ model }) => isOrchestrator(model))) {
      if (addedOrchestrator) continue;
      addedOrchestrator = true;
      for (const group of planners) {
        const preferred = best(group);
        for (const { model, option } of group) {
          const id = ORCHESTRATOR_PREFIX + model.modelId;
          if (!defaultOrchestrator && preferred?.model === model) defaultOrchestrator = id;
          items.set(id, { choice: { ...base, orchestrator: { planner: model, defaultExecutor, executors } },
            option: { ...option, id, family: ORCHESTRATOR, planner: option.family, preferred: preferred?.model === model } });
        }
      }
      continue;
    }
    for (const { model, option, suffix } of family) {
      items.set(option.id, { choice: model, option: { ...option, ...(suffix === 'medium' && { preferred: true }) } });
    }
  }
  return { models: [...items.values()].map(item => item.option), items, defaultOrchestrator, legacy: native.filter(isOrchestrator) };
}

export function activeModel(catalog: ReturnType<typeof modelCatalog>, ref: ModelReference | undefined, input?: NativeInput) {
  if (!ref?.model && !ref?.alias) return '';
  const matches = ({ modelOrAlias }: NativeModel) => ref.model ? modelOrAlias.model === ref.model : modelOrAlias.alias === ref.alias;
  const model = input?.userConfig?.plannerConfig;
  const orchestrating = model?.planExecuteConfig?.executionModel || input?.userAgentSpec?.builtinAgent?.defaultAgent?.planExecute;
  if (orchestrating && catalog.defaultOrchestrator) {
    for (const [id, { choice }] of catalog.items) {
      if (choice.orchestrator && matches(choice.orchestrator.planner)) return id;
    }
  }
  for (const [id, { choice }] of catalog.items) {
    if (!choice.orchestrator && matches(choice) && (!orchestrating || !catalog.defaultOrchestrator)) return id;
  }
  return catalog.legacy.some(matches) ? catalog.defaultOrchestrator : '';
}
