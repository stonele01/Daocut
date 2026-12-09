/** Earlier completed rounds remain usable while a later batch is unfinished. */
export function isSavedStructurePlanUsable(state, planId) {
  if (!state?.plans?.some(plan => plan.id === planId)) return false;
  if (state.status === 'complete') return true;
  return ['ai-structure-plans-v4', 'ai-structure-plans-v5', 'ai-structure-plans-v6', 'ai-structure-plans-v7', 'ai-structure-plans-v8', 'ai-structure-plans-v9', 'ai-structure-plans-v10', 'ai-structure-plans-v11', 'ai-structure-plans-v12', 'ai-structure-plans-v13', 'ai-structure-plans-v14'].includes(state.version)
    && ['running', 'busy', 'failed', 'publish-pending'].includes(state.status)
    && Array.isArray(state.usablePlanIds) && state.usablePlanIds.includes(planId);
}
