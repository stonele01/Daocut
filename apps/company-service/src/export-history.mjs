import { CompanyDataError } from './company-data.mjs';

const token = (value, limit) => typeof value === 'string' && value.length <= limit && /^[a-z0-9:_-]+$/i.test(value);
const REL_MP4_RE = /^exports\/[a-f0-9]{16}\/[A-Za-z0-9._-]{1,128}\/[a-f0-9]{16}\.mp4$/;

function validateArtifact(raw) {
  if (raw === undefined || raw === null) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new CompanyDataError('导出成片元数据无效');
  if (raw.kind !== 'mp4' || typeof raw.relPath !== 'string' || !REL_MP4_RE.test(raw.relPath) || raw.relPath.includes('..')) {
    throw new CompanyDataError('导出成片路径无效');
  }
  if (!Number.isSafeInteger(raw.size) || raw.size <= 0 || raw.size > 4 * 1024 * 1024 * 1024) {
    throw new CompanyDataError('导出成片大小无效');
  }
  if (typeof raw.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(raw.sha256)) {
    throw new CompanyDataError('导出成片校验值无效');
  }
  if (typeof raw.planRevision !== 'string' || !/^[a-f0-9]{64}$/.test(raw.planRevision)) {
    throw new CompanyDataError('导出方案版本无效');
  }
  if (raw.durationMs !== undefined && (!Number.isSafeInteger(raw.durationMs) || raw.durationMs < 0)) {
    throw new CompanyDataError('导出成片时长无效');
  }
  return {
    kind: 'mp4',
    relPath: raw.relPath,
    size: raw.size,
    sha256: raw.sha256,
    planRevision: raw.planRevision,
    ...(raw.durationMs !== undefined ? { durationMs: raw.durationMs } : {}),
  };
}

/** An authenticated employee can append their own exports and read new entries for the same recording. */
export function createExportHistory(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS company_plan_export (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, media TEXT NOT NULL, event TEXT NOT NULL, plan TEXT NOT NULL,
    userId TEXT NOT NULL REFERENCES user(id), name TEXT NOT NULL, account TEXT NOT NULL,
    exportedAt TEXT NOT NULL, method TEXT NOT NULL, methodLabel TEXT NOT NULL, artifactJson TEXT,
    UNIQUE(media, plan, event)
  ); CREATE INDEX IF NOT EXISTS company_plan_export_cursor ON company_plan_export(media, seq);`);
  const cols = db.pragma('table_info(company_plan_export)');
  if (!cols.some(c => c.name === 'artifactJson')) {
    db.exec('ALTER TABLE company_plan_export ADD COLUMN artifactJson TEXT');
  }
  const insert = db.prepare(`INSERT INTO company_plan_export(media,event,plan,userId,name,account,exportedAt,method,methodLabel,artifactJson)
    VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(media,plan,event) DO UPDATE SET artifactJson = COALESCE(company_plan_export.artifactJson, excluded.artifactJson)`);
  const newer = db.prepare(`SELECT seq,event AS id,plan AS planId,name AS exporterName,account AS exporterAccount,
    exportedAt,method,methodLabel,artifactJson FROM company_plan_export WHERE media=? AND seq>? ORDER BY seq LIMIT 129`);
  return db.transaction((user, { media, after, records }) => {
    if (typeof media !== 'string' || !/^[a-f0-9]{64}$/.test(media) || !Number.isSafeInteger(after) || after < 0 ||
      !Array.isArray(records) || records.length > 64) throw new CompanyDataError('导出记录请求无效');
    for (const r of records) {
      if (!r || !token(r.id, 256) || !token(r.planId, 128) || Object.hasOwn(Object.prototype, r.planId) || !token(r.method, 64) ||
          typeof r.methodLabel !== 'string' || !r.methodLabel.trim() || r.methodLabel.length > 80 ||
          typeof r.exportedAt !== 'string' || r.exportedAt.length !== 24 || !Number.isFinite(Date.parse(r.exportedAt)) ||
          new Date(r.exportedAt).toISOString() !== r.exportedAt) throw new CompanyDataError('导出记录字段无效');
      if (r.exporterAccount !== user.username) throw new CompanyDataError('导出记录属于另一员工');
      const artifact = validateArtifact(r.artifact);
      insert.run(media, r.id, r.planId, user.id, user.name || user.username, user.username, r.exportedAt, r.method, r.methodLabel, artifact ? JSON.stringify(artifact) : null);
    }
    const rows = newer.all(media, after).map(({ artifactJson, ...row }) => {
      if (!artifactJson) return row;
      try { return { ...row, artifact: JSON.parse(artifactJson) }; } catch { return row; }
    });
    return { rows: rows.slice(0, 128), more: rows.length > 128 };
  });
}
