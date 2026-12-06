import type { CodexModelInfo } from '../../shared/codex.ts';
import { readPreference, writePreference } from '../ui/preferences.ts';

export interface ModelChoice { model: string; effort: string }

const key = (deviceId: string) => `codex-model:${deviceId}`;

/** Last model + effort picked in this browser for a device. Models differ per Mac. */
export function readModelChoice(deviceId: string): ModelChoice | null {
  try {
    const value = JSON.parse(readPreference(key(deviceId), 'null'));
    if (value && typeof value.model === 'string' && value.model && typeof value.effort === 'string') return { model: value.model, effort: value.effort };
  } catch { /* corrupt or foreign value: fall back to defaults */ }
  return null;
}

export function writeModelChoice(deviceId: string, choice: ModelChoice) {
  writePreference(key(deviceId), JSON.stringify(choice));
}

/** Keeps a choice only when the device still offers that model; drops unsupported efforts. */
export function validChoice(models: CodexModelInfo[], choice: ModelChoice | null | undefined): ModelChoice | null {
  if (!choice?.model) return null;
  const model = models.find(m => m.model === choice.model || m.id === choice.model);
  if (!model) return null;
  const efforts = model.supportedReasoningEfforts.map(e => e.reasoningEffort);
  const effort = !efforts.length || efforts.includes(choice.effort) ? choice.effort : model.defaultReasoningEffort;
  return { model: model.model, effort };
}
