import { readFile, realpath } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { sharedHash } from './shared-analysis.mjs';
import { localize } from './structure-plans.mjs';
import { getAiPricedCoverage, inspectAiPricedInput } from './ai-structure-priced.mjs';
import { reviewedCoreSequences } from './ai-structure-order.mjs';
import { buildInlineUnitAliasMap, decodeInlineRequestMeta } from './ai-structure-inline.mjs';

// Review records reference a published model row. All clip text, timing, price
// evidence and dependencies still come from the authenticated original input.
function retainedRow(edit, round, reply, m) {
  if (!reply || sharedHash(reply) !== edit.responseHash || !Number.isInteger(edit.row)) return;
  const original = reply.plans?.[edit.row], kept = edit.retained;
  if (!Array.isArray(original) || !Array.isArray(kept) || !kept.length || kept.length >= original.length) return;
  const ids = new Set(kept);
  if (ids.size !== kept.length || kept[0] !== original[0] || kept.at(-1) !== original.at(-1)) return;
  const ordered = original.filter(id => ids.has(id));
  if (ordered.length !== kept.length || ordered.some((id, index) => id !== kept[index])) return;
  const parsed = JSON.parse(round.request.input);
  if (Array.isArray(parsed.units)) {
    const byId = new Map(parsed.units.map(unit => [unit.id, unit]));
    for (const id of original) {
      const unit = byId.get(id);
      if (!unit || unit.requires?.some(required => !ids.has(required))) return;
      if (!ids.has(id) && (!unit.roles.includes('core') || unit.roles.some(role => ['intro','price','offer','purchase'].includes(role)))) return;
    }
    return kept;
  }
  const { toReal } = buildInlineUnitAliasMap(m.input.engineInput?.candidates ?? []);
  const canonKept = new Set(kept.map(toReal));
  const itemById = new Map(inspectAiPricedInput(m.input.engineInput).reviewItems.map(item => [item.candidateId, item]));
  for (const rawId of original) {
    const id = toReal(rawId), item = itemById.get(id), roles = item?.review.roles ?? [];
    if (!item || item.issues.length || item.review.requires?.some(required => !canonKept.has(required))) return;
    const isPrice = roles.includes('price') || (m.input.engineInput.flexibleClosing && item.tags?.includes('价格机制'));
    if (!canonKept.has(id) && (!roles.includes('core') || isPrice || roles.some(role => ['intro','offer','purchase'].includes(role)))) return;
  }
  return kept;
}

async function readReview(location, m, suffix, schema) {
  const child = join('reviewed-structures', m.key + suffix);
  const file = await realpath(join(location.directory, child));
  if (relative(await realpath(location.directory), file) !== child) return [];
  const doc = JSON.parse(await readFile(file, 'utf8'));
  return doc && typeof doc === 'object' && !Array.isArray(doc) && doc.schema === schema && doc.key === m.key && doc.version === m.version &&
    doc.sourceIdentity === location.sourceIdentity && doc.analysisVersion === m.input.analysisVersion && Array.isArray(doc.edits) ? doc.edits : [];
}

export async function withReviewedStructurePlans(m, state, shared, previous, verifiedReply, validate) {
  if (!state.coverage || m.blocked || !m.saved?.rounds?.length || m.input.visibility !== 'shared' || !shared?.layoutLocation) return state;
  const issues = [...state.issues];
  function readError(error) {
    if (error.code !== 'ENOENT' && !issues.some(i => i.code === 'STRUCTURE_REVIEW_READ')) {
      issues.push({ code: 'STRUCTURE_REVIEW_READ', message: '共享修订暂时无法读取，请稍后刷新。' });
    }
  }
  try {
    const location = await shared.layoutLocation(m.root, m.input.source);
    if (!location || !/^[a-f0-9]{64}$/.test(m.key)) return state;
    const plans = [], seen = new Set(state.plans.map(plan => plan.id)), accepted = [], replies = new Map();
    const allowed = new Set(), reviewedInput = { ...m.input, [reviewedCoreSequences]: allowed };
    async function parentReply(round) {
      if (replies.has(round)) return replies.get(round);
      let reply = verifiedReply(round);
      if (!reply && !round.submitted && round.descriptor.result?.sha256 && shared.historicalArtifact) {
        const artifact = await shared.historicalArtifact(m.root, m.input.source, round.descriptor.taskKey, round.descriptor.result.sha256);
        const value = artifact?.snapshot?.payload;
        if (artifact?.snapshot?.action === 'structure-plans' && value?.schema === m.version && value.requestHash === sharedHash(round.request) &&
            sharedHash(value.response) === sharedHash(round.response)) reply = value.response;
      }
      replies.set(round, reply);
      return reply;
    }
    for (const originals of [false, true]) {
      // Each review uses the history its parent saw. Keep both editions stable
      // when a later generation or an independently approved edition appears.
      const history = [];
      let edits;
      try {
        edits = await readReview(location, m, originals ? '.originals.json' : '.json',
          originals ? 'reviewed-structure-originals-v1' : 'reviewed-structure-trims-v1');
      } catch (error) { readError(error); continue; }
      for (const edit of edits) {
        const round = m.saved.rounds.find(r => r.status === 'complete' && r.descriptor?.taskKey && r.descriptor.taskKey === edit?.parentTask);
        if (!round) continue;
        try {
          const reply = await parentReply(round);
          if (!reply || sharedHash(reply) !== edit.responseHash) continue;
          let rows;
          if (originals) {
            if (!Array.isArray(edit.rows) || !edit.rows.every(i => Number.isSafeInteger(i) && i >= 0 && Array.isArray(reply.plans?.[i]))) continue;
            rows = edit.rows.map(i => reply.plans[i]);
            const { toReal } = buildInlineUnitAliasMap(m.input.engineInput?.candidates ?? []);
            for (const row of rows) allowed.add(JSON.stringify(row.map(toReal)));
          } else {
            const kept = retainedRow(edit, round, reply, m);
            if (!kept) continue;
            rows = [kept];
          }
          const originalHistory = decodeInlineRequestMeta(m.input.engineInput, JSON.parse(round.request.input)).previous ?? [];
          const result = validate(originals ? { ...m, input: reviewedInput } : m, { ...reply, plans: rows }, round.request, [...originalHistory, ...history]);
          for (const [i, plan] of result.plans.entries()) {
            history.push(result.sequences[i]);
            if (seen.has(plan.id)) continue;
            seen.add(plan.id);
            plans.push({ ...localize(plan, m.input), reviewedFrom: round.descriptor.taskKey });
            accepted.push(result.sequences[i]);
          }
        } catch (error) { readError(error); }
      }
    }
    if (!plans.length) return { ...state, issues };
    const counts = getAiPricedCoverage(reviewedInput, [...previous(m), ...accepted]);
    const byOpening = new Map(counts.perOpening.map(item => [m.input.localCandidateIds?.[item.openingId] ?? item.openingId, item]));
    const perOpening = (state.coverage.perOpening ?? []).map(item => {
      const count = byOpening.get(item.openingId);
      return count ? { ...item, savedCount: count.savedCount, distinctCount: count.distinctCount } : item;
    });
    return { ...state, issues, plans: [...state.plans, ...plans], usablePlanIds: [...new Set([...(state.usablePlanIds ?? []), ...plans.map(plan => plan.id)])],
      coverage: { ...state.coverage, perOpening, openingCovered: counts.openingCovered, totalVariants: counts.totalVariants, totalDistinctVariants: counts.totalDistinctVariants } };
  } catch (error) {
    readError(error);
    return { ...state, issues };
  }
}
