import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createCompanyService } from '../src/service.mjs';
import { presignS3Url, testTosBucketAccess } from '../src/tos-presign.mjs';

const testRoot = path.resolve(import.meta.dirname, '../../../.tmp/company-settings-tests');
await mkdir(testRoot, { recursive: true });

async function startService(t, options = {}) {
  const dataDir = await mkdtemp(path.join(testRoot, 'svc-'));
  const service = await createCompanyService({ dataDir, host: '127.0.0.1', port: 0, baseURL: 'http://127.0.0.1:4719', ...options });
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

test('TOS settings mask secrets, preserve credentials on partial update, validate S3 SigV4 presign and support admin connectivity test', async (t) => {
  const probed = [];
  const { req } = await startService(t, {
    tosTest: async (creds) => {
      probed.push({ bucket: creds.tosBucket, hasSecret: Boolean(creds.tosSecretAccessKey) });
      return { endpoint: creds.tosEndpoint, region: creds.tosRegion, bucket: creds.tosBucket };
    },
  });
  const admin = { username: 'tos.admin', name: 'TOS管理员', password: 'Synthetic-Admin-Password-99!' };
  const employee = { username: 'tos.emp', name: 'TOS员工', password: 'Synthetic-Emp-Password-99!' };
  assert.equal((await req('/api/company/setup', { method: 'POST', body: admin })).status, 201);
  const adminToken = (await req('/api/company/login', { method: 'POST', body: admin })).data.token;
  assert.equal((await req('/api/company/users', { method: 'POST', token: adminToken, body: employee })).status, 201);
  const empToken = (await req('/api/company/login', { method: 'POST', body: employee })).data.token;

  const beforeConfig = await req('/api/company/asr-audio/presign', { method: 'POST', token: empToken, body: { ext: 'mp3' } });
  assert.equal(beforeConfig.status, 409);

  const missingCreds = await req('/api/company/settings', {
    method: 'PUT',
    token: adminToken,
    body: {
      doubaoAsrMode: 'standard',
      tosEnabled: true,
      tosEndpoint: 'tos-s3-cn-beijing.volces.com',
      tosRegion: 'cn-beijing',
      tosBucket: 'synthetic-asr-bucket',
    },
  });
  assert.equal(missingCreds.status, 400);

  const syntheticAk = 'AKLT_SYNTHETIC_ACCESS_KEY_01';
  const syntheticSk = 'SYNTHETIC_SECRET_KEY_VALUE_FOR_TEST_ONLY';
  const saved = await req('/api/company/settings', {
    method: 'PUT',
    token: adminToken,
    body: {
      doubaoAsrMode: 'standard',
      tosEnabled: true,
      tosEndpoint: 'https://tos-s3-cn-beijing.volces.com/',
      tosRegion: 'cn-beijing',
      tosBucket: 'synthetic-asr-bucket',
      tosPrefix: '/asr-temp',
      tosAccessKeyId: syntheticAk,
      tosSecretAccessKey: syntheticSk,
    },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.settings.tosConfigured, true);
  assert.equal(saved.data.settings.tosEndpoint, 'tos-s3-cn-beijing.volces.com');
  assert.equal(saved.data.settings.tosPrefix, 'asr-temp/');
  assert.equal(saved.data.settings.tosHasCredentials, true);
  assert.equal(saved.data.settings.tosAccessKeyMasked, 'AKLT****Y_01');
  assert.equal(JSON.stringify(saved.data).includes(syntheticAk), false);
  assert.equal(JSON.stringify(saved.data).includes(syntheticSk), false);

  const partial = await req('/api/company/settings', {
    method: 'PUT',
    token: adminToken,
    body: { doubaoAsrMode: 'standard', tosEnabled: true, tosPrefix: 'asr-v2' },
  });
  assert.equal(partial.status, 200);
  assert.equal(partial.data.settings.tosConfigured, true);
  assert.equal(partial.data.settings.tosHasCredentials, true);
  assert.equal(partial.data.settings.tosPrefix, 'asr-v2/');

  const empPresign = await req('/api/company/asr-audio/presign', {
    method: 'POST',
    token: empToken,
    body: { contentType: 'audio/mpeg', ext: 'mp3' },
  });
  assert.equal(empPresign.status, 200);
  const { presign } = empPresign.data;
  assert.ok(presign.objectKey.startsWith('asr-v2/'));
  assert.ok(presign.objectKey.endsWith('.mp3'));
  for (const [key, method] of [['putUrl', 'PUT'], ['getUrl', 'GET'], ['deleteUrl', 'DELETE']]) {
    const parsed = new URL(presign[key]);
    assert.equal(parsed.hostname, 'synthetic-asr-bucket.tos-s3-cn-beijing.volces.com');
    assert.equal(parsed.searchParams.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256');
    assert.ok(parsed.searchParams.get('X-Amz-Credential')?.startsWith(`${syntheticAk}/`));
    assert.ok(/^[0-9a-f]{64}$/.test(parsed.searchParams.get('X-Amz-Signature') || ''));
    assert.ok(method);
  }
  assert.equal(JSON.stringify(presign).includes(syntheticSk), false);

  const empTest = await req('/api/company/settings/tos-test', { method: 'POST', token: empToken, body: {} });
  assert.equal(empTest.status, 403);

  const adminTest = await req('/api/company/settings/tos-test', { method: 'POST', token: adminToken, body: {} });
  assert.equal(adminTest.status, 200);
  assert.equal(adminTest.data.ok, true);
  assert.deepEqual(probed, [{ bucket: 'synthetic-asr-bucket', hasSecret: true }]);

  const badBoolean = await req('/api/company/settings', {
    method: 'PUT',
    token: adminToken,
    body: { doubaoAsrMode: 'standard', tosEnabled: 'false' },
  });
  assert.equal(badBoolean.status, 400);
  assert.match(badBoolean.data.error?.message || '', /布尔/);

  const upperSaved = await req('/api/company/settings', {
    method: 'PUT',
    token: adminToken,
    body: { doubaoAsrMode: 'standard', tosEnabled: true, tosEndpoint: 'HTTPS://TOS-S3-CN-BEIJING.VOLCES.COM/' },
  });
  assert.equal(upperSaved.status, 200);
  assert.equal(upperSaved.data.settings.tosEndpoint, 'tos-s3-cn-beijing.volces.com');
});

test('S3 SigV4 presign matches standard test vector, handles uppercase endpoints identically, and probe cleans up in finally', async () => {
  // AWS S3 SigV4 Query Auth Example 4 reference vector
  const awsVectorUrl = presignS3Url({
    method: 'GET',
    endpoint: 's3.amazonaws.com',
    region: 'us-east-1',
    bucket: 'examplebucket',
    key: 'test.txt',
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    expiresSeconds: 86400,
    now: new Date('2013-05-24T00:00:00Z'),
  });
  assert.equal(
    new URL(awsVectorUrl).searchParams.get('X-Amz-Signature'),
    'aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404',
  );

  // Uppercase vs lowercase endpoint produces identical signatures for PUT/GET/DELETE
  const now = new Date('2026-12-03T01:02:03Z');
  for (const method of ['PUT', 'GET', 'DELETE']) {
    const lowerUrl = presignS3Url({
      method,
      endpoint: 'tos-s3-cn-beijing.volces.com',
      region: 'cn-beijing',
      bucket: 'synthetic-asr-bucket',
      key: 'asr-v2/20261203/u1/sample.mp3',
      accessKeyId: 'AKLT_SYNTHETIC_01',
      secretAccessKey: 'SYNTHETIC_SK_01',
      expiresSeconds: 900,
      now,
    });
    const upperUrl = presignS3Url({
      method,
      endpoint: 'HTTPS://TOS-S3-CN-BEIJING.VOLCES.COM/',
      region: 'cn-beijing',
      bucket: 'synthetic-asr-bucket',
      key: 'asr-v2/20261203/u1/sample.mp3',
      accessKeyId: 'AKLT_SYNTHETIC_01',
      secretAccessKey: 'SYNTHETIC_SK_01',
      expiresSeconds: 900,
      now,
    });
    assert.equal(upperUrl, lowerUrl);
  }

  // Probe attempts DELETE in finally even when GET throws
  const seenMethods = [];
  await assert.rejects(
    testTosBucketAccess(
      {
        tosEndpoint: 'tos-s3-cn-beijing.volces.com',
        tosRegion: 'cn-beijing',
        tosBucket: 'synthetic-asr-bucket',
        tosAccessKeyId: 'AKLT_SYNTHETIC_01',
        tosSecretAccessKey: 'SYNTHETIC_SK_01',
      },
      {
        fetchImpl: async (_url, init) => {
          seenMethods.push(init.method);
          if (init.method === 'PUT') return new Response('', { status: 200 });
          if (init.method === 'GET') throw new Error('socket hangup on GET');
          if (init.method === 'DELETE') return new Response('', { status: 204 });
          return new Response('', { status: 500 });
        },
      },
    ),
    /socket hangup on GET/,
  );
  assert.deepEqual(seenMethods, ['PUT', 'GET', 'DELETE']);

  // Probe also attempts DELETE in finally even when PUT throws mid-transfer
  const seenOnPutThrow = [];
  await assert.rejects(
    testTosBucketAccess(
      {
        tosEndpoint: 'tos-s3-cn-beijing.volces.com',
        tosRegion: 'cn-beijing',
        tosBucket: 'synthetic-asr-bucket',
        tosAccessKeyId: 'AKLT_SYNTHETIC_01',
        tosSecretAccessKey: 'SYNTHETIC_SK_01',
      },
      {
        fetchImpl: async (_url, init) => {
          seenOnPutThrow.push(init.method);
          if (init.method === 'PUT') throw new Error('PUT interrupted after upload');
          if (init.method === 'DELETE') return new Response('', { status: 204 });
          return new Response('', { status: 500 });
        },
      },
    ),
    /PUT interrupted after upload/,
  );
  assert.deepEqual(seenOnPutThrow, ['PUT', 'DELETE']);
  assert.equal(typeof createHmac, 'function');
});
