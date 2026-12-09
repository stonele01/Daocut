export const TEXT_STRUCTURE_WINDOW_VERSION = 'cue-byte-windows-v1';
export const LEGACY_TEXT_STRUCTURE_WINDOW_BYTES = 32768;
export const DEFAULT_TEXT_STRUCTURE_WINDOW_BYTES = 98304;
export const DEFAULT_TEXT_STRUCTURE_CONTEXT_CUES = 2;

/** Validate and normalize the Step 02 cue byte-window policy. */
export function textStructureWindowPolicy({
  maxInputBytes = DEFAULT_TEXT_STRUCTURE_WINDOW_BYTES,
  contextCues = DEFAULT_TEXT_STRUCTURE_CONTEXT_CUES,
} = {}) {
  if (!Number.isInteger(maxInputBytes) || maxInputBytes < 256 || !Number.isInteger(contextCues) || contextCues < 0 || contextCues > 20) {
    throw Object.assign(new Error('文字窗口预算或上下文设置无效'), { code: 'MODEL_INPUT_TOO_LARGE' });
  }
  return { version: TEXT_STRUCTURE_WINDOW_VERSION, maxInputBytes, contextCues };
}

/** Return compatible window policies for cache lookup, keeping the active policy first. */
export function compatibleTextStructureWindowPolicies(policy) {
  if (
    policy?.version === TEXT_STRUCTURE_WINDOW_VERSION
    && policy.maxInputBytes === DEFAULT_TEXT_STRUCTURE_WINDOW_BYTES
    && policy.contextCues === DEFAULT_TEXT_STRUCTURE_CONTEXT_CUES
  ) {
    return [
      policy,
      {
        version: TEXT_STRUCTURE_WINDOW_VERSION,
        maxInputBytes: LEGACY_TEXT_STRUCTURE_WINDOW_BYTES,
        contextCues: DEFAULT_TEXT_STRUCTURE_CONTEXT_CUES,
      },
    ];
  }
  return [policy];
}
