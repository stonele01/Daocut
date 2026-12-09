/** Compact line-based transcript encoding and backward-compatible window policies for Step 01 discovery. */

export const LEGACY_DISCOVERY_MAX_BYTES = 24000;
export const DEFAULT_DISCOVERY_MAX_BYTES = 120000;
export const DEFAULT_DISCOVERY_CONTEXT_CUES = 3;
export const DISCOVERY_KNOWN_PRODUCT_BYTES = 8000;
export const LEGACY_DISCOVERY_CUE_ENCODING = 'json-cues-v1';
export const DISCOVERY_CUE_ENCODING = 'compact-lines-v1';

/** Validate Step 01 cue encoding identifier. */
export function normalizeDiscoveryCueEncoding(cueEncoding = DISCOVERY_CUE_ENCODING) {
  if (![DISCOVERY_CUE_ENCODING, LEGACY_DISCOVERY_CUE_ENCODING].includes(cueEncoding)) {
    throw new Error('无效字幕编码格式');
  }
  return cueEncoding;
}

/** Sanitize cue text to a single line and format as `[index] text`. */
export function formatCompactDiscoveryCue(cue) {
  const cleanText = String(cue?.text ?? '').replace(/[\r\n]+/gu, ' ').trim();
  return `[${cue.index}] ${cleanText}`;
}

/** Compute deterministic UTF-8 byte budget per cue under the selected encoding. */
export function discoveryCueByteSize(cue, cueEncoding = DISCOVERY_CUE_ENCODING) {
  if (normalizeDiscoveryCueEncoding(cueEncoding) === LEGACY_DISCOVERY_CUE_ENCODING) {
    return Buffer.byteLength(JSON.stringify(cue), 'utf8') + 1;
  }
  // JSON.stringify(line) includes the 2 quote bytes, matching the 2-byte `\\n` joiner in JSON payloads.
  return Buffer.byteLength(JSON.stringify(formatCompactDiscoveryCue(cue)), 'utf8');
}

/** Serialize one Step 01 discovery window request payload. */
export function buildDiscoveryRequestInput({
  sourceId,
  durationMs,
  window,
  knownProducts,
  previousWindowTrailingProduct,
  cueEncoding = DISCOVERY_CUE_ENCODING,
}) {
  const encoding = normalizeDiscoveryCueEncoding(cueEncoding);
  const body = {
    sourceId,
    durationMs,
    coreFirst: window.coreFirst,
    coreLast: window.coreLast,
    ...(encoding === LEGACY_DISCOVERY_CUE_ENCODING
      ? { cues: window.cues }
      : { transcript: window.cues.map(formatCompactDiscoveryCue).join('\n') }),
    knownProducts,
    ...(previousWindowTrailingProduct ? { previousWindowTrailingProduct } : {}),
  };
  return JSON.stringify(body);
}

/** Return the hashable window policy identity, omitting `cueEncoding` for legacy JSON runs. */
export function discoveryWindowPolicyIdentity({
  maxBytes,
  contextCues,
  cueEncoding = DISCOVERY_CUE_ENCODING,
}) {
  const encoding = normalizeDiscoveryCueEncoding(cueEncoding);
  return {
    maxBytes,
    contextCues,
    knownProductBytes: DISCOVERY_KNOWN_PRODUCT_BYTES,
    ...(encoding === LEGACY_DISCOVERY_CUE_ENCODING ? {} : { cueEncoding: encoding }),
  };
}

/** Return shared contract fields without changing the legacy 24 KB schema shape. */
export function discoverySharedContractFields({
  maxBytes,
  contextCues,
  cueEncoding = DISCOVERY_CUE_ENCODING,
}) {
  const encoding = normalizeDiscoveryCueEncoding(cueEncoding);
  return {
    maxBytes,
    contextCues,
    ...(encoding === LEGACY_DISCOVERY_CUE_ENCODING ? {} : { cueEncoding: encoding }),
  };
}

/** Return active policy first, plus legacy 24 KB JSON policy only when using the active defaults. */
export function compatibleDiscoveryWindowPolicies({
  maxBytes,
  contextCues,
  cueEncoding = DISCOVERY_CUE_ENCODING,
}) {
  const encoding = normalizeDiscoveryCueEncoding(cueEncoding);
  const active = { maxBytes, contextCues, cueEncoding: encoding };
  if (
    maxBytes === DEFAULT_DISCOVERY_MAX_BYTES
    && contextCues === DEFAULT_DISCOVERY_CONTEXT_CUES
    && encoding === DISCOVERY_CUE_ENCODING
  ) {
    return [
      active,
      {
        maxBytes: LEGACY_DISCOVERY_MAX_BYTES,
        contextCues: DEFAULT_DISCOVERY_CONTEXT_CUES,
        cueEncoding: LEGACY_DISCOVERY_CUE_ENCODING,
      },
    ];
  }
  return [active];
}
