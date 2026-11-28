import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createCompanyService } from '../src/service.mjs';
import { companyRequest, createCompanyClient } from '../../desktop/src/company-client.mjs';
import { createDesktopTextService } from '../../desktop/src/desktop-analysis-service.mjs';
import { createTeamExportHistory } from '../../../packages/daocut/studio/server/team-export-history.mjs';
import { recordPlanExports } from '../../../packages/daocut/studio/server/structure-export-history.mjs';

test('two employee clients share completed exports across independent folders, retry offline receipts and isolate other media', async t => {
  const base = resolve(import.meta.dirname, '../../../.tmp/team-export-tests');
  await mkdir(base, {recursive: true});
  const dir = await mkdtemp(join(base, 'company-'));
  let company;
  t.after(async () => { await company?.close(); await rm(dir, {recursive:true, force:true}); });
  const oldHome = process.env.DAOCUT_STUDIO_HOME;
  process.env.DAOCUT_STUDIO_HOME = dir;
  t.after(() => { if (oldHome === undefined) delete process.env.DAOCUT_STUDIO_HOME; else process.env.DAOCUT_STUDIO_HOME = oldHome; });
  company = await createCompanyService({dataDir:join(dir, 'db'), host:'127.0.0.1', port:0, baseURL:'http://127.0.0.1:4715'});
  await company.listen();
  const serverUrl = 'http://127.0.0.1:'+company.server.address().port;
  const coordinationId = createHash('sha256').update(JSON.stringify({serverUrl,caPem:''})).digest('hex');
  const alice = {username:'export.alice',name:'Alice',password:'Synthetic-Exports-42!'}, bob = {...alice,username:'export.bob',name:'Bob'};
  const post = async (route, body, token) => fetch(serverUrl+'/api/company/'+route, {method:'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
  assert.equal((await post('setup',alice)).status,201);
  const {token} = await (await post('login',alice)).json();
  assert.equal((await post('users',bob,token)).status,201);
  assert.equal((await post('exporthistory',{})).status,401);
  const libraries = ['library-employee-a','library-employee-b','library-unrelated'];
  await writeFile(join(dir,'prefs.json'), JSON.stringify({sharedAnalysis:{enabled:true,resultRoots:libraries.map(libraryId=>({libraryId,root:join(dir,libraryId),coordinationId}))}}));
  const roots = libraries.map(lib=>join(dir,lib)), asset='assets/live.mp4';
  for (const [i,root] of roots.entries()) {
    await mkdir(join(root,'assets'),{recursive:true});
    await writeFile(join(root,'assets','.daocut-source-media.json'),JSON.stringify({version:1,items:{[asset]:{mode:'reference',libraryId:libraries[i],libraryName:libraries[i],relativePath:'live.mp4',size:500,mtimeMs:1000,sha256:(i===2?'b':'a').repeat(64)}}}));
  }
  const clients = [];
  const boards = [];
  let offline = false;
  for (const user of [alice,bob]) {
    const client = createCompanyClient({dataDir:join(dir,user.name),appVersion:'test',allowLoopbackHttp:true,
      request:(profile,endpoint,options)=>{
        if (user===alice && offline) throw Object.assign(Error('unreachable'), {status:0});
        return companyRequest(profile,endpoint,options);
      }});
    client.configure({name:'Synthetic',serverUrl,caPem:''});
    assert.equal((await client.login(user)).status,'signed-in');
    clients.push(client);
    const bridge=createDesktopTextService({company:()=>client,roster:()=>{throw Error('unexpected model request');}});
    boards.push(createTeamExportHistory({getUser:()=>bridge({operation:'company-user'}),sync:body=>{
      return bridge({operation:'team-export-history',body});
    }}));
  }
  t.after(() => boards.forEach(board => board.close()));
  const key = await boards[0].binding(roots[0],asset);
  assert.equal(key,await boards[1].binding(roots[1],asset));
  const event = (id,user) => ({id,planId:'ai-test',exporterName:user.name,exporterAccount:user.username,exportedAt:new Date().toISOString(),method:'video',methodLabel:'成片'});
  const a=event('direct:first',alice), b=event('batch:second',bob);
  await Promise.all([boards[0].record(roots[0],[a],key),boards[1].record(roots[1],[b],key)]);
  await boards[0].record(roots[0],[a],key);
  await boards[0].read(roots[0]);
  let result=await boards[1].read(roots[1]);
  assert.equal(result.teamStatus,'current');
  assert.deepEqual(result.doc.plans['ai-test'].map(r=>r.exporterName).sort(),['Alice','Bob']);
  assert.deepEqual(Object.keys((await boards[1].read(roots[2])).doc.plans),[]);
  await boards[0].read(roots[0]);
  offline=true;
  await boards[0].record(roots[0],[event('direct:offline',alice)],key);
  const cached = await boards[0].read(roots[0]);
  assert.equal(cached.teamStatus,'unavailable');
  assert(cached.doc.plans['ai-test'].some(row => row.exporterName === 'Bob'));
  assert.equal((await boards[1].read(roots[1])).doc.plans['ai-test'].length,2);
  assert.equal(clients[0].state().status,'unavailable');
  assert.equal(clients[0].state().user,undefined);
  offline=false;await boards[0].read(roots[0]);
  assert.equal((await boards[1].read(roots[1])).doc.plans['ai-test'].length,3);
  const own=event('legacy-own',alice),other=event('legacy-other',bob);
  await recordPlanExports(roots[0],[own,other]);
  await boards[0].read(roots[0],{assetPath:asset,planIds:['ai-test']});
  result=await boards[1].read(roots[1]);
  assert(result.doc.plans['ai-test'].some(r=>r.id===own.id));
  assert(!result.doc.plans['ai-test'].some(r=>r.id===other.id));
  const body={media:'f'.repeat(64),after:0,records:[b]};
  await assert.rejects(clients[0].syncExportHistory({...body,coordinationId}),/另一员工/);
  await assert.rejects(clients[0].syncExportHistory({...body,coordinationId:'0'.repeat(64)}),/另一公司/);

  // Artifact metadata persists through SQLite artifactJson and is returned to peers
  const withArtifact = {
    ...event('direct:with-artifact', alice),
    artifact: {
      kind: 'mp4',
      relPath: 'exports/0123456789abcdef/ai-test/fedcba9876543210.mp4',
      size: 2048,
      sha256: 'c'.repeat(64),
      planRevision: 'd'.repeat(64),
    },
  };
  await boards[0].record(roots[0], [withArtifact], key);
  await boards[0].read(roots[0]);
  const peerRead = await boards[1].read(roots[1]);
  const received = peerRead.doc.plans['ai-test'].find(r => r.id === withArtifact.id);
  assert.deepEqual(received?.artifact, withArtifact.artifact);
});
