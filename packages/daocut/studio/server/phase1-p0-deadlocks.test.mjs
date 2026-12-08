import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { createAiStructurePlans } from './ai-structure-plans.mjs';
import * as aiStructure from './ai-structure.mjs';
import { AI_STRUCTURE_ORDER_VERSION, inspectAiOrderInput, validateAiStructureOrder } from './ai-structure-order.mjs';
import { AI_STRUCTURE_VARIANTS_VERSION } from './ai-structure-variants.mjs';
import { createSharedAnalysis, sharedHash } from './shared-analysis.mjs';

const base = resolve(import.meta.dirname, '../../../../.tmp/phase1-p0-tests');

function makeMaterial(openingCount = 4, visibility = 'local', { curatedOpenings = false } = {}) {
  const scope = { sourceId: 's', productId: 'p', intervalId: 'i', startMs: 0, endMs: (openingCount + 1) * 15000 };
  const cues = Array.from({ length: openingCount + 1 }, (_, n) => ({
    text: `完整模拟原话${n}`,
    startMs: n * 15000,
    endMs: n * 15000 + 13000,
  }));
  const candidates = cues.map((cue, n) => ({
    ...scope,
    ...cue,
    id: `speech-${n}`,
    cueRange: [n, n],
    tags: [n === openingCount ? '行动指令' : n < 2 ? '卖点' : '痛点'],
    details: {
      composition: {
        contract: 'complete-speech-v1',
        status: 'confirmed',
        ...(curatedOpenings ? { openingPolicy: 'curated-openings-v1', ...(n < openingCount ? { opening: { group: `speech-${n}`, followup: `回应${cue.text}` } } : {}) } : {}),
        roles: n === openingCount ? ['purchase'] : n < 2 ? ['core', 'intro', 'price'] : ['pain'],
        ...(n < 2 ? { price: { kind: 'current', evidence: [n] } } : {}),
        requires: [],
        excludes: [],
        conditions: {},
      },
    },
  }));
  return {
    source: { id: 's', assetPath: 'assets/mock.mp4', durationMs: (openingCount + 1) * 15000 },
    scope,
    context: scope,
    visibility,
    ...(visibility === 'shared' ? { baselineDescriptors: [] } : {}),
    analysisVersion: 'analysis-p1',
    semanticVersion: 'semantic-p1',
    engineInput: { scope, sourceIdentity: 'synthetic', candidates, cues, legacyUnboundedSingleCut: true },
    issues: [],
  };
}

const variantOutput = (plans = []) => ({ schema: AI_STRUCTURE_VARIANTS_VERSION, plans });

function altSeq(body, id, limit = 1) {
  const end = body.units.find(unit => unit.roles.includes('purchase')).id;
  const rows = body.units
    .filter(unit => unit.roles.includes('core') && unit.id !== id)
    .map(unit => [id, unit.id, end])
    .filter(seq => !body.previous.some(prev => JSON.stringify(prev) === JSON.stringify(seq)));
  return rows.slice(0, limit);
}

function makeCoordinator() {
  const tasks = new Map();
  let serial = 0;
  return {
    tasks,
    coordinate: async (op, body) => {
      let task = tasks.get(body.taskKey);
      if (op === 'status') return { task: structuredClone(task ?? null), coordinationId: 'coord-test' };
      if (op === 'history') {
        const results = [...tasks.values()]
          .filter(item => item.status === 'complete' && item.catalog?.sourceIdentity === body.sourceIdentity)
          .map(item => structuredClone(item));
        return { results, coordinationId: 'coord-test' };
      }
      if (op === 'catalog') {
        const results = [...tasks.values()]
          .filter(item => item.status === 'complete' && item.catalog?.sourceIdentity === body.sourceIdentity)
          .map(item => structuredClone(item));
        return { results, coordinationId: 'coord-test' };
      }
      if (op === 'claim' || op === 'retry') {
        if (task && op === 'claim') return { task: structuredClone(task), acquired: false, coordinationId: 'coord-test' };
        if (op === 'retry' && (!body.acknowledged || task?.attemptId !== body.expectedAttemptId)) {
          throw Error('retry must be explicit');
        }
        task = {
          taskKey: body.taskKey,
          inputHash: body.inputHash,
          catalog: body.catalog ?? task?.catalog,
          attemptId: `attempt-${++serial}`,
          status: 'claimed',
          ownedByCaller: true,
        };
        tasks.set(body.taskKey, task);
        return { task: structuredClone(task), acquired: true, coordinationId: 'coord-test' };
      }
      assert.equal(body.attemptId, task.attemptId);
      if (op === 'submitted') {
        const sendAllowed = task.status === 'claimed';
        if (sendAllowed) task.status = 'submitted';
        return { task: structuredClone(task), sendAllowed };
      }
      if (op === 'complete') {
        task.status = 'complete';
        task.result = body.result;
        return { task: structuredClone(task) };
      }
      if (op === 'fail') {
        task.status = body.reason === 'unknown' ? 'uncertain' : 'failed';
        return { task: structuredClone(task) };
      }
      throw Error(`unexpected coordinator op ${op}`);
    },
  };
}

async function setupFixture(t, { count = 4, visibility = 'local', curatedOpenings = false, respond = body => variantOutput(body.openingIds.flatMap(id => altSeq(body, id, 1))) } = {}) {
  await mkdir(base, { recursive: true });
  const dir = await mkdtemp(join(base, 'case-'));
  t.mock.method(globalThis, 'fetch', () => { throw Error('Network forbidden'); });

  const input = makeMaterial(count, visibility, { curatedOpenings });
  const model = { provider: 'mock', model: 'fixture-model', endpoint: 'mock://local', maxOutputTokens: 5000 };
  const calls = [];
  const services = [];

  const root = join(dir, 'project');
  await mkdir(join(root, 'assets'), { recursive: true });
  await writeFile(join(root, input.source.assetPath), 'synthetic mock video');

  const make = (extra = {}) => {
    const service = createAiStructurePlans({
      readInput: async () => structuredClone(input),
      modelIdentity: model,
      modelClient: async args => {
        const body = JSON.parse(args.input);
        calls.push({ body, system: args.system, input: args.input });
        return respond(body, args, calls.length);
      },
      ...extra,
    });
    services.push(service);
    return service;
  };

  t.after(async () => {
    for (const service of services) await service.wait();
    assert.ok(resolve(dir).startsWith(base + sep));
    await rm(dir, { recursive: true, force: true });
  });

  const request = { ...input.scope, rulesVersion: AI_STRUCTURE_VARIANTS_VERSION };
  return { dir, root, input, model, calls, make, request };
}

test('F3: default version selection skips corrupt older/newer saved records and surfaces a warning without hiding valid plans', async t => {
  const f = await setupFixture(t, { count: 2 });
  const service = f.make();

  // Generate & complete v5 variants
  const before = await service.status(f.root, f.request);
  await service.generate(f.root, { ...f.request, confirmed: true, confirmationId: before.confirmation.id });
  await service.wait();

  // Corrupt an unblocked historical v4 version file so readError triggers and emits readWarnings
  const v4Key = (await service.status(f.root, { ...f.input.scope, rulesVersion: AI_STRUCTURE_ORDER_VERSION })).taskKey;
  await writeFile(join(f.root, '.film/ai-structure-plans', `${v4Key}.json`), '{broken-json');

  // Default lookup (no explicit rulesVersion) must skip broken v4 and still return completed v5 + warning
  const fallback = await f.make().status(f.root, f.input.scope);
  assert.equal(fallback.status, 'complete');
  assert.equal(fallback.version, AI_STRUCTURE_VARIANTS_VERSION);
  assert.equal(fallback.plans.length, 2);
  assert.ok(fallback.issues.some(issue => /历史方案.*无法读取/.test(issue.message)));

  // Explicit request for broken taskKey still surfaces its error clearly
  const explicitBroken = await f.make().status(f.root, { ...f.input.scope, taskKey: v4Key });
  assert.equal(explicitBroken.status, 'unavailable');
});

test('F4: unrecoverable failed legacy rounds do not block newer rules, while recoverable/running/publish-pending legacy rounds still block', async t => {
  const f = await setupFixture(t, { count: 2, curatedOpenings: true });
  const v4Key = sharedHash({
    kind: AI_STRUCTURE_ORDER_VERSION,
    prompt: aiStructure.aiStructurePrompt(AI_STRUCTURE_ORDER_VERSION),
    analysis: f.input.analysisVersion,
    semantic: f.input.semanticVersion,
    input: inspectAiOrderInput(f.input.engineInput).inputHash,
    visibility: f.input.visibility,
  });
  const v4Path = join(f.root, '.film/ai-structure-plans', `${v4Key}.json`);
  await mkdir(join(f.root, '.film/ai-structure-plans'), { recursive: true });

  const latestReq = { ...f.input.scope, rulesVersion: aiStructure.AI_STRUCTURE_VERSION };

  // 1) Unrecoverable failed legacy round (no saved reply or receipt): must NOT block current v10 rules
  const unrecoverableRecord = {
    version: AI_STRUCTURE_ORDER_VERSION,
    key: v4Key,
    sourceId: f.input.source.id,
    rounds: [{ status: 'failed', error: 'mock earlier crash', model: f.model }],
  };
  await writeFile(v4Path, JSON.stringify(unrecoverableRecord));
  const unblocked = await f.make().status(f.root, latestReq);
  assert.equal(unblocked.blockedBy, undefined);
  assert.equal(unblocked.status, 'idle');
  assert.equal(unblocked.confirmation?.enabled, true);

  // 2) Recoverable failed legacy round (with valid request + response): MUST still block current v10 rules
  const coreId = f.input.engineInput.candidates[1].id;
  const endId = f.input.engineInput.candidates.at(-1).id;
  const legacyResp = { schema: AI_STRUCTURE_ORDER_VERSION, plans: [['speech-0', coreId, endId]] };
  const recoverableRecord = {
    version: AI_STRUCTURE_ORDER_VERSION,
    key: v4Key,
    sourceId: f.input.source.id,
    rounds: [{ status: 'failed', request: { system: 's', input: '{}' }, response: legacyResp, model: f.model }],
  };
  await writeFile(v4Path, JSON.stringify(recoverableRecord));
  const blockedRecoverable = await f.make().status(f.root, latestReq);
  assert.equal(blockedRecoverable.status, 'unavailable');
  assert.ok(blockedRecoverable.blockedBy);
  assert.ok(blockedRecoverable.issues.some(i => i.code === 'AI_STRUCTURE_LEGACY_UNAVAILABLE'));

  // 3) publish-pending legacy round: MUST still block current v10 rules
  const publishPendingRecord = {
    version: AI_STRUCTURE_ORDER_VERSION,
    key: v4Key,
    sourceId: f.input.source.id,
    rounds: [{ status: 'publish-pending', request: { system: 's', input: '{}' }, response: legacyResp, result: validateAiStructureOrder(f.input, legacyResp), model: f.model }],
  };
  await writeFile(v4Path, JSON.stringify(publishPendingRecord));
  const blockedPublish = await f.make().status(f.root, latestReq);
  assert.equal(blockedPublish.status, 'unavailable');
  assert.ok(blockedPublish.blockedBy);
  assert.ok(blockedPublish.issues.some(i => i.code === 'AI_STRUCTURE_LEGACY_UNAVAILABLE'));
});

test('F5 & F6: shared uncertain/failed and interrupted own submitted tasks unblock via explicit retry', async t => {
  const f = await setupFixture(t, { count: 2, visibility: 'shared' });
  const coordinator = makeCoordinator();
  const rootB = join(f.dir, 'colleague-b');
  const resultsDir = join(f.dir, 'shared-results');
  await mkdir(join(rootB, 'assets'), { recursive: true });
  await writeFile(join(rootB, f.input.source.assetPath), 'synthetic mock video');

  const sharedOpts = {
    coordinate: coordinator.coordinate,
    settings: () => ({ enabled: true, resultRoots: [{ libraryId: 'lib-p1', root: resultsDir }] }),
    readManifest: async () => ({ items: { [f.input.source.assetPath]: { libraryId: 'lib-p1', relativePath: 'live.mp4' } } }),
    resolveSource: async (r, asset) => join(r, asset),
  };

  // --- F6: prepareExisting allowRetry recovers own interrupted claimed/submitted task ---
  const storeA1 = createSharedAnalysis(sharedOpts);
  const artifact = {
    action: 'structure-plans',
    scope: { startMs: f.input.scope.startMs, endMs: f.input.scope.endMs },
    payload: { kind: AI_STRUCTURE_VARIANTS_VERSION, key: 'k-f6', requestHash: 'req-f6', passNumber: 1, correction: false },
  };
  const descA = await storeA1.prepareExisting(f.root, f.input.source, artifact);
  assert.equal(descA.mode, 'publish');
  const claimA = await storeA1.acquire(descA);
  // Transition coordinator to submitted while local store still reflects active/submitted
  await coordinator.coordinate('submitted', { taskKey: descA.taskKey, attemptId: claimA.attemptId });
  // Simulate restart: new store instance on same root has empty in-memory `active` Set
  const storeA2 = createSharedAnalysis(sharedOpts);
  const withoutAllow = await storeA2.prepareExisting(f.root, f.input.source, artifact);
  assert.equal(withoutAllow.mode, 'publish-resume');
  const retryableWithAllow = await storeA2.prepareExisting(f.root, f.input.source, artifact, { allowRetry: true });
  assert.equal(retryableWithAllow.mode, 'retry-required');
  assert.equal(retryableWithAllow.status, 'submitted');
  assert.equal(retryableWithAllow.attemptId, claimA.attemptId);

  // --- F5: Colleague B sees confirmation.retry=true on shared uncertain structure task and completes cleanly ---
  // Seed shared structure task into 'uncertain' state via shared store fail
  const bPrepareCheck = createSharedAnalysis(sharedOpts);
  let throwFirst = true;
  const svcA = f.make({
    sharedAnalysis: createSharedAnalysis(sharedOpts),
    modelClient: async args => {
      if (throwFirst) {
        throwFirst = false;
        throw Object.assign(Error('mock interrupted request'), { code: 'MODEL_NETWORK' });
      }
      const body = JSON.parse(args.input);
      return variantOutput(body.openingIds.flatMap(id => altSeq(body, id, 1)));
    },
  });
  const initA = await svcA.status(f.root, f.request);
  await svcA.generate(f.root, { ...f.request, confirmed: true, confirmationId: initA.confirmation.id });
  await svcA.wait();
  const structureTasks = [...coordinator.tasks.values()].filter(item => item.taskKey !== descA.taskKey);
  assert.equal(structureTasks.length, 1);
  assert.ok(['uncertain', 'failed'].includes(structureTasks[0].status));

  const svcB = f.make({ sharedAnalysis: bPrepareCheck });
  const statusB = await svcB.status(rootB, f.request);
  assert.equal(statusB.confirmation?.enabled, true);
  assert.equal(statusB.confirmation?.retry, true);

  await svcB.generate(rootB, { ...f.request, confirmed: true, confirmationId: statusB.confirmation.id });
  await svcB.wait();
  const doneB = await svcB.status(rootB, f.request);
  assert.equal(doneB.status, 'complete');
  assert.ok(doneB.plans.length >= 1);
});

test('F7: persist failure after acquire rolls back local round and fails remote shared claim', async t => {
  const f = await setupFixture(t, { count: 2, visibility: 'shared' });
  const failedClaims = [];
  const mockShared = {
    validateSource: async () => {},
    prepareExisting: async (_root, _source, artifact) => ({
      taskKey: sharedHash(artifact.payload),
      mode: 'publish',
      dataHash: 'h',
    }),
    acquire: async () => ({ attemptId: 'claim-f7' }),
    fail: async (descriptor, attemptId, extra) => { failedClaims.push({ descriptor, attemptId, extra }); },
    complete: async () => {},
    read: async () => ({ payload: null }),
  };

  let failSave = true;
  const svc = f.make({
    sharedAnalysis: mockShared,
    saveRecord: async (root, key, data) => {
      if (failSave) throw Error('mock disk full during claim persist');
      await mkdir(join(root, '.film/ai-structure-plans'), { recursive: true });
      await writeFile(join(root, '.film/ai-structure-plans', `${key}.json`), JSON.stringify(data));
    },
  });

  const before = await svc.status(f.root, f.request);
  await assert.rejects(
    svc.generate(f.root, { ...f.request, confirmed: true, confirmationId: before.confirmation.id }),
    /mock disk full during claim persist/,
  );
  assert.equal(failedClaims.length, 1);
  assert.equal(failedClaims[0].attemptId, 'claim-f7');
  assert.equal(f.calls.length, 0);

  // Recovery after disk cleared must succeed cleanly
  failSave = false;
  const after = await svc.status(f.root, f.request);
  assert.equal(after.confirmation?.enabled, true);
  await svc.generate(f.root, { ...f.request, confirmed: true, confirmationId: after.confirmation.id });
  await svc.wait();
  assert.equal((await svc.status(f.root, f.request)).status, 'complete');
});

test('F8: fillMissingOpenings targets only 0-plan openings without re-sending already-covered openings', async t => {
  let allowMissing = false;
  const f = await setupFixture(t, {
    count: 4,
    respond: body => {
      const targetSet = allowMissing
        ? new Set(['speech-2', 'speech-3'])
        : new Set(['speech-0', 'speech-1']);
      return variantOutput(body.openingIds.flatMap(id => targetSet.has(id) ? altSeq(body, id, 1) : []));
    },
  });

  const service = f.make();
  const s0 = await service.status(f.root, f.request);
  await service.generate(f.root, { ...f.request, confirmed: true, confirmationId: s0.confirmation.id });
  await service.wait();

  const partial = await service.status(f.root, f.request);
  assert.equal(partial.status, 'complete');
  assert.equal(partial.complete, true);
  assert.equal(partial.coverage.total, 4);
  assert.equal(partial.coverage.openingCovered, 2);
  assert.deepEqual(partial.coverage.remainingIds, []);
  assert.equal(partial.plans.length, 2);
  const callsAfterPass1 = f.calls.length;
  assert.ok(callsAfterPass1 >= 1);

  const fillStatus = await service.status(f.root, { ...f.request, fillMissingOpenings: true });
  assert.equal(fillStatus.confirmation?.enabled, true);
  assert.equal(fillStatus.confirmation?.fillMissingOpenings, true);
  assert.equal(fillStatus.confirmation?.openingCount, 2);

  allowMissing = true;
  await service.generate(f.root, {
    ...f.request,
    fillMissingOpenings: true,
    confirmed: true,
    confirmationId: fillStatus.confirmation.id,
  });
  await service.wait();

  const fillCalls = f.calls.slice(callsAfterPass1);
  assert.ok(fillCalls.length >= 1);
  const fillOpenings = fillCalls.flatMap(call => call.body.openingIds);
  assert.deepEqual(fillOpenings.slice().sort(), ['speech-2', 'speech-3']);
  const done = await service.status(f.root, f.request);
  assert.equal(done.status, 'complete');
  assert.equal(done.complete, true);
  assert.equal(done.coverage.openingCovered, 4);
  assert.equal(done.plans.length, 4);
});
