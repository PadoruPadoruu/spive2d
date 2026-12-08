import { logError, logWarn } from './errorLogger.js';

const STRUCTURAL_TOKENS = new Set([
  'hit', 'area', 'hitarea', 'bounding', 'box', 'boundingbox', 'bb',
  'collider', 'part', 'artmesh', 'drawable', 'attachment', 'slot',
  'bone', 'mesh', 'd', 'ref', 'dref', 'obj', 'layer', 'node', 'id',
]);

const GESTURE_TOKENS = new Set([
  'tap', 'touch', 'flick', 'gesture', 'click', 'poke', 'pat', 'pinch',
  'drag', 'swipe', 'press', 'interact', 'interaction', 'reaction', 'react',
  'motion', 'mtn', 'anim', 'animation', 'act', 'action', 'play', 'on',
]);

const IDLE_TOKENS = new Set(['idle', 'wait', 'stand', 'standing', 'breath', 'breathing']);

const GENERIC_ID_REGEX = /^(?:artmesh|part|boundingbox|hitarea|attachment|slot|bone|mesh|drawable)\d+$/i;

/**
 * Extensible semantic clusters with vertical anatomy ordering hints (0 = top, 1 = bottom).
 * Models can still match ANY dynamically discovered token directly even if it is not listed here.
 */
const SEMANTIC_CLUSTERS = [
  {
    id: 'head',
    label: 'Head',
    verticalHint: 0.16,
    tokens: ['head', 'face', 'hair', 'eye', 'eyes', 'ear', 'ears', 'cheek', 'mouth', 'lip', 'lips', 'nose', 'brow', 'eyebrow', 'forehead', 'chin', 'ahoge', 'horn', 'horns', 'hat', 'crown', 'tou', 'atama'],
  },
  {
    id: 'neck',
    label: 'Neck / Shoulder',
    verticalHint: 0.30,
    tokens: ['neck', 'collar', 'throat', 'shoulder', 'shoulders', 'collarbone'],
  },
  {
    id: 'chest',
    label: 'Chest / Body',
    verticalHint: 0.44,
    tokens: ['chest', 'breast', 'breasts', 'bust', 'oppai', 'opai', 'xiong', 'boob', 'boobs', 'body', 'torso', 'upperbody', 'mune', 'heart'],
  },
  {
    id: 'arm',
    label: 'Arm / Hand',
    verticalHint: 0.50,
    tokens: ['hand', 'hands', 'arm', 'arms', 'wrist', 'finger', 'fingers', 'sleeve', 'palm', 'glove', 'weapon', 'wing', 'wings'],
  },
  {
    id: 'waist',
    label: 'Waist / Belly',
    verticalHint: 0.58,
    tokens: ['waist', 'belly', 'stomach', 'abdomen', 'navel', 'midriff', 'back', 'ribbon', 'belt'],
  },
  {
    id: 'lowerbody',
    label: 'Lower Body',
    verticalHint: 0.76,
    tokens: ['lowerbody', 'downbody', 'hip', 'hips', 'ass', 'butt', 'pelvis', 'crotch', 'thigh', 'thighs', 'skirt', 'tail', 'leg', 'legs', 'knee', 'knees', 'calf'],
  },
  {
    id: 'foot',
    label: 'Foot',
    verticalHint: 0.92,
    tokens: ['foot', 'feet', 'ankle', 'shoe', 'shoes', 'heel', 'sock', 'socks', 'stocking', 'stockings', 'boot', 'boots'],
  },
  {
    id: 'special',
    label: 'Special',
    verticalHint: 0.52,
    tokens: ['special', 'secret', 'love', 'wedding', 'marry', 'kiss', 'hug', 'happy', 'shy', 'angry', 'surprise', 'main', 'home', 'login', 'talk', 'voice', 'complete', 'mail', 'mission'],
  },
];

const TOKEN_TO_CLUSTER = new Map();
for (const cluster of SEMANTIC_CLUSTERS) {
  for (const token of cluster.tokens) {
    TOKEN_TO_CLUSTER.set(token, cluster);
  }
}

export function isGenericUnnamedId(rawName) {
  const compact = String(rawName || '').trim().replace(/[^a-z0-9]/gi, '');
  return !compact || GENERIC_ID_REGEX.test(compact);
}

/**
 * Normalize and tokenize an arbitrary Cubism or Spine identifier/path into structured tokens.
 */
export function parseIdentifier(rawValue, options = {}) {
  const { stripStructural = true, stripGesture = true } = options;
  const raw = String(rawValue ?? '').trim();
  if (!raw) {
    return {
      raw: '',
      baseName: '',
      allTokens: [],
      subjectTokens: [],
      gestureTokens: [],
      canonical: '',
      postfixNumber: null,
      isIdle: false,
    };
  }

  let baseName = raw.split(/[\\/]/).pop() || raw;
  baseName = baseName.replace(/\.motion\d*\.json$/i, '');
  baseName = baseName.replace(/\.(mtn|json|skel|atlas)$/i, '');
  baseName = baseName.replace(/_(kr|en|jp|ja|cn|zh|tw)$/i, '');

  const postfixMatch = baseName.match(/(?:[_-]|\b)(\d+)$/) || baseName.match(/(\d+)$/);
  const postfixNumber = postfixMatch ? postfixMatch[1] : null;

  // Split camelCase, PascalCase, letter-digit boundaries, and punctuation into clean tokens
  const spaced = baseName
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-zA-Z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-zA-Z])/g, '$1 $2')
    .toLowerCase();

  const rawTokens = spaced.split(/[^a-z0-9]+/).filter(Boolean);
  const allTokens = [];
  const gestureTokens = [];
  const subjectTokens = [];

  for (const token of rawTokens) {
    if (!allTokens.includes(token)) allTokens.push(token);
    const isNumber = /^\d+$/.test(token);
    if (GESTURE_TOKENS.has(token)) {
      if (!gestureTokens.includes(token)) gestureTokens.push(token);
      if (stripGesture) continue;
    }
    if (stripStructural && STRUCTURAL_TOKENS.has(token)) {
      continue;
    }
    if (!isNumber && !subjectTokens.includes(token)) {
      subjectTokens.push(token);
    }
  }

  // Reconstruct compound tokens like "lower"+"body" -> "lowerbody" when adjacent
  for (let i = 0; i + 1 < subjectTokens.length; i++) {
    const joined = `${subjectTokens[i]}${subjectTokens[i + 1]}`;
    if (TOKEN_TO_CLUSTER.has(joined) && !subjectTokens.includes(joined)) {
      subjectTokens.push(joined);
    }
  }

  const canonical = subjectTokens.join('') || allTokens.filter((t) => !/^\d+$/.test(t)).join('');
  const isIdle = allTokens.some((t) => IDLE_TOKENS.has(t)) && subjectTokens.every((t) => IDLE_TOKENS.has(t) || t === 'normal' || t === 'default' || t === 'loop' || t === 'main');

  return {
    raw,
    baseName,
    allTokens,
    subjectTokens,
    gestureTokens,
    canonical,
    postfixNumber,
    isIdle,
  };
}

/**
 * Append a new value into an initially-empty discovery list only when it has not been seen yet.
 */
function appendUnique(list, seenSet, key, item) {
  if (!key || seenSet.has(key)) return false;
  seenSet.add(key);
  list.push(item);
  return true;
}

function getSemanticClustersForTokens(tokens) {
  const clusters = [];
  const seen = new Set();
  for (const token of tokens) {
    const cluster = TOKEN_TO_CLUSTER.get(token);
    if (cluster && !seen.has(cluster.id)) {
      seen.add(cluster.id);
      clusters.push(cluster);
    }
  }
  return clusters;
}

function formatZoneLabel(token) {
  const cluster = TOKEN_TO_CLUSTER.get(token);
  if (cluster) return `${cluster.label} zone`;
  const clean = String(token || '').trim();
  if (!clean) return 'Interaction zone';
  return `${clean.charAt(0).toUpperCase()}${clean.slice(1)} zone`;
}

/**
 * Score how well a discovered hit target matches a discovered animation entry.
 */
function scoreMatch(target, animation) {
  if (!target || !animation) return null;
  if (animation.isIdle && !target.explicitMotion) return null;

  // Tier 1: Explicit binding authored in model JSON (e.g. HitAreas[].Motion)
  if (target.explicitMotion) {
    const explicit = parseIdentifier(target.explicitMotion, { stripStructural: false, stripGesture: false });
    const animRawLower = String(animation.name || '').toLowerCase();
    const animGroupLower = String(animation.group || '').toLowerCase();
    const explicitLower = String(target.explicitMotion).toLowerCase();
    if (
      animRawLower === explicitLower ||
      animGroupLower === explicitLower ||
      (explicit.canonical && (explicit.canonical === animation.canonical || explicit.canonical === animation.groupCanonical))
    ) {
      return {
        score: 100,
        matchReason: 'explicit-script-link',
        matchedTokens: [target.explicitMotion],
      };
    }
  }

  const targetSubject = target.subjectTokens;
  const animSubject = animation.subjectTokens;
  const targetCanonical = target.canonical;
  const animNames = [animation.canonical, animation.groupCanonical].filter(Boolean);

  if (!targetCanonical && targetSubject.length === 0) return null;

  // Tier 2: Exact canonical / prefix+number match
  if (targetCanonical) {
    for (const animName of animNames) {
      if (animName === targetCanonical) {
        return { score: 95, matchReason: 'exact-canonical', matchedTokens: [targetCanonical] };
      }
      if (animName.startsWith(targetCanonical) && /^\d+$/.test(animName.slice(targetCanonical.length))) {
        return { score: 90, matchReason: 'canonical-numbered', matchedTokens: [targetCanonical] };
      }
      if (targetCanonical.startsWith(animName) && animName.length >= 4) {
        return { score: 84, matchReason: 'canonical-prefix', matchedTokens: [animName] };
      }
    }
  }

  // Tier 3: Direct dynamically discovered token overlap
  const exactTokenMatches = [];
  for (const token of targetSubject) {
    if (animSubject.includes(token)) {
      exactTokenMatches.push(token);
    }
  }
  if (exactTokenMatches.length > 0) {
    return {
      score: Math.min(88, 76 + exactTokenMatches.length * 4),
      matchReason: 'discovered-token',
      matchedTokens: exactTokenMatches,
    };
  }

  // Tier 3b: Stem / substring overlap for longer discovered tokens (>= 4 chars)
  const stemMatches = [];
  for (const tToken of targetSubject) {
    if (tToken.length < 4) continue;
    for (const aToken of animSubject) {
      if (aToken.length < 4) continue;
      if (aToken.startsWith(tToken) || tToken.startsWith(aToken)) {
        if (!stemMatches.includes(tToken)) stemMatches.push(tToken);
      }
    }
  }
  if (stemMatches.length > 0) {
    return {
      score: 72,
      matchReason: 'discovered-stem',
      matchedTokens: stemMatches,
    };
  }

  // Tier 4: Semantic cluster expansion (avoid matching lowerbody <-> upper body cross-over)
  const targetClusters = getSemanticClustersForTokens(targetSubject);
  const animClusters = getSemanticClustersForTokens(animSubject);
  if (targetClusters.length > 0 && animClusters.length > 0) {
    const sharedClusters = targetClusters.filter((tc) => animClusters.some((ac) => ac.id === tc.id));
    if (sharedClusters.length > 0) {
      return {
        score: 60,
        matchReason: 'semantic-cluster',
        matchedTokens: sharedClusters.map((c) => c.id),
      };
    }
  }

  // Tier 5: Gesture-only animation fallback for authored hit areas (e.g. animation named "tap_01" or "touch")
  if (
    (target.source === 'authored-hit-area' || target.source === 'custom-hit-area' || target.source === 'bounding-box') &&
    animSubject.length === 0 &&
    animation.gestureTokens.length > 0
  ) {
    return {
      score: 35,
      matchReason: 'authored-gesture-fallback',
      matchedTokens: animation.gestureTokens,
    };
  }

  return null;
}

/**
 * Compile an empty-list discovery pass into a linked, executable interaction script.
 */
export function buildInteractionScript({ rendererType, modelName = '', rawHitTargets = [], rawAnimations = [] }) {
  // Start with empty lists and append whenever a new value appears
  const discoveredTokens = [];
  const seenTokens = new Set();

  const discoveredHitTargets = [];
  const seenHitTargets = new Set();

  const discoveredAnimations = [];
  const seenAnimations = new Set();

  const idleAnimations = [];

  const recordTokens = (tokens) => {
    for (const token of tokens) {
      if (!token || /^\d+$/.test(token)) continue;
      appendUnique(discoveredTokens, seenTokens, token, token);
    }
  };

  // 1. Scan & append all discovered animations
  for (const rawAnim of rawAnimations) {
    if (!rawAnim) continue;
    const animId = String(rawAnim.id ?? rawAnim.value ?? `${rawAnim.group ?? ''}:${rawAnim.index ?? 0}:${rawAnim.name ?? ''}`);
    const nameParsed = parseIdentifier(rawAnim.name || rawAnim.file || '', { stripStructural: false, stripGesture: true });
    const groupParsed = parseIdentifier(rawAnim.group || '', { stripStructural: false, stripGesture: true });

    const subjectTokens = [];
    const seenSubject = new Set();
    for (const token of [...groupParsed.subjectTokens, ...nameParsed.subjectTokens]) {
      appendUnique(subjectTokens, seenSubject, token, token);
    }

    const gestureTokens = [];
    const seenGesture = new Set();
    for (const token of [...groupParsed.gestureTokens, ...nameParsed.gestureTokens]) {
      appendUnique(gestureTokens, seenGesture, token, token);
    }

    const isIdle = nameParsed.isIdle || (groupParsed.isIdle && subjectTokens.every((t) => IDLE_TOKENS.has(t)));
    const entry = {
      id: animId,
      name: String(rawAnim.name || rawAnim.file || rawAnim.group || animId),
      value: rawAnim.value ?? animId,
      group: rawAnim.group ?? '',
      index: rawAnim.index ?? 0,
      file: rawAnim.file ?? '',
      canonical: nameParsed.canonical,
      groupCanonical: groupParsed.canonical,
      subjectTokens,
      gestureTokens,
      postfixNumber: nameParsed.postfixNumber ?? groupParsed.postfixNumber,
      isIdle,
      isDefaultIdle: isIdle && !nameParsed.postfixNumber && !groupParsed.postfixNumber,
    };

    if (appendUnique(discoveredAnimations, seenAnimations, animId, entry)) {
      recordTokens(subjectTokens);
      if (isIdle) {
        idleAnimations.push(entry);
      }
    }
  }

  // 2. Scan & append all discovered hit targets
  for (const rawTarget of rawHitTargets) {
    if (!rawTarget || !rawTarget.name) continue;
    const isAuthored = rawTarget.source === 'authored-hit-area'
      || rawTarget.source === 'custom-hit-area'
      || rawTarget.source === 'bounding-box';
    if (!isAuthored && isGenericUnnamedId(rawTarget.name)) continue;

    const parsed = parseIdentifier(rawTarget.name, { stripStructural: true, stripGesture: true });
    if (!parsed.canonical && parsed.subjectTokens.length === 0 && !rawTarget.explicitMotion) continue;

    const targetKey = `${rawTarget.source || 'target'}::${rawTarget.name.toLowerCase()}`;
    const entry = {
      id: rawTarget.id ?? targetKey,
      name: String(rawTarget.name),
      source: rawTarget.source || 'named-target',
      explicitMotion: rawTarget.explicitMotion || '',
      canonical: parsed.canonical,
      subjectTokens: parsed.subjectTokens,
      gestureTokens: parsed.gestureTokens,
      verticalCenter: Number.isFinite(rawTarget.verticalCenter) ? rawTarget.verticalCenter : null,
    };

    if (appendUnique(discoveredHitTargets, seenHitTargets, targetKey, entry)) {
      recordTokens(parsed.subjectTokens);
    }
  }

  // 3. Match every discovered hit target against discovered animations -> link into bindings[]
  const bindings = [];
  const bindingsByRawName = new Map();
  const bindingsByCanonical = new Map();
  const interactiveAnimations = discoveredAnimations.filter((a) => !a.isIdle);

  const matchTargetToAnimations = (targetEntry) => {
    const matched = [];
    for (const anim of interactiveAnimations) {
      const result = scoreMatch(targetEntry, anim);
      if (!result) continue;
      matched.push({
        id: anim.id,
        name: anim.name,
        value: anim.value,
        group: anim.group,
        index: anim.index,
        file: anim.file,
        postfixNumber: anim.postfixNumber,
        score: result.score,
        matchReason: result.matchReason,
        matchedTokens: result.matchedTokens,
      });
    }
    matched.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    return matched;
  };

  for (const target of discoveredHitTargets) {
    const matched = matchTargetToAnimations(target);
    if (matched.length === 0) continue;
    const binding = {
      id: `bind:${target.source}:${target.name}`,
      target: target.name,
      normalizedTarget: target.canonical || target.subjectTokens.join(' '),
      source: target.source,
      tokens: [...target.subjectTokens],
      animations: matched,
      cursor: 0,
    };
    bindings.push(binding);
    const rawKey = target.name.toLowerCase();
    if (!bindingsByRawName.has(rawKey)) bindingsByRawName.set(rawKey, binding);
    if (target.canonical && !bindingsByCanonical.has(target.canonical)) {
      bindingsByCanonical.set(target.canonical, binding);
    }
  }

  // 4. Dynamically build spatial vertical zones from an empty list based on the model's actual interactive animations
  const discoveredZoneCandidates = [];
  const seenZoneKeys = new Set();

  for (const anim of interactiveAnimations) {
    const clusters = getSemanticClustersForTokens(anim.subjectTokens);
    if (clusters.length > 0) {
      for (const cluster of clusters) {
        appendUnique(discoveredZoneCandidates, seenZoneKeys, cluster.id, {
          key: cluster.id,
          label: `${cluster.label} zone`,
          verticalHint: cluster.verticalHint,
          tokens: [cluster.id],
          canonical: cluster.id,
          source: 'dynamic-zone',
        });
      }
    } else if (anim.subjectTokens.length > 0) {
      const primaryToken = anim.subjectTokens[0];
      appendUnique(discoveredZoneCandidates, seenZoneKeys, primaryToken, {
        key: primaryToken,
        label: formatZoneLabel(primaryToken),
        verticalHint: 0.5,
        tokens: [primaryToken],
        canonical: primaryToken,
        source: 'dynamic-zone',
      });
    } else if (anim.gestureTokens.length > 0) {
      const gestureToken = anim.gestureTokens[0];
      appendUnique(discoveredZoneCandidates, seenZoneKeys, gestureToken, {
        key: gestureToken,
        label: formatZoneLabel(gestureToken),
        verticalHint: 0.5,
        tokens: [gestureToken],
        canonical: gestureToken,
        source: 'dynamic-zone',
      });
    }
  }

  // Order discovered zones top-to-bottom by anatomical verticalHint
  discoveredZoneCandidates.sort((a, b) => a.verticalHint - b.verticalHint || a.key.localeCompare(b.key));

  const zones = [];
  const zoneBindings = [];
  const matchedZones = [];

  for (const candidate of discoveredZoneCandidates) {
    const pseudoTarget = {
      id: `zone:${candidate.key}`,
      name: candidate.key,
      source: 'dynamic-zone',
      explicitMotion: '',
      canonical: candidate.canonical,
      subjectTokens: candidate.tokens,
      gestureTokens: [],
    };
    const matched = matchTargetToAnimations(pseudoTarget);
    // Also support gesture-only animations for gesture zones
    const finalMatches = matched.length > 0
      ? matched
      : interactiveAnimations
        .filter((anim) => anim.gestureTokens.includes(candidate.key))
        .map((anim) => ({
          id: anim.id,
          name: anim.name,
          value: anim.value,
          group: anim.group,
          index: anim.index,
          file: anim.file,
          postfixNumber: anim.postfixNumber,
          score: 45,
          matchReason: 'dynamic-gesture-zone',
          matchedTokens: [candidate.key],
        }));
    if (finalMatches.length === 0) continue;
    matchedZones.push({ candidate, matches: finalMatches });
  }

  if (matchedZones.length > 0) {
    const bandSize = 1 / matchedZones.length;
    matchedZones.forEach(({ candidate, matches }, idx) => {
      const start = idx * bandSize;
      const end = idx === matchedZones.length - 1 ? 1 : (idx + 1) * bandSize;
      const zoneEntry = {
        key: candidate.key,
        name: candidate.label,
        start,
        end,
        tokens: candidate.tokens,
        animations: matches,
      };
      zones.push(zoneEntry);

      const binding = {
        id: `bind:dynamic-zone:${candidate.key}`,
        target: candidate.key,
        normalizedTarget: candidate.canonical,
        source: 'dynamic-zone',
        tokens: [...candidate.tokens],
        animations: matches,
        cursor: 0,
      };
      zoneBindings.push(binding);
      if (!bindingsByRawName.has(candidate.key.toLowerCase())) {
        bindingsByRawName.set(candidate.key.toLowerCase(), binding);
      }
      if (!bindingsByCanonical.has(candidate.canonical)) {
        bindingsByCanonical.set(candidate.canonical, binding);
      }
    });
  }

  const allBindings = [...bindings, ...zoneBindings];

  /**
   * Resolve a target name (authored hit area, part, attachment, zone, or dynamic ad-hoc target)
   * against the compiled interaction script, appending dynamically if a new runtime target matches.
   */
  function resolveTarget(rawTargetName, sourceHint = 'runtime-target') {
    const clean = String(rawTargetName || '').trim();
    if (!clean) return null;
    const lower = clean.toLowerCase();
    if (bindingsByRawName.has(lower)) {
      return bindingsByRawName.get(lower);
    }
    const parsed = parseIdentifier(clean, { stripStructural: true, stripGesture: true });
    if (parsed.canonical && bindingsByCanonical.has(parsed.canonical)) {
      return bindingsByCanonical.get(parsed.canonical);
    }
    if (isGenericUnnamedId(clean)) return null;

    // Dynamically evaluate & append if this newly encountered value matches any animation
    const dynamicTarget = {
      id: `runtime:${clean}`,
      name: clean,
      source: sourceHint,
      explicitMotion: '',
      canonical: parsed.canonical,
      subjectTokens: parsed.subjectTokens,
      gestureTokens: parsed.gestureTokens,
    };
    recordTokens(parsed.subjectTokens);
    const matched = matchTargetToAnimations(dynamicTarget);
    if (matched.length === 0) return null;

    const binding = {
      id: `bind:${sourceHint}:${clean}`,
      target: clean,
      normalizedTarget: parsed.canonical || parsed.subjectTokens.join(' '),
      source: sourceHint,
      tokens: [...parsed.subjectTokens],
      animations: matched,
      cursor: 0,
    };
    allBindings.push(binding);
    bindingsByRawName.set(lower, binding);
    if (parsed.canonical && !bindingsByCanonical.has(parsed.canonical)) {
      bindingsByCanonical.set(parsed.canonical, binding);
    }
    return binding;
  }

  function resolveZone(verticalPosition) {
    if (!Number.isFinite(verticalPosition) || zones.length === 0) return null;
    const clamped = Math.max(0, Math.min(1, verticalPosition));
    const found = zones.find((zone, idx) =>
      clamped >= zone.start && (idx === zones.length - 1 ? clamped <= zone.end : clamped < zone.end)
    );
    return found || null;
  }

  function findAnimations(targetName, sourceHint) {
    const binding = resolveTarget(targetName, sourceHint);
    return binding ? binding.animations : [];
  }

  function nextAnimationFor(targetName, sourceHint) {
    const binding = resolveTarget(targetName, sourceHint);
    if (!binding || binding.animations.length === 0) return null;
    const selected = binding.animations[binding.cursor % binding.animations.length];
    binding.cursor = (binding.cursor + 1) % binding.animations.length;
    return {
      binding,
      selected,
      candidates: binding.animations,
    };
  }

  function findNextIdle(targetPostfix = null) {
    if (idleAnimations.length === 0) return null;
    const nextPostfix = targetPostfix === null || targetPostfix === undefined
      ? null
      : String(Number(targetPostfix) + 1);
    return (nextPostfix && idleAnimations.find((item) => item.postfixNumber === nextPostfix))
      || idleAnimations.find((item) => item.isDefaultIdle)
      || idleAnimations[0];
  }

  function toJSON() {
    return {
      version: 1,
      rendererType,
      modelName,
      discoveredTokens: [...discoveredTokens],
      discoveredHitTargetCount: discoveredHitTargets.length,
      discoveredAnimationCount: discoveredAnimations.length,
      zones: zones.map(({ key, name, start, end, animations }) => ({
        key,
        name,
        start,
        end,
        animationCount: animations.length,
      })),
      bindings: allBindings.map(({ id, target, normalizedTarget, source, tokens, animations }) => ({
        id,
        target,
        normalizedTarget,
        source,
        tokens,
        animations: animations.map(({ name, value, group, index, score, matchReason, matchedTokens }) => ({
          name,
          value,
          group,
          index,
          score,
          matchReason,
          matchedTokens,
        })),
      })),
    };
  }

  return {
    version: 1,
    rendererType,
    modelName,
    discoveredTokens,
    discoveredHitTargets,
    discoveredAnimations,
    idleAnimations,
    zones,
    bindings: allBindings,
    resolveTarget,
    resolveZone,
    findAnimations,
    nextAnimationFor,
    findNextIdle,
    toJSON,
  };
}

/**
 * Scan a Live2D / Cubism model (2, 3, or 4) and build its linked interaction script.
 */
export function buildCubismInteractionScript(model, { partIds = [], drawableIds = [], modelName = '' } = {}) {
  try {
    const internalModel = model?.internalModel;
    if (!internalModel) {
      logWarn('InteractionScript', 'buildCubism', 'Missing internalModel while building Cubism interaction script');
      return buildInteractionScript({ rendererType: 'live2d', modelName });
    }

    const rawHitTargets = [];
    const rawAnimations = [];

    // 1. Authored HitAreas from settings JSON (captures explicit Motion/Group links if present)
    const settingsJson = internalModel.settings?.json || {};
    const authoredList = [
      ...(Array.isArray(internalModel.settings?.hitAreas) ? internalModel.settings.hitAreas : []),
      ...(Array.isArray(settingsJson.HitAreas) ? settingsJson.HitAreas : []),
      ...(Array.isArray(settingsJson.hit_areas) ? settingsJson.hit_areas : []),
    ];
    for (const item of authoredList) {
      const name = item?.Name || item?.name || item?.Id || item?.id || '';
      if (!name) continue;
      rawHitTargets.push({
        id: item?.Id || item?.id || name,
        name,
        source: 'authored-hit-area',
        explicitMotion: item?.Motion || item?.motion || item?.Group || item?.group || '',
      });
    }

    // 2. Runtime hitAreas map on internalModel
    for (const [name, area] of Object.entries(internalModel.hitAreas ?? {})) {
      if (!name) continue;
      rawHitTargets.push({
        id: area?.id || name,
        name,
        source: 'authored-hit-area',
        explicitMotion: area?.motion || '',
      });
    }

    // 3. Cubism 2 custom hit areas
    const customHitAreas = internalModel.getCustomHitAreas?.();
    if (customHitAreas && typeof customHitAreas === 'object') {
      for (const name of Object.keys(customHitAreas)) {
        rawHitTargets.push({ id: `custom:${name}`, name, source: 'custom-hit-area' });
      }
    }

    // 4. Named Parts and Drawables
    for (let i = 0; i < partIds.length; i++) {
      const name = partIds[i];
      if (name && !isGenericUnnamedId(name)) {
        rawHitTargets.push({ id: `part:${i}`, name, source: 'named-part' });
      }
    }
    for (let i = 0; i < drawableIds.length; i++) {
      const name = drawableIds[i];
      if (name && !isGenericUnnamedId(name)) {
        rawHitTargets.push({ id: `drawable:${i}`, name, source: 'named-drawable' });
      }
    }

    // 5. All declared motion definitions
    const definitions = internalModel.motionManager?.definitions || {};
    for (const [group, entries] of Object.entries(definitions)) {
      if (!Array.isArray(entries)) continue;
      entries.forEach((entry, index) => {
        const file = entry?.file || entry?.File || '';
        const name = entry?.name || entry?.Name || file || `${group}[${index}]`;
        rawAnimations.push({
          id: `${group},${index}`,
          value: `${group},${index}`,
          group,
          index,
          file,
          name,
        });
      });
    }

    return buildInteractionScript({
      rendererType: 'live2d',
      modelName,
      rawHitTargets,
      rawAnimations,
    });
  } catch (err) {
    logError('InteractionScript', 'buildCubism', err, { modelName });
    return buildInteractionScript({ rendererType: 'live2d', modelName });
  }
}

/**
 * Scan loaded Spine skeletons (bounding boxes across all skins, slots, attachments, animations, events)
 * and build a linked interaction script.
 */
export function buildSpineInteractionScript(skeletons, { modelName = '' } = {}) {
  try {
    if (!skeletons || typeof skeletons !== 'object') {
      logWarn('InteractionScript', 'buildSpine', 'Missing skeletons map while building Spine interaction script');
      return buildInteractionScript({ rendererType: 'spine', modelName });
    }

    const rawHitTargets = [];
    const rawAnimations = [];

    for (const [key, entry] of Object.entries(skeletons)) {
      const skeleton = entry?.skeleton;
      const data = skeleton?.data;
      if (!skeleton || !data) continue;

      // 1. Scan all skins for BoundingBoxAttachments and named attachments
      for (const skin of data.skins || []) {
        const attachments = typeof skin?.getAttachments === 'function'
          ? skin.getAttachments()
          : (Array.isArray(skin?.attachments) ? skin.attachments : []);
        for (const item of attachments) {
          if (!item) continue;
          if (item.attachment) {
            const att = item.attachment;
            const isBoundingBox = att.constructor?.name === 'BoundingBoxAttachment'
              || (Array.isArray(att.vertices) && !att.region && !att.triangles && typeof att.worldVerticesLength === 'number');
            const name = att.name || item.name || '';
            if (name) {
              rawHitTargets.push({
                id: `${key}:skin:${item.slotIndex ?? ''}:${name}`,
                name,
                source: isBoundingBox ? 'bounding-box' : 'named-attachment',
              });
            }
          } else if (typeof item === 'object') {
            for (const [attName, att] of Object.entries(item)) {
              if (!att || typeof att !== 'object') continue;
              const isBoundingBox = att.constructor?.name === 'BoundingBoxAttachment'
                || (Array.isArray(att.vertices) && !att.region && !att.triangles && typeof att.worldVerticesLength === 'number');
              const name = att.name || attName;
              if (name) {
                rawHitTargets.push({
                  id: `${key}:skin:${name}`,
                  name,
                  source: isBoundingBox ? 'bounding-box' : 'named-attachment',
                });
              }
            }
          }
        }
      }

      // 2. Scan slots for named slots/active attachments
      for (const slot of skeleton.slots || []) {
        const slotName = slot?.data?.name || '';
        const att = slot?.appliedPose?.attachment ?? slot?.pose?.attachment ?? slot?.attachment ?? null;
        if (att?.name) {
          const isBoundingBox = att.constructor?.name === 'BoundingBoxAttachment';
          rawHitTargets.push({
            id: `${key}:slot:${slot.data?.index ?? 0}:${att.name}`,
            name: att.name,
            source: isBoundingBox ? 'bounding-box' : 'named-attachment',
          });
        }
        if (slotName && !isGenericUnnamedId(slotName)) {
          rawHitTargets.push({
            id: `${key}:slotname:${slot.data?.index ?? 0}:${slotName}`,
            name: slotName,
            source: 'named-attachment',
          });
        }
      }

      // 3. Scan animations
      for (let i = 0; i < (data.animations?.length || 0); i++) {
        const anim = data.animations[i];
        if (!anim?.name) continue;
        rawAnimations.push({
          id: anim.name,
          value: anim.name,
          name: anim.name,
          group: key,
          index: i,
        });
      }

      // 4. Scan events as additional hit target hints if any exist
      for (const evt of data.events || []) {
        if (evt?.name && !isGenericUnnamedId(evt.name)) {
          rawHitTargets.push({
            id: `${key}:event:${evt.name}`,
            name: evt.name,
            source: 'script-event',
          });
        }
      }
    }

    return buildInteractionScript({
      rendererType: 'spine',
      modelName,
      rawHitTargets,
      rawAnimations,
    });
  } catch (err) {
    logError('InteractionScript', 'buildSpine', err, { modelName });
    return buildInteractionScript({ rendererType: 'spine', modelName });
  }
}
