import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createCompanyService } from '../src/service.mjs';

const testRoot = path.resolve(import.meta.dirname, '../../../.tmp/company-settings-tests');
await mkdir(testRoot, { recursive: true });

async function startService(t) {
  const dataDir = await mkdtemp(path.join(testRoot, 'svc-'));
  const service = await createCompanyService({ dataDir, host: '127.0.0.1', port: 0, baseURL: 'http://127.0.0.1:4719' });
  await service.listen();
  let closed = false;
  const closeOnce = async () => {
    if (closed) return;
    closed = true;
    await service.close();
  };
  t.after(async () => {
    await closeOnce();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const origin = `http://127.0.0.1:${service.server.address().port}`;
  const req = async (route, { token, method = 'GET', body } = {}) => {
    const res = await fetch(`${origin}${route}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, data: await res.json() };
  };
  return { dataDir, closeOnce, req };
}

test('company settings default to standard 2.0 enhanced when unset, require admin for PUT, validate input, and persist across restart', async (t) => {
  const { dataDir, closeOnce, req } = await startService(t);
  const admin = { username: 'settings.admin', name: '设置管理员', password: 'Synthetic-Admin-Password-99!' };
  const employee = { username: 'settings.emp', name: '普通员工', password: 'Synthetic-Emp-Password-99!' };

  assert.equal((await req('/api/company/setup', { method: 'POST', body: admin })).status, 201);
  const adminToken = (await req('/api/company/login', { method: 'POST', body: admin })).data.token;
  assert.equal((await req('/api/company/users', { method: 'POST', token: adminToken, body: employee })).status, 201);
  const empToken = (await req('/api/company/login', { method: 'POST', body: employee })).data.token;

  assert.equal((await req('/api/company/settings')).status, 401);

  const initial = await req('/api/company/settings', { token: empToken });
  assert.equal(initial.status, 200);
  assert.deepEqual(initial.data.settings, {
    doubaoAsrMode: 'standard',
    doubaoAsrResourceId: '',
    doubaoAsrEnableEmotion: true,
    updatedAt: null,
  });

  const empPut = await req('/api/company/settings', {
    method: 'PUT',
    token: empToken,
    body: { doubaoAsrMode: 'standard', doubaoAsrResourceId: 'volc.seedasr.auc' },
  });
  assert.equal(empPut.status, 403);

  const badMode = await req('/api/company/settings', {
    method: 'PUT',
    token: adminToken,
    body: { doubaoAsrMode: 'invalid-mode', doubaoAsrResourceId: 'volc.seedasr.auc' },
  });
  assert.equal(badMode.status, 400);

  const badResource = await req('/api/company/settings', {
    method: 'PUT',
    token: adminToken,
    body: { doubaoAsrMode: 'standard', doubaoAsrResourceId: 'bad resource id!' },
  });
  assert.equal(badResource.status, 400);

  const flashSaved = await req('/api/company/settings', {
    method: 'PUT',
    token: adminToken,
    body: { doubaoAsrMode: 'flash', doubaoAsrResourceId: '', doubaoAsrEnableEmotion: false },
  });
  assert.equal(flashSaved.status, 200);
  assert.equal(flashSaved.data.settings.doubaoAsrMode, 'flash');
  assert.equal(flashSaved.data.settings.doubaoAsrEnableEmotion, false);

  const saved = await req('/api/company/settings', {
    method: 'PUT',
    token: adminToken,
    body: { doubaoAsrMode: 'standard', doubaoAsrResourceId: 'volc.seedasr.auc', doubaoAsrEnableEmotion: true },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.settings.doubaoAsrMode, 'standard');
  assert.equal(saved.data.settings.doubaoAsrResourceId, 'volc.seedasr.auc');
  assert.equal(saved.data.settings.doubaoAsrEnableEmotion, true);
  assert.ok(saved.data.settings.updatedAt);

  const empRead = await req('/api/company/settings', { token: empToken });
  assert.equal(empRead.status, 200);
  assert.equal(empRead.data.settings.doubaoAsrMode, 'standard');
  assert.equal(empRead.data.settings.doubaoAsrResourceId, 'volc.seedasr.auc');
  assert.equal(empRead.data.settings.doubaoAsrEnableEmotion, true);

  await closeOnce();
  const restarted = await createCompanyService({ dataDir, host: '127.0.0.1', port: 0, baseURL: 'http://127.0.0.1:4719' });
  await restarted.listen();
  try {
    const origin2 = `http://127.0.0.1:${restarted.server.address().port}`;
    const empLogin2 = await fetch(`${origin2}/api/company/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(employee),
    });
    const token2 = (await empLogin2.json()).token;
    const persistedRes = await fetch(`${origin2}/api/company/settings`, {
      headers: { authorization: `Bearer ${token2}` },
    });
    assert.equal(persistedRes.status, 200);
    const persisted = (await persistedRes.json()).settings;
    assert.equal(persisted.doubaoAsrMode, 'standard');
    assert.equal(persisted.doubaoAsrResourceId, 'volc.seedasr.auc');
    assert.equal(persisted.doubaoAsrEnableEmotion, true);
    assert.equal(persisted.updatedAt, saved.data.settings.updatedAt);
  } finally {
    await restarted.close();
  }
});
