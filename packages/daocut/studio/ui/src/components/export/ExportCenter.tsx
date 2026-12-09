import '../../lib/storage-migration.ts';
/**
 * The export center: the project menu's "Export".
 *
 * Organized by where the film is going, not by format: a platform, an editor, a GIF, the sound, stills. Each
 * destination has its own few settings and a one-line summary of what comes out, and one primary button says what
 * happens.
 *
 * Everything renders on this machine, in Studio's server (see lib/export-jobs): the dialog closes as soon as the
 * exports are queued, and the export tray follows them.
 *
 * What was chosen last time for each destination is kept in this browser (localStorage) and comes back next time.
 */
import {
  Check, ChevronDown, Clapperboard, Film, FolderOpen, Loader2, X,
} from 'lucide-react';
import React from 'react';
import { createPortal } from 'react-dom';

import { useLanguage, useT } from '@/i18n';
import { studioHost } from '@/lib/host';
import { MenuSelect } from '@/components/MenuSelect';
import { CustomFrame } from '@/components/FramePicker';
import { FRAME_RATES } from '@/lib/timecode';
import { api } from '@/api';
import { StructureExportSelectionChangedError, type StructureBatchExportSelection } from '@/lib/structure-export-selection';
import { relevantExportSourceIssues, type ExportSourceIssue } from '@/lib/export-source-issues';
import {
  CODEC_LABEL,
  exportEstimateBytes,
  exportFilmPixels,
  exportFramedDims,
  rangeMarks,
  type ExportQuality,
  type ExportVideoCodec,
} from '@/lib/export-spec';
import {
  formatBytes,
  formatFilmTime,
  listExports,
  probeFps,
  startExports,
  type ExportCapabilities,
  type ExportJob,
  type ExportRequest,
  type NleAlpha,
} from '@/lib/export-jobs';
import { FILM_FRAME_IDS, filmFrameBox, filmFrameRatio, type FilmFrameFill, type FilmFrameId } from '@/lib/film-frame';

type Dest = 'video' | 'nle';

const DESTS: readonly { id: Dest; icon: React.ReactNode }[] = [
  { id: 'video', icon: <Film size={16} /> },
  { id: 'nle', icon: <Clapperboard size={16} /> },
];

/** XML destinations: names are not translated; formats and help stay with their editor. */
const NLE_APPS = {
  premiere: { name: 'Premiere Pro', format: 'xml', hint: 'exportCenter.nleHintPremiere' },
  resolve: { name: 'DaVinci Resolve', format: 'xml', hint: 'exportCenter.nleHintResolve' },
  finalcut: { name: 'Final Cut Pro', format: 'fcpxml', hint: 'exportCenter.nleHintFinalCut' },
} as const;
const DRAFT_APP_NAME = { jianying: '剪映', capcut: 'CapCut' } as const;

/** "As now" in a frame choice: the delivery frame picked beside the player. */
type FrameChoice = FilmFrameId | 'current';

/** The stems the server makes (exports.mjs STEMS): a video's own sound is the footage's, whatever the timeline calls it. */
type StemKind = 'voice' | 'music' | 'sfx' | 'footage';

interface Settings {
  dest: Dest;
  video: {
    codec: ExportVideoCodec;
    shortEdge: number;
    fps: number | 'source';
    quality: ExportQuality;
    frame: FrameChoice;
    fill: FilmFrameFill;
    audio: boolean;
    burn: boolean;
    sidecar: 'none' | 'srt' | 'vtt';
  };
  /** the app it is for: `draft` 剪映 (in Chinese) or CapCut (elsewhere), the same draft; `auto`: the draft when that app
      is on this computer, else Premiere Pro */
  nle: { app: 'auto' | 'draft' | keyof typeof NLE_APPS; fps: number | 'source'; audio: 'clips' | 'stems'; subtitles: boolean;
    /** How the pages are written: for a draft, and for Premiere Pro or DaVinci Resolve (Final Cut Pro takes ProRes). */
    alphaDraft: NleAlpha; alphaXml: NleAlpha };
  /** Where exports are written. Empty = the default folder. */
  folder: string;
}

const DEFAULTS: Settings = {
  dest: 'video',
  video: {
    codec: 'h264', shortEdge: 1080, fps: 'source', quality: 'high', frame: 'current', fill: 'contain', audio: true, burn: true, sidecar: 'none',
  },
  nle: { app: 'auto', fps: 'source', audio: 'clips', subtitles: true, alphaDraft: 'auto', alphaXml: 'prores4444' },
  folder: '',
};

const STORE_KEY = 'daocut.exportCenter.v1';

/** What was chosen last time; older unsupported destinations fall back cleanly to video export. */
function loadSettings(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null') as Partial<Settings> | null;
    if (!raw || typeof raw !== 'object') return DEFAULTS;
    const nle = { ...DEFAULTS.nle, ...raw.nle };
    if (nle.app !== 'auto' && nle.app !== 'draft' && !Object.hasOwn(NLE_APPS, nle.app)) nle.app = 'auto';
    return {
      dest: raw.dest === 'video' || raw.dest === 'nle' ? raw.dest : DEFAULTS.dest,
      video: { ...DEFAULTS.video, ...raw.video },
      nle,
      folder: typeof raw.folder === 'string' ? raw.folder : '',
    };
  } catch {
    return DEFAULTS;
  }
}

function saveSettings(s: Settings): void {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(s)); } catch { /* storage off (private window) */ }
}

const SHORT_EDGES = [480, 720, 1080, 1440, 2160];
/** A video's rates: the project's list (lib/timecode), one spec for both. */
const FPS_CHOICES = FRAME_RATES;
const VIDEO_CODECS: ExportVideoCodec[] = ['h264', 'hevc', 'prores422hq', 'prores4444', 'hevc_alpha', 'vp9', 'png'];
/** The rates editors take; a source at another NTSC rate (23.976, 59.94) comes as the "source" choice. */
const NLE_FPS = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60];
/** How a draft and an XML write their pages (exports.mjs), the default first. */
const NLE_ALPHA: Record<'draft' | 'xml', readonly NleAlpha[]> = { draft: ['auto', 'png', 'prores'], xml: ['prores4444', 'png'] };
const NLE_ALPHA_NAME: Record<Exclude<NleAlpha, 'auto'>, string> = { png: 'PNG', prores: 'ProRes', prores4444: 'ProRes 4444' };
const VIDEO_SRC = /\.(mp4|m4v|mov|webm|mkv|avi|ogv)$/i;

/** Whether this machine's ffmpeg makes a codec (unknown until the server answers: assumed yes). */
function codecAvailable(codec: ExportVideoCodec, can: ExportCapabilities | null): boolean {
  if (!can) return true;
  switch (codec) {
    case 'h264': return can.h264;
    case 'hevc': return can.hevc;
    case 'hevc_alpha': return can.hevcAlpha;
    case 'vp9': return can.vp9;
    case 'prores422hq':
    case 'prores4444': return can.prores;
    case 'png': return true;
  }
}

export interface ExportCenterProps {
  /** Checked plans use this dialog for separate drafts or a single combined Jianying project. */
  structureBatch?: StructureBatchExportSelection;
  open: boolean;
  onClose: () => void;
  projectId: string;
  /** Ensure the current film edits reached disk before the server reads the project. */
  beforeExport?: () => Promise<void>;
  title: string;
  /** The film's length. */
  durationMs: number;
  stage: { w: number; h: number };
  /** The delivery frame picked beside the player. */
  frame: FilmFrameId;
  /**
   * What the timeline shows (its picture clips and sounds): scene boundaries for the range, the count of scene
   * stills, which stems there are. Missing: the range is the whole film or a part from 0, and the server finds the rest.
   */
  film?: {
    scenes: readonly { startMs: number; durMs: number; label: string; src?: string }[];
    sounds: readonly { kind: Exclude<StemKind, 'footage'>; durMs: number; src?: string }[];
  } | null;
  /** Where the playhead is: the poster is that frame (the middle of the film without it). */
  playheadMs?: number;
  /** The timeline's motion-graphic blocks: a transparent export can be just one of them. */
  mgBlocks?: readonly { clipId: string; label: string; startMs: number; durMs: number; src?: string }[];
  /** From a block's "Export this clip": opens on transparent assets with that block chosen. */
  focusClipId?: string;
  /** The exports were queued (the tray shows them). */
  onQueued?: (jobs: ExportJob[]) => void;
  /** The project's frame rate (`.film/settings.json`, else its footage's): a video's rate unless another is picked. */
  projectFps?: number;
  /** Media files the film uses that are gone: an export that draws or plays the film stops at them, so it is held back. */
  missingFiles?: readonly string[];
  sharedSourceIssues?: readonly ExportSourceIssue[];
}

/** What draws or plays the film, and so needs every file it uses. */
const RENDERS: ReadonlySet<Dest> = new Set(['video']);

export function ExportCenter(props: ExportCenterProps) {
  const { open, onClose } = props;
  const batch = props.structureBatch;
  const t = useT();
  const language = useLanguage();
  const [can, setCan] = React.useState<ExportCapabilities | null>(null);
  /** 剪映 and CapCut on this computer: an editing project for one goes into its drafts */
  const [draftApps, setDraftApps] = React.useState<{ jianying: boolean; capcut: boolean }>({ jianying: false, capcut: false });
  const [s, setS] = React.useState<Settings>(DEFAULTS);
  const [hydrated, setHydrated] = React.useState(false);
  const [range, setRange] = React.useState<{ on: boolean; from: number; to: number }>({ on: false, from: 0, to: 0 });
  const [working, setWorking] = React.useState<string | null>(null);
  const [result, setResult] = React.useState<{ ok: boolean; text: string } | null>(null);
  const [defaultFolder, setDefaultFolder] = React.useState<string>('');
  /** How many subtitle cues the film has (null until the server says). */
  const [captionCount, setCaptionCount] = React.useState<number | null>(null);
  /** The footage's frame rate, as an editor's rate (an editor wants the source's exact rate: 29.97 in a 30 timeline slips a frame every 1,000). */
  const [nleSourceFps, setNleSourceFps] = React.useState<number | null>(null);
  /** The folder being typed after "Change…" (null when not editing). */
  const [folderDraft, setFolderDraft] = React.useState<string | null>(null);
  /** What the files are called, as typed here: the project's name to begin with, and when left empty. */
  const [exportName, setExportName] = React.useState<string>('');
  /** Whether that name was typed over: only then is it sent, so a dialog left alone exports as it always did. */
  const [nameTyped, setNameTyped] = React.useState(false);
  const batchSession = React.useRef(false);
  const [batchDestination, setBatchDestination] = React.useState<'jianying' | 'folder'>('folder');
  const [batchMode, setBatchMode] = React.useState<'separate' | 'combined'>('separate');
  const [jianyingFolder, setJianyingFolder] = React.useState<string | null>(null);
  const [duplicateConfirmOpen, setDuplicateConfirmOpen] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    let alive = true;
    batchSession.current = Boolean(batch);
    const loaded = loadSettings();
    setS(loaded);
    setHydrated(true);
    setResult(null);
    setWorking(null);
    setFolderDraft(null);
    setDuplicateConfirmOpen(false);
    /* a name is this export's, not a setting: each visit starts from the project's own */
    setExportName(batch?.title ?? props.title);
    setNameTyped(false);
    setRange((r) => ({ ...r, on: false }));
    if (batch) {
      setDefaultFolder('');
      setJianyingFolder(null); setBatchDestination('folder'); setBatchMode('separate');
      // Use the parent's batch output root, independent of installed editor settings and the active draft.
      setS({ ...loaded, folder: '' });
      void api.structureExports(batch.projectId).then(r => { if (alive) { setDefaultFolder(r.folder); setJianyingFolder(r.jianyingFolder ?? null); setBatchDestination(r.jianyingFolder ? 'jianying' : 'folder'); } }).catch(e => { if (alive) setResult({ ok: false, text: String(e.message ?? e) }); });
    } else void listExports(props.projectId).then((r) => { if (!alive) return; setCan(r.can); setDraftApps({ jianying: Boolean(r.drafts?.jianying), capcut: Boolean(r.drafts?.capcut) }); setDefaultFolder(r.folder); setCaptionCount(r.subtitles ?? 0); }).catch(() => {});
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  React.useEffect(() => {
    if (hydrated && open && !batchSession.current) saveSettings(s);
  }, [s, hydrated, open]);

  React.useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || working) return;
      if (duplicateConfirmOpen) setDuplicateConfirmOpen(false);
      else onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, working, duplicateConfirmOpen]);

  const stage = props.stage;
  const totalMs = props.durationMs;
  const film = props.film ?? null;
  const soundKinds = React.useMemo(
    () => new Set<StemKind>((film?.sounds ?? []).filter((x) => x.durMs > 0).map((x) => (x.src && VIDEO_SRC.test(x.src) ? 'footage' : x.kind))),
    [film],
  );
  const knownSilent = film != null && soundKinds.size === 0;

  const captions = captionCount ?? 0;

  /* the first footage clip's rate, for the editor's "source" choice */
  const footageSrc = React.useMemo(
    () => [...(film?.scenes ?? [])].sort((a, b) => a.startMs - b.startMs).find((sc) => sc.src && VIDEO_SRC.test(sc.src))?.src ?? null,
    [film],
  );
  React.useEffect(() => {
    setNleSourceFps(null);
    if (!open || batch || !footageSrc) return undefined;
    let live = true;
    void probeFps(props.projectId, footageSrc).then((fps) => {
      if (!live || fps == null) return;
      setNleSourceFps(NLE_FPS.find((f) => Math.abs(f - fps) < 0.05) ?? null);
    }).catch(() => {});
    return () => { live = false; };
  }, [open, footageSrc, props.projectId, !!batch]);

  /* where a part can start and end: the picture clips' edges, each named by its clips (rangeMarks) */
  const boundaries = React.useMemo(() => rangeMarks(film?.scenes ?? [], totalMs), [film, totalMs]);

  React.useEffect(() => {
    setRange((r) => ({ ...r, from: 0, to: totalMs }));
  }, [totalMs]);

  const exportRange = range.on && range.to > range.from && (range.from > 0 || range.to < totalMs)
    ? { fromMs: range.from, toMs: range.to }
    : undefined;
  const rangeMs = exportRange ? exportRange.toMs - exportRange.fromMs : totalMs;
  const rangeSec: [number, number] | undefined = exportRange ? [exportRange.fromMs / 1000, exportRange.toMs / 1000] : undefined;

  const resolveFrame = (f: FrameChoice): FilmFrameId => (f === 'current' ? props.frame : f);
  /* 'source' is the project's own rate */
  const projectFps = props.projectFps ?? 30;
  const fpsFor = (f: number | 'source'): number => (f === 'source' ? projectFps : f);

  const patch = <K extends keyof Settings>(key: K, value: Partial<Settings[K]> | Settings[K]) => {
    setS((prev) => ({
      ...prev,
      [key]: typeof value === 'object' && !Array.isArray(value) && value !== null
        ? { ...(prev[key] as object), ...(value as object) }
        : value,
    }));
  };

  const dest: Dest = batch ? 'nle' : DESTS.some((d) => d.id === s.dest) ? s.dest : 'video';
  const outMs = rangeMs;
  const videoCodec: ExportVideoCodec = codecAvailable(s.video.codec, can) && VIDEO_CODECS.includes(s.video.codec) ? s.video.codec : 'h264';
  /* the same draft is 剪映's or CapCut's: the one on this computer, else (both or neither) 剪映 in Chinese and CapCut in
     any other language; always by its own name */
  const known: 'jianying' | 'capcut' = language === 'zh-CN' ? 'jianying' : 'capcut';
  const draftApp = draftApps[known] || !draftApps[known === 'jianying' ? 'capcut' : 'jianying'] ? known : known === 'jianying' ? 'capcut' : 'jianying';
  const draftHere = draftApps[draftApp];
  /** a translation naming the draft's app */
  const tApp = (path: string) => t(path).replaceAll('{app}', DRAFT_APP_NAME[draftApp]);
  const nleApp = s.nle.app === 'auto' ? (draftHere ? 'draft' : 'premiere') : s.nle.app;
  /* a draft goes into its app's drafts folder, whatever folder is picked */
  const toDrafts = !batch && dest === 'nle' && nleApp === 'draft' && draftHere;
  /* Final Cut Pro takes ProRes only: no choice */
  const nleAlphaKind = nleApp === 'draft' ? 'draft' : nleApp === 'finalcut' ? null : 'xml';
  const nleAlphaPicked = nleAlphaKind === 'draft' ? s.nle.alphaDraft : s.nle.alphaXml;
  const nleAlpha: NleAlpha = !nleAlphaKind ? 'prores4444'
    : NLE_ALPHA[nleAlphaKind].includes(nleAlphaPicked) && (!nleAlphaPicked.startsWith('prores') || codecAvailable('prores4444', can)) ? nleAlphaPicked : NLE_ALPHA[nleAlphaKind][0];
  const codecName = (c: ExportVideoCodec) => CODEC_LABEL[c] + (c === 'png' ? ` ${t('exportCenter.sequence')}` : '');

  /* ── the exports this screen asks for ── */
  const requests = React.useMemo((): ExportRequest[] => {
    const ranged = rangeSec ? { range: rangeSec } : {};
    /* subtitles drawn into the picture: only a film that has some */
    const burn = (on: boolean) => (captions > 0 && on ? { burnSubtitles: true } : {});
    switch (dest) {
      case 'video': {
        const v = s.video;
        return [{
          kind: 'video', codec: videoCodec, frame: resolveFrame(v.frame), fill: v.fill, shortEdge: v.shortEdge, fps: fpsFor(v.fps),
          quality: v.quality, audio: v.audio, label: codecName(videoCodec), ...burn(v.burn),
          ...(captions > 0 && v.sidecar !== 'none' && videoCodec !== 'png' ? { sidecar: v.sidecar } : {}), ...ranged,
        }];
      }
      case 'nle':
        return [{
          kind: 'nle', format: nleApp === 'draft' ? draftApp : NLE_APPS[nleApp].format, fps: s.nle.fps === 'source' ? (nleSourceFps ?? projectFps) : s.nle.fps, audio: s.nle.audio, media: 'copy', alpha: nleAlpha,
          subtitles: s.nle.subtitles, label: nleApp === 'draft' ? tApp('exportCenter.nleDraftTitle') : `${NLE_APPS[nleApp].name} XML`,
        }];
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dest, s, can, nleApp, nleAlpha, draftApp, rangeSec?.[0], rangeSec?.[1], props.frame, nleSourceFps, captions]);

  /* a range, not a size: what is in the picture decides a video's size (export-spec.ts) */
  const estBytes = React.useMemo(() => requests.reduce<[number, number]>(([low, high], r) => {
    if (r.kind === 'video') {
      const frame = r.frame ?? 'native', fill = r.fill ?? 'contain';
      const size = exportFramedDims(stage, frame, fill, r.shortEdge ?? Math.min(stage.w, stage.h));
      const [a, b] = exportEstimateBytes({
        codec: r.codec, size, filmPixels: exportFilmPixels(stage, frame, fill, size), fps: r.fps, quality: r.quality, durationMs: rangeMs,
        audio: r.audio && r.codec !== 'png' && !knownSilent,
      });
      return [low + a, high + b];
    }
    return [low, high];
  }, [0, 0]), [requests, stage, rangeMs, knownSilent]);
  /* "about 0.8 MB–8 MB"; one size when both ends read the same */
  const estText = estBytes[1] > 0 ? [...new Set(estBytes.map((b) => formatBytes(b)))].join('–') : '';

  const folder = batch && batchDestination === 'jianying' ? jianyingFolder ?? '' : s.folder || defaultFolder;

  const fileCount = requests.reduce((n, r) => n + (r.kind === 'video' && r.sidecar ? 2 : 1), 0);

  /* files the film uses that are gone: said first, by name, before anything is queued (it would stop at them) */
  const missing = props.missingFiles ?? [];
  const missingReason = missing.length && RENDERS.has(dest)
    ? t('exportCenter.missingMedia').replace('{n}', String(missing.length))
      .replace('{files}', missing.slice(0, 3).map((f) => f.split('/').pop()).join(', ') + (missing.length > 3 ? ', …' : ''))
    : null;
  // Nested page dependencies are checked again by the server; another clip must not block this clip alone.
  const sourceIssues = relevantExportSourceIssues(props.sharedSourceIssues ?? [], dest);
  const sharedSourceReason = sourceIssues.length
    ? t('exportCenter.sharedSourceUnavailable').replace('{files}', sourceIssues.slice(0, 3).map(issue => issue.path.split('/').pop()).join(', ') + (sourceIssues.length > 3 ? ', …' : ''))
    : null;
  const emptyReason = ((): string | null => {
    if (batch) return batch.ordinals.length ? null : '请先勾选方案';
    if (sharedSourceReason) return sharedSourceReason;
    if (missingReason) return missingReason;
    if (!totalMs) return t('exportCenter.emptyFilm');
    return null;
  })();

  const executeBatchExport = async (overridePlanIds?: string[]) => {
    if (!batch || working) return;
    if (!folder) { setResult({ ok: false, text: t('exportCenter.noFolder') }); return; }
    setDuplicateConfirmOpen(false);
    setWorking('正在保存并固定所选版本…');
    try {
      await batch.onExport({ name: exportName.trim() || batch.title, folder, destination: batchDestination, mode: batchMode }, overridePlanIds);
      onClose();
    } catch (e) {
      if (e instanceof StructureExportSelectionChangedError) onClose();
      else setResult({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
    finally { setWorking(null); }
  };

  /* ── doing it ── */
  const queue = async (jobs: ExportRequest[]) => {
    if (working) return;
    setResult(null);
    if (batch) {
      if (!folder) { setResult({ ok: false, text: t('exportCenter.noFolder') }); return; }
      if (batch.exportedPlans?.length) {
        setDuplicateConfirmOpen(true);
        return;
      }
      await executeBatchExport();
      return;
    }
    if (sharedSourceReason || missingReason) {
      setResult({ ok: false, text: sharedSourceReason || missingReason! });
      return;
    }
    if (!folder) {
      setResult({ ok: false, text: t('exportCenter.noFolder') });
      return;
    }
    setWorking(t('exportCenter.queueing'));
    try {
      await props.beforeExport?.();
      /* the name typed here, unless there is none or its field is hidden (a draft is named by its app): every way out
         of this screen comes through here */
      const typed = nameTyped && !toDrafts ? exportName.trim() : '';
      const named = typed ? jobs.map((job) => ({ ...job, name: typed })) : jobs;
      const queued = await startExports(props.projectId, named, s.folder || undefined);
      props.onQueued?.(queued);
      onClose();
    } catch (e) {
      setResult({ ok: false, text: e instanceof TypeError ? t('exportCenter.engineDown') : (e instanceof Error ? e.message : String(e)) });
    } finally {
      setWorking(null);
    }
  };

  const commitFolder = () => {
    if (folderDraft == null) return;
    const next = folderDraft.trim();
    patch('folder', next === defaultFolder ? '' : next);
    setFolderDraft(null);
  };
  /* the app's own folder dialog where there is an app (lib/host.ts `folders`); in a browser, the path typed */
  /* the system's folder dialog: the app's own where there is an app (lib/host.ts `folders`), else the one Studio opens
     on this computer for the page; only where neither can, the path is typed */
  const [picking, setPicking] = React.useState(false);
  const changeFolder = async () => {
    if (picking) return;
    setPicking(true);
    try {
      const ask = { title: t('exportCenter.pickTitle'), button: t('exportCenter.pickButton'), ...(folder ? { at: folder } : {}) };
      const pick = studioHost?.folders?.pick;
      const picked = pick ? await pick(ask) : await api.pickFolder(ask.title, ask.at);
      if (picked) patch('folder', picked === defaultFolder ? '' : picked);
    } catch {
      setFolderDraft(folder);
    } finally {
      setPicking(false);
    }
  };

  if (!open || typeof document === 'undefined') return null;

  const primaryLabel = working
    ?? (batch ? batchMode === 'combined' ? '导出 1 个剪映工程' : `批量导出 ${batch.ordinals.length} 份剪映草稿` : fileCount > 1 ? t('exportCenter.exportN').replace('{n}', String(fileCount)) : t('exportCenter.export'));
  const disabled = Boolean(working) || Boolean(emptyReason) || !folder;

  return createPortal(
    <div
      /* a plain dim, no backdrop blur: a blur over the whole window is drawn again on every frame of a wheel scroll in
         the dialog, and the window flickered on macOS */
      className="fixed inset-0 z-[130] flex items-center justify-center bg-black/50 p-4"
      onClick={() => { if (!working) onClose(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('exportCenter.title')}
        className="flex h-[min(640px,calc(100vh-32px))] w-full max-w-[880px] overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-lg)]"
        style={{ animation: 'daocut-rise 0.16s ease-out both' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* left: destinations */}
        {/* the list scrolls when the window is short; the note under it stays whole */}
        <nav className="flex min-h-0 w-[212px] shrink-0 flex-col border-r border-[var(--border-soft)] bg-[var(--surface-2)]">
          <h2 className="shrink-0 px-5 pb-2 pt-4 text-[15px] font-semibold tracking-tight text-[var(--text)]">{t('exportCenter.title')}</h2>
          <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain px-3 pb-2">
          {DESTS.filter(d => !batch || d.id === 'nle').map((d) => {
            const on = dest === d.id;
            return (
              <button
                key={d.id}
                type="button"
                aria-pressed={on}
                onClick={() => { patch('dest', d.id); setResult(null); }}
                className={`flex items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition ${
                  on ? 'bg-[var(--surface)] shadow-[var(--shadow-sm)]' : 'hover:bg-[var(--bg-hover)]'
                }`}
              >
                <span className={`mt-0.5 shrink-0 ${on ? 'text-[var(--text)]' : 'text-[var(--text-muted)]'}`}>{d.icon}</span>
                <span className="min-w-0">
                  <span className={`block text-[13px] font-medium ${on ? 'text-[var(--text)]' : 'text-[var(--text-muted)]'}`}>
                    {t(`exportCenter.dest.${d.id}`)}
                  </span>
                  <span className="block text-[11px] leading-snug text-[var(--text-faint)]">{tApp(`exportCenter.destHint.${d.id}`)}</span>
                </span>
              </button>
            );
          })}
          </div>
          <div className="shrink-0 border-t border-[var(--border-soft)] px-5 py-3 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
            {t('exportCenter.engineDesktop')}
          </div>
        </nav>

        {/* right: settings and summary */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-2 px-5 pb-1 pt-4">
            <div className="min-w-0 flex-1">
              <h3 className="text-[14px] font-semibold text-[var(--text)]">{batch ? `已选 ${batch.ordinals.length} 条方案` : t(`exportCenter.dest.${dest}`)}</h3>
              <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--text-muted)]">{batch ? batchMode === 'combined' ? '所选方案按编号接在同一条时间线上，优先使用个人修改' : '每条单独导出剪映草稿，优先使用对应的个人修改' : tApp(`exportCenter.destDesc.${dest}`)}</p>
            </div>
            <button
              type="button"
              onClick={onClose}
              disabled={Boolean(working)}
              aria-label={t('exportDialog.close')}
              className="self-start rounded-lg p-1 text-[var(--text-faint)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
            >
              <X size={16} />
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-4 pt-3">
            <div className="flex flex-col gap-5">
              {batch ? <>
                <Field label="工程方式">
                  <div className="flex flex-wrap gap-2" role="group" aria-label="工程方式">
                    {(['separate', 'combined'] as const).map(mode => <button key={mode} type="button" disabled={Boolean(working)} aria-pressed={batchMode === mode} onClick={() => { setBatchMode(mode); setResult(null); }} style={batchMode === mode ? { borderColor: 'var(--accent)', backgroundColor: 'var(--accent)', color: 'var(--on-accent)' } : undefined} className="flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-2 text-[13px] transition duration-150 hover:bg-[var(--bg-hover)] active:scale-95 disabled:opacity-40"><Check size={13} className={`transition-opacity duration-150 ${batchMode === mode ? 'opacity-100' : 'opacity-0'}`} />{mode === 'separate' ? '每条一个工程' : '合并到一个工程'}</button>)}
                  </div>
                  <p className="mt-2 text-[12px] leading-relaxed text-[var(--text-muted)]">{batchMode === 'combined' ? '相邻方案之间留 5 秒空白。保留每条方案的片段、字幕和倍速，画布使用第一条方案的尺寸。' : '保持当前方式，每条方案生成独立的剪映工程。'}</p>
                </Field>
                <Field label="导出到">
                  <div className="flex gap-2">
                    <button type="button" disabled={!jianyingFolder || Boolean(working)} aria-pressed={batchDestination === 'jianying'} onClick={() => setBatchDestination('jianying')} className={`rounded-lg border px-3 py-2 text-[13px] transition hover:bg-[var(--bg-hover)] active:scale-95 disabled:opacity-40 ${batchDestination === 'jianying' ? 'border-[var(--accent)] text-[var(--accent)]' : 'border-[var(--border)]'}`}>剪映草稿库</button>
                    <button type="button" disabled={Boolean(working)} aria-pressed={batchDestination === 'folder'} onClick={() => setBatchDestination('folder')} className={`rounded-lg border px-3 py-2 text-[13px] transition hover:bg-[var(--bg-hover)] active:scale-95 disabled:opacity-40 ${batchDestination === 'folder' ? 'border-[var(--accent)] text-[var(--accent)]' : 'border-[var(--border)]'}`}>指定文件夹</button>
                  </div>
                  {!jianyingFolder && defaultFolder && <p className="mt-2 text-[12px] text-[var(--text-muted)]">未检测到剪映草稿位置，可先保存到指定文件夹</p>}
                </Field>
                <Field label="草稿命名预览">
                  <p className="mb-2 text-[12px] text-[var(--text-muted)]">{batchMode === 'combined' ? '下方输入合并工程名称。只包含已勾选的方案。' : '下方输入统一名称，自动加方案编号。只导出已勾选的方案。'}</p>
                  <ul className="space-y-1 text-[13px] text-[var(--text)]">
                    {batchMode === 'combined' ? <li>{exportName.trim() || batch.title}</li> : batch.ordinals.slice(0, 5).map(number => <li key={number}>{exportName.trim() || batch.title}_方案{String(number).padStart(3, '0')}</li>)}
                  </ul>
                  {batchMode === 'separate' && batch.ordinals.length > 5 && <p className="mt-2 text-[12px] text-[var(--text-muted)]">其余 {batch.ordinals.length - 5} 份按对应方案编号命名</p>}
                  <p className="mt-2 text-[11px] text-[var(--text-faint)]">特殊字符沿用原导出的文件命名规则整理</p>
                </Field>
                <Field label="保存位置">
                  <p className="break-all text-[12px] text-[var(--text)]">{folder || '正在读取保存位置…'}</p>
                  <p className="mt-2 text-[12px] leading-relaxed text-[var(--text-muted)]">{batchDestination === 'jianying' ? '沿用普通导出的剪映草稿位置，工程直接写入草稿库。素材也保存在该草稿库中，不依赖试用工程。' : '在此目录内新建本批文件夹，完成后可点击「打开文件夹」。此方式不会直接出现在剪映首页；请保留本批完整目录和共用素材。'}</p>
                </Field>
                <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">使用每条对应的个人草稿；未编辑过的使用公共方案。确认导出时固定版本，后续切换或修改不会改变本批内容。</p>
              </> : <>
              {dest === 'video' && (
                <>
                  <Field label={t('exportCenter.codec')}>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {VIDEO_CODECS.map((c) => {
                        const unavailable = !codecAvailable(c, can);
                        return (
                          <OptionCard
                            key={c}
                            on={videoCodec === c}
                            disabled={unavailable}
                            title={codecName(c)}
                            desc={unavailable ? t('exportCenter.notOnThisComputer') : t(`exportCenter.codecHint.${c}`)}
                            onClick={() => patch('video', { codec: c })}
                          />
                        );
                      })}
                    </div>
                  </Field>
                  <FrameField
                    value={s.video.frame}
                    fill={s.video.fill}
                    current={props.frame}
                    stage={stage}
                    onChange={(frame) => patch('video', { frame })}
                    onFill={(fill) => patch('video', { fill })}
                    t={t}
                  />
                  <Field label={t('exportCenter.resolution')}>
                    <Chips
                      value={s.video.shortEdge}
                      options={SHORT_EDGES.map((p) => {
                        const d = exportFramedDims(stage, resolveFrame(s.video.frame), s.video.fill, p);
                        return { value: p, label: p === 2160 ? '4K' : `${p}p`, sub: `${d.w}×${d.h}` };
                      })}
                      onChange={(shortEdge) => patch('video', { shortEdge })}
                    />
                  </Field>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <Field label={t('exportCenter.fps')}>
                      <FpsSelect
                        label={t('exportCenter.fps')}
                        value={fpsFor(s.video.fps)}
                        rates={FPS_CHOICES}
                        own={{ fps: projectFps, note: t('exportCenter.fpsProject') }}
                        onPick={(fps) => patch('video', { fps: fps === projectFps ? 'source' : fps })}
                      />
                    </Field>
                    {!(videoCodec.startsWith('prores') || videoCodec === 'png') && (
                      <Field label={t('exportCenter.quality')}>
                        <QualityPicker value={s.video.quality} onChange={(quality) => patch('video', { quality })} t={t} />
                      </Field>
                    )}
                  </div>
                  {videoCodec !== 'png' && (
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <Field label={t('exportCenter.audio')}>
                        <Toggle checked={s.video.audio} onChange={(audio) => patch('video', { audio })} label={t('exportCenter.includeAudio')} />
                      </Field>
                      {captions > 0 && (
                        <Field label={t('exportCenter.subtitles')}>
                          <Toggle checked={s.video.burn} onChange={(burn) => patch('video', { burn })} label={t('exportCenter.burnIn')} />
                          <div className="mt-2">
                            <Segmented
                              value={s.video.sidecar}
                              options={[
                                { value: 'none', label: t('exportCenter.noSidecar') },
                                { value: 'srt', label: '+ SRT' },
                                { value: 'vtt', label: '+ VTT' },
                              ]}
                              onChange={(sidecar) => patch('video', { sidecar })}
                            />
                          </div>
                        </Field>
                      )}
                    </div>
                  )}
                </>
              )}

              {dest === 'nle' && (
                <>
                  <Field label={t('exportCenter.nleFor')}>
                    <Segmented
                      value={nleApp}
                      options={[
                        { value: 'draft', label: DRAFT_APP_NAME[draftApp] },
                        { value: 'premiere', label: NLE_APPS.premiere.name },
                        { value: 'resolve', label: NLE_APPS.resolve.name },
                        { value: 'finalcut', label: NLE_APPS.finalcut.name },
                      ]}
                      onChange={(app) => patch('nle', { app })}
                    />
                  </Field>
                  {nleAlphaKind && (
                    <Field label={t('exportCenter.nleAlpha')}>
                      <div className="grid grid-cols-2 gap-2">
                        {NLE_ALPHA[nleAlphaKind].map((c) => {
                          const unavailable = c.startsWith('prores') && !codecAvailable('prores4444', can);
                          return (
                            <OptionCard
                              key={c}
                              on={nleAlpha === c}
                              disabled={unavailable}
                              title={c === 'auto' ? t('exportCenter.nleAlphaAuto') : NLE_ALPHA_NAME[c]}
                              desc={unavailable ? t('exportCenter.notOnThisComputer') : t(`exportCenter.nleAlphaHint.${c}`)}
                              onClick={() => patch('nle', nleAlphaKind === 'draft' ? { alphaDraft: c } : { alphaXml: c })}
                            />
                          );
                        })}
                      </div>
                    </Field>
                  )}
                  <Field label={t('exportCenter.fps')}>
                    <FpsSelect
                      label={t('exportCenter.fps')}
                      value={s.nle.fps === 'source' ? (nleSourceFps ?? 30) : s.nle.fps}
                      rates={NLE_FPS}
                      own={nleSourceFps ? { fps: nleSourceFps, note: t('exportCenter.fpsSource') } : null}
                      onPick={(fps) => patch('nle', { fps: fps === nleSourceFps ? 'source' : fps })}
                    />
                  </Field>
                  <Field label={t('exportCenter.nleAudio')}>
                    <Segmented
                      value={s.nle.audio}
                      options={[
                        { value: 'clips', label: t('exportCenter.nleAudioClips') },
                        { value: 'stems', label: t('exportCenter.nleAudioStems') },
                      ]}
                      onChange={(audio) => patch('nle', { audio })}
                    />
                  </Field>
                  {captions > 0 && (
                    <Toggle checked={s.nle.subtitles} onChange={(subtitles) => patch('nle', { subtitles })} label={t(nleApp === 'draft' || nleApp === 'finalcut' ? 'exportCenter.nleSubs' : 'exportCenter.nleSrt')} />
                  )}
                  <Hint>{tApp(nleApp === 'draft'
                    ? draftHere ? 'exportCenter.nleHintDraft' : 'exportCenter.nleHintDraftNone'
                    : NLE_APPS[nleApp].hint)}</Hint>
                </>
              )}

              {/* range: video exports can take a selected range */}
              {dest === 'video' && totalMs > 0 && (
                <Field label={t('exportCenter.range')}>
                  <Segmented
                    value={range.on ? 'part' : 'all'}
                    options={[
                      { value: 'all', label: `${t('exportCenter.rangeAll')} · ${formatFilmTime(totalMs)}` },
                      { value: 'part', label: t('exportCenter.rangePart') },
                    ]}
                    onChange={(v) => setRange((r) => ({ ...r, on: v === 'part' }))}
                  />
                  {range.on && (
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-[var(--text-muted)]">
                      <div className="flex w-[220px] min-w-0">
                        <MenuSelect
                          label={t('exportCenter.rangeFrom')}
                          size="md"
                          value={String(range.from)}
                          groups={[{ choices: boundaries.starts.map((m) => ({ value: String(m.ms), label: [formatFilmTime(m.ms), m.title].filter(Boolean).join(' · ') })) }]}
                          onPick={(v) => {
                            const from = Number(v);
                            setRange((r) => ({ ...r, from, to: r.to > from ? r.to : (boundaries.ends.find((m) => m.ms > from)?.ms ?? totalMs) }));
                          }}
                        />
                      </div>
                      <span>→</span>
                      <div className="flex w-[220px] min-w-0">
                        <MenuSelect
                          label={t('exportCenter.rangeTo')}
                          size="md"
                          value={String(range.to)}
                          groups={[{ choices: boundaries.ends.filter((m) => m.ms > range.from).map((m) => ({ value: String(m.ms), label: [formatFilmTime(m.ms), m.title].filter(Boolean).join(' · ') })) }]}
                          onPick={(v) => setRange((r) => ({ ...r, to: Number(v) }))}
                        />
                      </div>
                      <span className="tabular-nums">{formatFilmTime(rangeMs)}</span>
                    </div>
                  )}
                </Field>
              )}
              </>}
            </div>
          </div>

          {/* bottom: where it goes (a button like the dialog's other pickers: a click picks another folder), what it is
              called, what comes out, and the primary button */}
          <div className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-3 border-t border-[var(--border-soft)] bg-[color-mix(in_srgb,var(--surface-2)_45%,transparent)] px-5 py-3.5">
            <div className="flex min-w-[280px] max-w-[560px] flex-1 items-center gap-2">
              {batch && batchDestination === 'jianying' ? (
                <span title={folder} className="flex h-10 min-w-0 items-center gap-2 rounded-lg border border-[var(--border)] px-3 text-[13px] text-[var(--text-muted)]"><Clapperboard size={15} className="shrink-0" />剪映草稿库</span>
              ) : toDrafts ? (
                <span className="flex h-10 min-w-0 items-center gap-2 rounded-lg border border-[var(--border)] px-3 text-[13px] text-[var(--text-muted)]">
                  <Clapperboard size={15} className="shrink-0" />
                  <span className="truncate">{tApp('exportCenter.nleDraftTitle')}</span>
                </span>
              ) : folderDraft != null ? (
                <input
                  autoFocus
                  value={folderDraft}
                  spellCheck={false}
                  aria-label={t('exportCenter.saveTo')}
                  onChange={(e) => setFolderDraft(e.target.value)}
                  onFocus={(e) => e.currentTarget.select()}
                  onBlur={commitFolder}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') { e.preventDefault(); commitFolder(); }
                    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setFolderDraft(null); }
                  }}
                  className="h-10 min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 font-mono text-[12px] text-[var(--text)] outline-none focus:border-[var(--text-faint)]"
                />
              ) : (
                <button
                  type="button"
                  onClick={() => void changeFolder()}
                  disabled={picking}
                  title={folder}
                  aria-label={`${t('exportCenter.saveTo')}: ${folder || '—'}. ${t('exportCenter.change')}`}
                  className="flex h-10 min-w-0 max-w-[45%] shrink-0 items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--fill-tsp)] pl-3 pr-2.5 text-[13px] text-[var(--text)] outline-none transition hover:border-[var(--text-faint)] hover:bg-[var(--bg-hover)] focus-visible:border-[var(--accent)] disabled:opacity-60"
                >
                  {picking ? <Loader2 size={15} className="shrink-0 animate-spin text-[var(--text-muted)]" /> : <FolderOpen size={15} className="shrink-0 text-[var(--text-muted)]" />}
                  <span className="min-w-0 truncate">{folderName(folder) || '—'}</span>
                  <ChevronDown size={12} aria-hidden className="shrink-0 text-[var(--text-faint)]" />
                </button>
              )}
              {/* what the files are called: the project's own name unless typed over (a draft is named by its app) */}
              {!toDrafts && folderDraft == null && (
                <input
                  value={exportName}
                  maxLength={batch ? 60 : undefined}
                  spellCheck={false}
                  placeholder={props.title}
                  aria-label={t('exportCenter.fileName')}
                  title={t('exportCenter.fileName')}
                  onChange={(e) => { setExportName(e.target.value); setNameTyped(true); }}
                  onFocus={(e) => e.currentTarget.select()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing && !disabled) { e.preventDefault(); void queue(requests); }
                  }}
                  className="h-10 min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 text-[13px] text-[var(--text)] outline-none transition focus:border-[var(--text-faint)]"
                />
              )}
            </div>
            <div className="ml-auto flex min-w-0 items-center gap-4">
              <div className="min-w-0 text-right text-[12px] leading-snug">
                {result ? (
                  <span className={result.ok ? 'text-[var(--ok)]' : 'text-[var(--err)]'}>{result.text}</span>
                ) : emptyReason ? (
                  <span data-export-reason="" className={missingReason ? 'text-[var(--warn)]' : 'text-[var(--text-faint)]'}>{emptyReason}</span>
                ) : (
                  <>
                    {batch ? <span className="block text-[var(--text-muted)]">{batchMode === 'combined' ? `1 个工程 · ${batch.ordinals.length} 条方案` : `${batch.ordinals.length} 份独立草稿`}</span> : (
                      <span className="block text-[var(--text-muted)] tabular-nums">
                        {t('exportCenter.summary').replace('{n}', String(fileCount)).replace('{dur}', formatFilmTime(outMs))}
                      </span>
                    )}
                    {!batch && estText ? <span className="block text-[11px] text-[var(--text-faint)] tabular-nums">{`${t('exportCenter.approx')} ${estText}`}</span> : null}
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={() => void queue(requests)}
                disabled={disabled}
                className="flex h-10 shrink-0 items-center gap-2 rounded-xl bg-[var(--text)] px-6 text-[13.5px] font-medium text-[var(--bg)] transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {working ? <Loader2 size={14} className="animate-spin" /> : null}
                {primaryLabel}
              </button>
            </div>
          </div>
        </div>
      </div>
      {duplicateConfirmOpen && batch?.exportedPlans?.length ? (() => {
        const exportedIdSet = new Set(batch.exportedPlans.map(item => item.planId));
        const unexportedIds = (batch.selectedPlanIds ?? []).filter(id => !exportedIdSet.has(id));
        const formatAt = (iso: string) => {
          const d = new Date(iso);
          if (Number.isNaN(d.getTime())) return '';
          const pad = (n: number) => String(n).padStart(2, '0');
          return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
        };
        return (
          <div className="fixed inset-0 z-[10060] flex items-center justify-center bg-black/55 p-4" onClick={() => setDuplicateConfirmOpen(false)}>
            <div role="dialog" aria-modal="true" aria-label="已导出方案提醒" className="w-full max-w-md rounded-xl border border-[var(--border)] bg-[var(--dock-pane,var(--surface))] p-4 text-[12px] text-[var(--text)] shadow-2xl" onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between gap-2 pb-2">
                <h2 className="text-[14px] font-semibold">部分所选方案已有导出记录</h2>
                <button type="button" aria-label="关闭" onClick={() => setDuplicateConfirmOpen(false)} className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"><X size={15} /></button>
              </div>
              <p className="text-[var(--text-muted)]">以下方案之前已由团队成员导出，避免重复导出可选择跳过：</p>
              <ul className="mt-2 max-h-40 space-y-1.5 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5 text-[11.5px]">
                {batch.exportedPlans.slice(0, 6).map(item => (
                  <li key={item.planId} className="flex items-center justify-between gap-2">
                    <span className="font-medium">方案 {String(item.ordinal).padStart(3, '0')}</span>
                    <span className="min-w-0 truncate text-[var(--text-muted)]">
                      {item.summary.latest.exporterName}（{formatAt(item.summary.latest.exportedAt)}）{item.summary.count > 1 ? ` · 共${item.summary.count}次` : ''}
                    </span>
                  </li>
                ))}
                {batch.exportedPlans.length > 6 && <li className="text-[var(--text-muted)]">其余 {batch.exportedPlans.length - 6} 条也有导出记录</li>}
              </ul>
              <div className="mt-4 flex flex-col gap-2">
                {unexportedIds.length > 0 && (
                  <button type="button" disabled={Boolean(working)} onClick={() => void executeBatchExport(unexportedIds)} className="inline-flex h-8 w-full items-center justify-center rounded-lg bg-[var(--accent)] px-3 text-[12px] font-medium text-[var(--accent-text,#fff)] hover:brightness-110 disabled:opacity-60">
                    跳过已导出项，仅导出未导出方案（{unexportedIds.length} 条）
                  </button>
                )}
                <button type="button" disabled={Boolean(working)} onClick={() => void executeBatchExport()} className="inline-flex h-8 w-full items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 text-[12px] font-medium hover:bg-[var(--bg-hover)] disabled:opacity-60">
                  仍全部重新导出
                </button>
                <button type="button" onClick={() => setDuplicateConfirmOpen(false)} className="inline-flex h-8 w-full items-center justify-center rounded-lg border border-[var(--border)] px-3 text-[12px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)]">
                  取消
                </button>
              </div>
            </div>
          </div>
        );
      })() : null}
    </div>,
    document.body,
  );
}

/* ── small parts ────────────────────────────────────────────────────────── */

/** A folder's own name, the last part of its path (the whole path is the button's tooltip). */
function folderName(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-[11.5px] font-medium uppercase tracking-wide text-[var(--text-faint)]">{label}</span>
      {children}
    </div>
  );
}

function Hint({ children }: { children: React.ReactNode }) {
  return <p className="text-[11.5px] leading-relaxed text-[var(--text-faint)]">{children}</p>;
}

function OptionCard({ on, disabled, title, desc, onClick }: {
  on: boolean; disabled?: boolean; title: string; desc: string; onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={`flex flex-col items-start gap-0.5 rounded-xl border px-3 py-2.5 text-left transition disabled:cursor-not-allowed disabled:opacity-45 ${
        on ? 'border-[var(--text)] bg-[var(--bg-hover)]' : 'border-[var(--border)] hover:border-[var(--text-faint)]'
      }`}
    >
      <span className="text-[12.5px] font-medium text-[var(--text)]">{title}</span>
      <span className="text-[11px] leading-snug text-[var(--text-faint)]">{desc}</span>
    </button>
  );
}

/**
 * A frame rate, from an editor's list: the film's own (or its footage's) is in it whatever it is, said beside its
 * number ("30 fps · project").
 */
function FpsSelect({ label, value, rates, own, onPick }: {
  label: string;
  value: number;
  rates: readonly number[];
  own: { fps: number; note: string } | null;
  onPick: (fps: number) => void;
}) {
  const all = [...new Set([...rates, ...(own ? [own.fps] : [])])].sort((a, b) => a - b);
  const name = (f: number) => `${f} fps${own && f === own.fps ? ` · ${own.note}` : ''}`;
  return (
    <MenuSelect
      size="md"
      label={label}
      value={String(value)}
      groups={[{ choices: all.map((f) => ({ value: String(f), label: name(f) })) }]}
      onPick={(v) => onPick(Number(v))}
    />
  );
}

function Chips<V extends string | number>({ value, options, onChange }: {
  value: V;
  options: readonly { value: V; label: string; sub?: string }[];
  onChange: (v: V) => void;
}) {
  return (
    <div className="flex flex-wrap items-start gap-1.5">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={String(o.value)}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(o.value)}
            className={`flex min-w-[56px] flex-col items-center rounded-lg border px-2.5 py-1.5 transition ${
              on ? 'border-[var(--text)] bg-[var(--bg-hover)] text-[var(--text)]' : 'border-[var(--border)] text-[var(--text-muted)] hover:border-[var(--text-faint)]'
            }`}
          >
            <span className="text-[12.5px] font-medium tabular-nums">{o.label}</span>
            {o.sub ? <span className="text-[10px] tabular-nums text-[var(--text-faint)]">{o.sub}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

function Segmented<V extends string>({ value, options, onChange }: {
  value: V;
  options: readonly { value: V; label: string }[];
  onChange: (v: V) => void;
}) {
  return (
    /* a capsule in a capsule: the same even gap all round, so their curves run side by side */
    <div className="inline-flex max-w-full self-start overflow-x-auto rounded-full border border-[var(--border)] bg-[var(--bg)] p-[3px]">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={`shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-[12px] font-medium transition ${
            o.value === value ? 'bg-[var(--surface-3,var(--bg-hover))] text-[var(--text)] shadow-[var(--shadow-sm)]' : 'text-[var(--text-muted)] hover:text-[var(--text)]'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * A switch and its words: lit when on, quieter when off, faint when it can't be had.
 */
function Toggle({ checked, onChange, label }: {
  checked: boolean; onChange: (v: boolean) => void; label: string;
}) {
  const tone = checked ? 'text-[var(--text)]' : 'text-[var(--text-muted)]';
  return (
    <label className={`flex select-none items-center gap-2.5 text-[12.5px] ${tone} cursor-pointer`}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative h-[18px] w-[30px] shrink-0 rounded-full transition ${checked ? 'bg-[var(--text)]' : 'bg-[var(--border-strong,var(--border))]'}`}
      >
        <span className={`absolute top-[2px] h-[14px] w-[14px] rounded-full bg-[var(--bg)] transition-[left] ${checked ? 'left-[14px]' : 'left-[2px]'}`} />
      </button>
      {label}
    </label>
  );
}

function QualityPicker({ value, onChange, t }: { value: ExportQuality; onChange: (q: ExportQuality) => void; t: (k: string) => string }) {
  return (
    <Segmented
      value={value}
      options={[
        { value: 'standard', label: t('exportCenter.qStandard') },
        { value: 'high', label: t('exportCenter.qHigh') },
        { value: 'master', label: t('exportCenter.qMaster') },
      ]}
      onChange={onChange}
    />
  );
}

/** A small glyph: the frame's shape, and inside it the film as it lands. */
function AspectGlyph({ frame, stage, fill = 'contain' }: { frame: FilmFrameId; stage: { w: number; h: number }; fill?: FilmFrameFill }) {
  const box = filmFrameBox(stage, frame, fill);
  const k = 14 / Math.max(box.w, box.h);
  const w = Math.max(6, box.w * k);
  const h = Math.max(6, box.h * k);
  return (
    <span className="relative inline-block shrink-0 overflow-hidden rounded-[2px] border border-[var(--text-faint)]" style={{ width: w, height: h }}>
      <span
        className="absolute bg-[var(--text-muted)] opacity-50"
        style={{
          left: box.inner.left * k,
          top: box.inner.top * k,
          width: box.inner.w * k,
          height: box.inner.h * k,
        }}
      />
    </span>
  );
}

function FrameField({ value, fill, current, stage, onChange, onFill, t }: {
  value: FrameChoice;
  fill: FilmFrameFill;
  current: FilmFrameId;
  stage: { w: number; h: number };
  onChange: (f: FrameChoice) => void;
  onFill: (f: FilmFrameFill) => void;
  t: (k: string) => string;
}) {
  const resolved = value === 'current' ? current : value;
  const differs = resolved !== 'native' && Math.abs(filmFrameRatio(resolved, stage) - stage.w / Math.max(1, stage.h)) > 0.01;
  return (
    <Field label={t('exportCenter.frame')}>
      <div className="flex flex-wrap gap-1.5">
        {[...FILM_FRAME_IDS, ...(FILM_FRAME_IDS.includes(resolved) ? [] : [resolved])].map((f) => {
          const on = resolved === f;
          return (
            <button
              key={f}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(f === current ? 'current' : f)}
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium transition ${
                on ? 'border-[var(--text)] bg-[var(--bg-hover)] text-[var(--text)]' : 'border-[var(--border)] text-[var(--text-muted)] hover:border-[var(--text-faint)]'
              }`}
            >
              <AspectGlyph frame={f} stage={stage} fill={fill} />
              {f === 'native' ? t('exportCenter.frameNative') : f}
            </button>
          );
        })}
        <CustomFrame chip value={resolved} onPick={(f) => onChange(f === current ? 'current' : f)} />
      </div>
      {differs && (
        <Segmented
          value={fill}
          options={[
            { value: 'contain', label: t('exportCenter.fillContain') },
            { value: 'cover', label: t('exportCenter.fillCover') },
          ]}
          onChange={onFill}
        />
      )}
    </Field>
  );
}
