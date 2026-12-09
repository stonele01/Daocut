import test from 'node:test';
import assert from 'node:assert/strict';
import { extractActiveSpokenPrice, extractPackagingFacts } from './packaging/packaging-facts.mjs';

test('extractActiveSpokenPrice rejects subsidies, anchors, and measurement units while capturing unit pricing', () => {
  assert.equal(extractActiveSpokenPrice('原价两百九十九元'), null);
  assert.equal(extractActiveSpokenPrice('每一个人补贴20块钱'), null);
  assert.equal(extractActiveSpokenPrice('满100减20优惠券'), null);
  assert.equal(extractActiveSpokenPrice('整整100毫升一瓶'), null);

  assert.deepEqual(extractActiveSpokenPrice('今天到手只要八十九块九', 89.9), {
    amount: 89.9,
    unit: null,
    displayText: '¥89.9',
  });
  assert.deepEqual(extractActiveSpokenPrice('两瓶破价只要199元', 199), {
    amount: 199,
    unit: '两瓶',
    displayText: '¥199/两瓶',
  });
  assert.deepEqual(extractActiveSpokenPrice('一瓶只要88元', 88), {
    amount: 88,
    unit: '瓶',
    displayText: '¥88/瓶',
  });
  assert.deepEqual(extractActiveSpokenPrice('88块钱一瓶油', 88), {
    amount: 88,
    unit: '瓶',
    displayText: '¥88/瓶',
  });
});

test('extractPackagingFacts preserves verified price, ignores subsidy 20, and picks highlights + cover copy', () => {
  const transcript = [
    { startMs: 0, endMs: 2800, text: '冬天的干纹细纹真的很显老' },
    { startMs: 7000, endMs: 9500, text: '纯植物小分子油一抹就吸收' },
    { startMs: 12000, endMs: 14500, text: '日常卖299的，所有打体验的人今天只要89块9' },
    { startMs: 14600, endMs: 16200, text: '每一个人补贴20块钱' },
  ];
  const analysis = {
    products: [{ id: 'p-1', name: '奢润时光兰花油' }],
    candidates: [
      { id: 'c-1', productId: 'p-1', startMs: 0, endMs: 2800, text: '冬天的干纹细纹真的很显老', tags: ['痛点'], details: { highlight: '冬天的干纹细纹' } },
      { id: 'c-2', productId: 'p-1', startMs: 7000, endMs: 9500, text: '纯植物小分子油一抹就吸收', tags: ['成分'], details: { highlight: '纯植物小分子油' } },
      {
        id: 'c-3',
        productId: 'p-1',
        startMs: 12000,
        endMs: 16200,
        cueRange: [2, 3],
        text: '日常卖299的，所有打体验的人今天只要89块9，每一个人补贴20块钱',
        tags: ['价格机制'],
        details: { composition: { price: { kind: 'current', evidence: [0, 1] } } },
      },
    ],
  };
  const plan = {
    scope: { productId: 'p-1' },
    clips: [
      { startMs: 0, endMs: 2800, candidateId: 'c-1', roles: ['pain'], text: '冬天的干纹细纹真的很显老' },
      { startMs: 7000, endMs: 9500, candidateId: 'c-2', roles: ['ingredient'], text: '纯植物小分子油一抹就吸收' },
      { startMs: 12000, endMs: 16200, candidateId: 'c-3', roles: ['price'], text: '所有打体验的人今天只要89块9，每一个人补贴20块钱' },
    ],
  };

  const facts = extractPackagingFacts({ plan, analysis, transcript });
  assert.equal(facts.finalPrice.status, 'priced');
  assert.equal(facts.finalPrice.amount, 89.9);
  assert.equal(facts.priceEvents.length, 1);
  assert.equal(facts.priceEvents[0].displayText, '¥89.9');
  assert.equal(facts.priceEvents[0].startMs, 12000);
  assert.equal(facts.priceEvents[0].endMs, 14500);

  assert.equal(facts.highlightEvents.length, 2);
  assert.equal(facts.highlightEvents[0].text, '冬天的干纹细纹');
  assert.equal(facts.highlightEvents[0].sfx, null);
  assert.equal(facts.highlightEvents[1].text, '纯植物小分子油');
  assert.equal(facts.highlightEvents[1].sfx, 'pop');

  assert.equal(facts.cover.title, '奢润时光兰花油');
  assert.equal(facts.cover.priceTag, '【89.9元】');
  assert.equal(facts.warnings.length, 0);
});

test('extractPackagingFacts omits body price drop when product has price only outside clips, and warns on missing explicit quote', () => {
  const analysis = {
    products: [{ id: 'p-2', name: '臻萃玻色因精华露' }],
    candidates: [
      { id: 'c-10', productId: 'p-2', startMs: 0, endMs: 3000, text: '肤感特别清爽不粘腻', tags: ['卖点'] },
      {
        id: 'c-11',
        productId: 'p-2',
        startMs: 30000,
        endMs: 35000,
        cueRange: [5, 5],
        text: '破价只要199元',
        tags: ['价格机制'],
        details: { composition: { price: { kind: 'current', evidence: [0] } } },
      },
    ],
  };

  // Case A: plan clips do NOT include the price candidate -> 0 priceEvents, no fabricated drop
  const noQuotePlan = {
    scope: { productId: 'p-2' },
    clips: [{ startMs: 0, endMs: 3000, candidateId: 'c-10', roles: ['selling'], text: '肤感特别清爽不粘腻' }],
  };
  const noQuoteFacts = extractPackagingFacts({ plan: noQuotePlan, analysis, transcript: [] });
  assert.equal(noQuoteFacts.finalPrice.amount, 199);
  assert.equal(noQuoteFacts.priceEvents.length, 0);
  assert.equal(noQuoteFacts.cover.priceTag, null);

  // Case B: clip tagged as price but spoken text fails extraction -> emits PRICE_EVENT_MISSING_REVIEW warning
  const ambiguousPlan = {
    scope: { productId: 'p-2' },
    clips: [{ startMs: 4000, endMs: 6500, roles: ['price'], text: '价格真的太划算了赶紧拍' }],
  };
  const ambiguousFacts = extractPackagingFacts({ plan: ambiguousPlan, analysis, transcript: [] });
  assert.equal(ambiguousFacts.priceEvents.length, 0);
  assert.ok(ambiguousFacts.warnings.some(w => w.code === 'PRICE_EVENT_MISSING_REVIEW'));
});
