import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { jianyingDraft } from './jianying.mjs';
import { scanPackagingLibrary, stagePackagingAssets } from './packaging/packaging-assets.mjs';
import { applyPackagingToJianyingDraft } from './packaging/packaging-jianying.mjs';
import { extractZipEntries, rewriteDraftPaths } from './packaging/packaging-zip.mjs';
import { extractPackagingFacts } from './packaging/packaging-facts.mjs';
import { computeTemplateClipScale } from './packaging/packaging-rules.mjs';

function makeCrc32Table() {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    tbl[i] = c >>> 0;
  }
  return tbl;
}
const CRC_TBL = makeCrc32Table();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TBL[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Build a valid ZIP archive in memory (supporting deflated entries & central directory). */
function writeSyntheticZip(filePath, entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const comp = deflateRawSync(raw);
    const crc = crc32(raw);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    locals.push(lh, nameBuf, comp);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);

    offset += lh.length + nameBuf.length + comp.length;
  }
  const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(entries).length, 8);
  eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  writeFileSync(filePath, Buffer.concat([...locals, cdBuf, eocd]));
}

function buildFakeAssetPack(root) {
  const setDir = join(root, '文字模板', '01-电商带货');
  mkdirSync(join(setDir, '配套资源'), { recursive: true });
  mkdirSync(join(root, '背景音乐'), { recursive: true });
  mkdirSync(join(root, '音效'), { recursive: true });
  mkdirSync(join(root, '通用素材', '报价', 'artistEffect', '7568698556744273177', 'hash1'), { recursive: true });
  mkdirSync(join(root, '通用素材', '报价', 'effect', '7078586233030447629', 'hash2'), { recursive: true });
  mkdirSync(join(root, '通用素材', '报价', 'effect', '7051843475892867598', 'hash3'), { recursive: true });
  mkdirSync(join(root, '通用素材', '报价', 'effect', '7501238022352933413', 'hash4'), { recursive: true });

  writeSyntheticZip(join(setDir, 'tpl-shock.zip'), {
    'content.json': JSON.stringify({
      children: [{
        original_size: [160, 88],
        scale: [3.5, 3.5, 1],
        anims: [{ anim_type: 'in', anim_resource_id: 'anim-in-1', duration: 0.5, loop_duration: 0 }],
        text_params: {
          boldValue: 0.008,
          italicDegree: 10,
          richText: '<effectStyle id="flw-1" path=""><size=15><color=(1,0,0.1,1)><font id="fnt-1" path="">[震惊]</font></color></size></effectStyle>',
        },
      }],
    }),
  });
  writeSyntheticZip(join(setDir, '配套资源', 'fnt-1.zip'), { '仓耳丰黑.ttf': Buffer.from('font') });
  writeSyntheticZip(join(setDir, '配套资源', 'flw-1.zip'), { 'effectStyle.json': '{}' });
  writeSyntheticZip(join(setDir, '配套资源', 'anim-in-1.zip'), { 'config.json': '{}' });

  writeFileSync(join(setDir, '套装.json'), JSON.stringify({
    套装: '电商带货',
    子款: [{
      资源ID: 'tpl-shock',
      名称: '情绪表达-震惊',
      文件: 'tpl-shock.zip',
      剪映引用的依赖: [
        { type: 'fonts', resource_id: 'fnt-1' },
        { type: 'flower', resource_id: 'flw-1' },
      ],
    }],
  }));
  writeFileSync(join(setDir, '配套资源.json'), JSON.stringify([
    { 资源ID: 'fnt-1', 文件: '配套资源/fnt-1.zip' },
    { 资源ID: 'flw-1', 文件: '配套资源/flw-1.zip' },
    { 资源ID: 'anim-in-1', 文件: '配套资源/anim-in-1.zip' },
  ]));

  writeFileSync(join(root, '背景音乐', '奢华生活 Stylish Funk01.m4a'), Buffer.from('audio'));
  writeFileSync(join(root, '音效', '啵1.mp3'), Buffer.from('sfx1'));
  writeFileSync(join(root, '音效', 'Swish.mp3'), Buffer.from('sfx2'));
  writeFileSync(join(root, '音效', '叮.mp3'), Buffer.from('sfx3'));
  writeFileSync(join(root, '通用素材', '新青年体-文跃新青年体.ttf'), Buffer.from('subfont'));
  writeFileSync(join(root, '通用素材', '固定火焰价贴.png'), Buffer.from('png'));
  writeFileSync(join(root, '通用素材', '加购包装 (13)-福利返场.gif'), Buffer.from('gif'));
  writeFileSync(join(root, '通用素材', '本墨今宋.ttf'), Buffer.from('coverfont'));
  writeFileSync(join(root, '通用素材', '报价', 'artistEffect', '7568698556744273177', 'hash1', 'effectStyle.json'), '{}');
  writeFileSync(join(root, '通用素材', '报价', 'effect', '7078586233030447629', 'hash2', 'config.json'), '{}');
  writeFileSync(join(root, '通用素材', '报价', 'effect', '7051843475892867598', 'hash3', 'config.json'), '{}');
  writeFileSync(join(root, '通用素材', '报价', 'effect', '7501238022352933413', 'hash4', '锐智体.ttf'), Buffer.from('pfont'));
}

test('extractZipEntries & rewriteDraftPaths handle central directory and double-escaped JSON strings', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'daocut-pack-zip-'));
  try {
    const zipPath = join(dir, 'test.zip');
    writeSyntheticZip(zipPath, { 'nested/info.json': '{"ok":true}' });
    const extracted = await extractZipEntries(zipPath, join(dir, 'out'));
    assert.equal(extracted['nested/info.json'], '{"ok":true}');

    const obj = {
      path: 'C:\\staging\\Resources\\font.ttf',
      content: JSON.stringify({
        text: '测试',
        styles: [{ font: { path: 'C:\\staging\\Resources\\font.ttf', id: '1' } }],
      }),
    };
    const rewritten = rewriteDraftPaths(obj, 'C:\\staging', 'D:\\final');
    assert.equal(rewritten.path, 'D:\\final\\Resources\\font.ttf');
    assert.equal(JSON.parse(rewritten.content).styles[0].font.path, 'D:\\final\\Resources\\font.ttf');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('applyPackagingToJianyingDraft preserves Track 0 zero-gap clock and builds 8 tracks with proper scales', async () => {
  const work = mkdtempSync(join(tmpdir(), 'daocut-pack-draft-'));
  try {
    const assetRoot = join(work, 'assets-pack');
    const stagingDir = join(work, 'staging');
    const finalDir = join(work, 'final');
    buildFakeAssetPack(assetRoot);

    const lib = await scanPackagingLibrary(assetRoot);
    assert.equal(lib.templateSets.length, 1);
    assert.equal(lib.bgmFiles.length, 1);
    assert.equal(lib.sfxFiles.length, 3);

    const timeline = {
      name: '兰花油',
      rate: { timebase: 30, ntsc: false, fps: 30 },
      width: 720,
      height: 1280,
      durationFrames: 300, // 10s
      files: [{
        id: 'f1', name: 'src.mp4', path: join(work, 'src.mp4'), job: { kind: 'link', from: join(work, 'src.mp4') },
        durationFrames: 600, durationUs: 20_000_000, video: { w: 720, h: 1280, alpha: false, still: false, fps: 30 },
      }],
      video: [{
        name: 'Track 1', enabled: true,
        clips: [
          { id: 'c1', name: 'c1', fileId: 'f1', start: 0, end: 150, in: 0, out: 195, enabled: true, speed: 1.3, sourceRange: { from: 0, to: 6.5 } },
          { id: 'c2', name: 'c2', fileId: 'f1', start: 150, end: 300, in: 300, out: 495, enabled: true, speed: 1.3, sourceRange: { from: 10, to: 16.5 } },
        ],
      }],
      audio: [],
    };
    const cues = [
      { text: '冬天的干纹细纹', startMs: 500, durMs: 1500 },
      { text: '所有打体验的人', startMs: 5000, durMs: 1200 },
      { text: '每一个人补贴20块钱', startMs: 7500, durMs: 1500 },
    ];
    const draft = jianyingDraft(timeline, { app: 'jianying', name: '兰花油', folder: finalDir, root: work, cues });

    const stagedAssets = await stagePackagingAssets({ assetRoot, stagingDir, finalDir, needPrice: true });
    assert.deepEqual(stagedAssets.slotBlueprints.shock.color, [1, 0, 0.1]);

    const facts = extractPackagingFacts({
      productName: '兰花油',
      plan: {
        scope: { productId: 'p1' },
        clips: [
          { startMs: 0, endMs: 6500, candidateId: 'hl1', roles: ['pain'], text: '冬天的干纹细纹' },
          { startMs: 10000, endMs: 16500, candidateId: 'pr1', roles: ['price'], text: '只要89块9' },
        ],
      },
      analysis: {
        products: [{ id: 'p1', name: '兰花油' }],
        candidates: [
          { id: 'hl1', productId: 'p1', startMs: 0, endMs: 6500, text: '冬天的干纹细纹', details: { highlight: '冬天的干纹细纹' } },
          { id: 'pr1', productId: 'p1', startMs: 10000, endMs: 16500, cueRange: [0, 0], text: '只要89块9', details: { composition: { price: { kind: 'current', evidence: [0] } } } },
        ],
      },
      transcript: [{ startMs: 11000, endMs: 13000, text: '今天只要89块9' }],
    });

    const cover = {
      finalCoverPath: join(finalDir, 'Resources', 'cover', 'COV.jpg'),
      width: 720,
      height: 1280,
    };
    const res = applyPackagingToJianyingDraft(draft, { timeline, facts, stagedAssets, cover });

    // Main track stays zero-gap & maintrack_adsorb stays true
    const mainSegs = res.info.tracks[0].segments;
    assert.equal(mainSegs.length, 2);
    assert.equal(mainSegs[0].target_timerange.start + mainSegs[0].target_timerange.duration, mainSegs[1].target_timerange.start);
    assert.equal(res.info.config.maintrack_adsorb, true);
    assert.equal(res.info.duration, 10_000_000);

    // 8 tracks assembled
    assert.equal(res.info.tracks.length, 8);
    // Sticker has exact scale {x:0.56,y:0.56} & transform {-251/720, -350/1280}, volume 0, full duration
    const stickerTrack = res.info.tracks[1];
    assert.equal(stickerTrack.segments[0].target_timerange.duration, 10_000_000);
    assert.deepEqual(stickerTrack.segments[0].clip.scale, { x: 0.56, y: 0.56 });
    assert.equal(stickerTrack.segments[0].volume, 0);

    // Covered subtitle ducked, condition subtitle retained
    const subTrack = res.info.tracks.find(t => t.name === '对白字幕');
    const subTexts = subTrack.segments.map(s => JSON.parse(res.info.materials.texts.find(m => m.id === s.material_id).content).text);
    assert.ok(!subTexts.includes('冬天的干纹细纹'));
    assert.ok(subTexts.includes('所有打体验的人'));
    assert.ok(subTexts.includes('每一个人补贴20块钱'));

    // Native cover attached without injecting still frame into Track 0
    assert.equal(res.info.cover.type, 'image');
    assert.equal(res.info.materials.drafts.length, 1);
    assert.equal(res.meta.draft_cover, 'draft_cover.jpg');

    // Native Jianying fidelity: check_flag: 47 on fancy inner text & price text, subtitle type, keyframe push-in, and calibrated scale
    const tplInnerText = res.info.materials.texts.find(t => t.type === 'text' && JSON.parse(t.content).text === '冬天的干纹细纹');
    assert.equal(tplInnerText.check_flag, 47);
    assert.equal(tplInnerText.use_effect_default_color, true);
    const priceMat = res.info.materials.texts.find(t => t.type === 'text' && JSON.parse(t.content).text === '¥89.9');
    assert.equal(priceMat.check_flag, 47);
    assert.equal(priceMat.use_effect_default_color, true);
    const subMat = res.info.materials.texts.find(t => t.type === 'subtitle');
    assert.equal(subMat.check_flag, 7);
    assert.ok(mainSegs[0].common_keyframes.some(k => k.property_type === 'KFTypeScaleX'));
    const hotScale = computeTemplateClipScale('纯植物小分子油', { innerScaleX: 2.244, maxWidthPx: 432 });
    assert.ok(hotScale >= 0.37 && hotScale <= 0.42, `expected ~0.39 for 爆款单品, got ${hotScale}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
