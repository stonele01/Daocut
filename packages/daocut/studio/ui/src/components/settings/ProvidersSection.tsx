/**
 * Settings → Providers: the services `daocut get` gets voices, music, sound effects, transcripts, images, video and
 * web searches from. The recommended ones first (lib/providers RECOMMENDED_PROVIDERS), the rest under More, folded
 * until opened (open from the start when one of them is connected).
 *
 * ElevenLabs, OpenAI, Google, Microsoft Azure, fal.ai, Groq, Pexels, Pixabay, Brave Search and Tavily connect with the person's
 * own key, which pays that service directly when it charges (a key in the environment shows as such and stays there).
 * Which of them makes each kind of media, and with which model, is Settings → Services, with the person's own custom
 * services (CustomServices).
 */
import React from 'react';
import { ChevronRight, ExternalLink, Plus } from 'lucide-react';
import { useT } from '@/i18n';
import { AZURE_SERVICES, azureKey, providerGroups, useProviders, type DoubaoAsrOptions, type OwnProvider, type ProviderVerb, type ProvidersHook } from '@/lib/providers';
import { customProblem } from './CustomServices';
import { ProviderMark } from './ProviderMark';
import { SettingsButton, SettingsField, SettingsGroup, SettingsInset, SettingsItem, SettingsPage, SettingsSegmented, SettingsStatus, SettingsSwitch, settingsError, settingsLink } from './ui';

/** What a provider can make, in the order Models lists it (listing voices goes without saying with voice-over). */
const ABILITY_ORDER: ProviderVerb[] = ['tts', 'music', 'sfx', 'asr', 'image', 'image-search', 'video', 'translate', 'web-search'];


export function ProvidersSection() {
  const t = useT();
  const providers = useProviders();
  const rows = providers.state?.providers ?? [];
  const groups = providerGroups(rows);
  /* folded until opened; a refused key under More opens it, so its reason shows */
  const [moreOpen, setMoreOpen] = React.useState<boolean | null>(null);
  const showMore = moreOpen ?? (groups.open || groups.more.some((p) => p.id === providers.problemFor));

  return (
    <SettingsPage note={t('settings.providers.desc')}>
      <SettingsGroup title={t('settings.providers.groupRecommended')} footnote={t('settings.providers.keyNote')}>
        {groups.recommended.map((provider) => <KeyRow key={provider.id} provider={provider} hook={providers} />)}
      </SettingsGroup>
      {groups.more.length ? (
        <SettingsGroup title={(
          <button type="button" aria-expanded={showMore} onClick={() => setMoreOpen(!showMore)}
            className="-ml-1 inline-flex items-center gap-1 rounded-md px-1 transition hover:text-[var(--text)]">
            <ChevronRight size={14} className={`transition-transform ${showMore ? 'rotate-90' : ''}`} aria-hidden />
            {t('settings.providers.groupMore')}
            <span className="text-[var(--text-faint)]">{groups.more.length}</span>
          </button>
        )}>
          {showMore ? groups.more.map((provider) => <KeyRow key={provider.id} provider={provider} hook={providers} />) : null}
        </SettingsGroup>
      ) : null}
      {/* a key that was refused says why under its own field (KeyRow), not down here past the list; a custom service's
          under its form (Settings → Services) */}
      {providers.problem && !rows.some((p) => p.id === providers.problemFor) && !customProblem(providers) ? <p className={settingsError}>{providers.problem}</p> : null}
    </SettingsPage>
  );
}

/** A provider in the list: its mark, its name (and what is next to it), a line about it, and what can be done. */
function Row({ id, name, badge, children, action, below }: {
  id: string;
  name: string;
  badge?: React.ReactNode;
  children: React.ReactNode;
  action: React.ReactNode;
  below?: React.ReactNode;
}) {
  return (
    <SettingsItem mark={<ProviderMark id={id} size={17} />} title={name} badge={badge} description={children} control={action}>
      {below}
    </SettingsItem>
  );
}

/** Shown beside a connected provider's name, with whatever tells which connection it is (a key's last four). */
function Connected({ children }: { children?: React.ReactNode }) {
  const t = useT();
  return <SettingsStatus>{t('settings.providers.connected')}{children}</SettingsStatus>;
}

/** What a provider makes, as a phrase: "Voice-over, music, sound effects and transcription". */
function abilityPhrase(verbs: readonly ProviderVerb[], t: (key: string) => string) {
  const words = verbs.map((v, i) => (i ? t(`settings.providers.verbs.${v}`).toLowerCase() : t(`settings.providers.verbs.${v}`)));
  return words.length > 1 ? `${words.slice(0, -1).join(', ')} ${t('settings.providers.and')} ${words.at(-1)}` : words[0] ?? '';
}

/** Compact collapsible Doubao ASR 2.0 options (standard 2.0 default / flash fallback, emotion/speaker/volume/rate detection, hotwords). */
function DoubaoAsrOptionsPanel({ hook }: { hook: ProvidersHook }) {
  const opts = hook.state?.asrOptions;
  const [open, setOpen] = React.useState(false);
  const initialMode: 'flash' | 'standard' = opts?.doubaoMode === 'flash' ? 'flash' : 'standard';
  const [mode, setMode] = React.useState<'flash' | 'standard'>(initialMode);
  const [resourceId, setResourceId] = React.useState(opts?.doubaoResourceId ?? '');
  const [enableEmotion, setEnableEmotion] = React.useState(
    typeof opts?.doubaoEnableEmotion === 'boolean' ? opts.doubaoEnableEmotion : initialMode === 'standard',
  );
  const [hotwords, setHotwords] = React.useState(opts?.doubaoHotwords ?? '');
  const [savedTip, setSavedTip] = React.useState(false);

  React.useEffect(() => {
    if (!opts) return;
    const nextMode: 'flash' | 'standard' = opts.doubaoMode === 'flash' ? 'flash' : 'standard';
    setMode(nextMode);
    setResourceId(opts.doubaoResourceId ?? '');
    setEnableEmotion(typeof opts.doubaoEnableEmotion === 'boolean' ? opts.doubaoEnableEmotion : nextMode === 'standard');
    setHotwords(opts.doubaoHotwords ?? '');
  }, [opts]);

  const busy = hook.busy === 'doubao-options';
  const defaultId = mode === 'standard' ? 'volc.seedasr.auc' : 'volc.bigasr.auc_turbo';

  const onModeChange = (next: 'flash' | 'standard') => {
    setMode(next);
    if (next === 'standard' && (!resourceId || resourceId === 'volc.bigasr.auc_turbo')) setResourceId('volc.seedasr.auc');
    if (next === 'flash' && (!resourceId || resourceId === 'volc.seedasr.auc')) setResourceId('volc.bigasr.auc_turbo');
  };

  const saveOptions = async () => {
    const payload: DoubaoAsrOptions = {
      doubaoMode: mode,
      doubaoResourceId: resourceId.trim(),
      doubaoEnableEmotion: enableEmotion,
      doubaoHotwords: hotwords.trim(),
    };
    const ok = await hook.saveDoubaoOptions(payload);
    if (ok) {
      setSavedTip(true);
      window.setTimeout(() => setSavedTip(false), 2000);
    }
  };

  return (
    <div className="pl-[34px]">
      <button type="button" onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 text-[13px] text-[var(--text-muted)] transition hover:text-[var(--text)]">
        <ChevronRight size={13} className={`transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden />
        <span>豆包 2.0 高级识别选项（{mode === 'standard' ? '标准版 2.0' : '极速版'}）</span>
      </button>
      {open ? (
        <div className="mt-2">
          <SettingsInset>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[13.5px] font-medium text-[var(--text)]">服务模式</span>
            <SettingsSegmented
              label="豆包服务模式"
              value={mode}
              options={[
                { value: 'standard', label: '标准版 2.0（默认）' },
                { value: 'flash', label: '极速版' },
              ]}
              onChange={onModeChange}
            />
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-[13px] text-[var(--text-muted)]">资源 ID（可选）</span>
            <SettingsField
              value={resourceId}
              onChange={(e) => setResourceId(e.target.value)}
              placeholder={defaultId}
              aria-label="豆包资源 ID"
              className="font-mono text-[13px] placeholder:font-sans"
            />
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[13.5px] text-[var(--text)]">声纹分离与情绪/语速/音量增强</div>
              <div className="text-[12.5px] text-[var(--text-faint)]">标准版 2.0 默认开启主助播分离、emotion/events、语速与音量</div>
            </div>
            <SettingsSwitch checked={enableEmotion} onChange={setEnableEmotion} label="启用声纹分离与情绪/语速/音量增强" />
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-[13px] text-[var(--text-muted)]">上下文热词（逗号或换行分隔）</span>
            <textarea
              rows={2}
              value={hotwords}
              maxLength={2000}
              onChange={(e) => setHotwords(e.target.value)}
              placeholder="例如：积雪草, 重组Ⅲ型胶原蛋白, 江南印象, 29块9"
              aria-label="豆包上下文热词"
              className="w-full rounded-[8px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--text)] outline-none focus:border-[var(--accent)]"
            />
          </div>
          {hook.problem && hook.problemFor === 'doubao-options' ? <p className={settingsError} role="alert">{hook.problem}</p> : null}
          <div className="flex items-center justify-end gap-2">
            {savedTip ? <span className="text-[12.5px] text-[var(--ok)]">已保存</span> : null}
            <SettingsButton variant="primary" disabled={busy} onClick={() => void saveOptions()}>
              {busy ? '保存中…' : '保存选项'}
            </SettingsButton>
          </div>
          </SettingsInset>
        </div>
      ) : null}
    </div>
  );
}

/** A service paid with the person's own key: connected by pasting one (kept here, or read from the environment). */
function KeyRow({ provider, hook }: { provider: OwnProvider; hook: ProvidersHook }) {
  const t = useT();
  const [adding, setAdding] = React.useState(false);
  const [draft, setDraft] = React.useState('');
  /* Microsoft Azure: each service its own region and key (AZURE_SERVICES), kept as `<region>:<key>` */
  const azure = provider.id === 'azure';
  const [region, setRegion] = React.useState('');
  const saving = hook.busy === provider.id;
  const key = azure ? azureKey(region, draft) : draft.trim() ? draft : null;

  const close = () => { setAdding(false); setDraft(''); setRegion(''); };
  const save = async () => {
    if (!key || saving) return;
    if (await hook.saveKey(provider.id, key)) close();
  };
  const pasteLabel = azure ? t('settings.providers.key') : t('settings.providers.pasteKey').replaceAll('{name}', provider.name);

  return (
    <Row
      id={provider.id}
      name={provider.name}
      badge={provider.source ? (
        <Connected>
          <span className="font-mono tabular-nums text-[var(--text-faint)]" aria-label={t('settings.providers.keyEnding').replaceAll('{last4}', provider.last4 ?? '')}>
            •••• {provider.last4}
          </span>
        </Connected>
      ) : null}
      action={provider.source ? (
        <SettingsButton variant="quiet" disabled={saving} onClick={() => void hook.removeKey(provider.id)}>{t('settings.providers.disconnect')}</SettingsButton>
      ) : adding ? null : (
        <SettingsButton onClick={() => setAdding(true)}>
          <Plus size={15} strokeWidth={2} />{t('settings.providers.connect')}
        </SettingsButton>
      )}
      below={adding && !provider.source ? (
        <form className="pl-[34px]" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <SettingsInset>
            {azure ? (
              <div className="flex flex-col gap-0.5">
                <span className="text-[14px] font-medium text-[var(--text)]">{AZURE_SERVICES[0]!.name}</span>
                <span className="text-[13px] text-[var(--text-faint)]">{t('settings.providers.azureNote')}</span>
              </div>
            ) : null}
            <div className="flex items-center gap-2">
              {azure ? (
                <div className="w-[160px] shrink-0">
                  <SettingsField
                    autoFocus
                    autoComplete="off"
                    spellCheck={false}
                    value={region}
                    onChange={(e) => setRegion(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } }}
                    placeholder={t('settings.providers.region')}
                    aria-label={t('settings.providers.region')}
                    className="font-mono placeholder:font-sans"
                  />
                </div>
              ) : null}
              <SettingsField
                type="password"
                autoFocus={!azure}
                autoComplete="off"
                spellCheck={false}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } }}
                placeholder={pasteLabel}
                aria-label={pasteLabel}
                className="flex-1 font-mono placeholder:font-sans"
              />
              <SettingsButton variant="quiet" onClick={close}>{t('settings.providers.cancel')}</SettingsButton>
              <SettingsButton type="submit" variant="primary" disabled={!key || saving}>{t('settings.providers.save')}</SettingsButton>
            </div>
            {hook.problem && hook.problemFor === provider.id ? <p className={settingsError} role="alert">{hook.problem}</p> : null}
            {/* the environment has a key for it: connect with that one, nothing to paste */}
            {provider.envKey ? (
              <button type="button" disabled={saving} onClick={() => void hook.useEnvKey(provider.id).then((ok) => { if (ok) close(); })} className={`${settingsLink} self-start text-[14.5px]`}>
                {t('settings.providers.useEnv').replaceAll('{env}', provider.env)}
              </button>
            ) : null}
            <a href={provider.keysUrl} target="_blank" rel="noreferrer" className={`${settingsLink} text-[14.5px]`}>
              {t('settings.providers.getKey').replaceAll('{name}', provider.name)}<ExternalLink size={12} />
            </a>
          </SettingsInset>
        </form>
      ) : provider.id === 'doubao' && provider.source ? (
        <DoubaoAsrOptionsPanel hook={hook} />
      ) : null}
    >
      {abilityPhrase(ABILITY_ORDER.filter((v) => provider.verbs.includes(v)), t)}
    </Row>
  );
}
