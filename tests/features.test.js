import { describe, test, expect, beforeEach } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

globalThis.$state = (v) => v;

import {
  logError,
  logWarn,
  registerErrorHook,
  getErrorLogs,
  clearErrorLogs,
  guardCondition,
  assertCondition,
  runWithErrorHandling,
} from '../src/lib/errorLogger.js';
import {
  parseIdentifier,
  buildCubismInteractionScript,
  buildSpineInteractionScript,
} from '../src/lib/interactionScript.js';
import {
  findIdleAnimation,
  filterSceneIndices,
  formatFrames,
  sanitizeFilename,
} from '../src/lib/utils.js';

const { SpineRendererBase } = await import('../src/lib/renderer/SpineRendererBase.js');

const ROOT = resolve(import.meta.dir, '..');

describe('errorLogger centralized log hook', () => {
  beforeEach(() => {
    clearErrorLogs();
  });

  test('dispatches structured error entries to registered hooks and supports unsubscribe', () => {
    const received = [];
    const unsubscribe = registerErrorHook((entry) => received.push(entry));

    const entry = logError('TestScope', 'testAction', new Error('Boom!'), { code: 42 }, { silentConsole: true, persist: false });
    expect(entry).not.toBeNull();
    expect(received.length).toBe(1);
    expect(received[0].scope).toBe('TestScope');
    expect(received[0].action).toBe('testAction');
    expect(received[0].message).toBe('Boom!');
    expect(received[0].details).toEqual({ code: 42 });

    unsubscribe();
    logError('TestScope', 'afterUnsub', new Error('Ignored by hook'), {}, { silentConsole: true, persist: false });
    expect(received.length).toBe(1);
    expect(getErrorLogs({ scope: 'TestScope' }).length).toBe(2);
  });

  test('deduplicates repeated errors within dedupeMs and isolates throwing hooks', () => {
    const okEntries = [];
    const unsubBad = registerErrorHook(() => { throw new Error('broken hook'); });
    const unsubOk = registerErrorHook((e) => okEntries.push(e));

    const first = logWarn('Render', 'frame', 'GL fault', {}, { silentConsole: true, dedupeMs: 5000 });
    const second = logWarn('Render', 'frame', 'GL fault', {}, { silentConsole: true, dedupeMs: 5000 });
    expect(first).not.toBeNull();
    expect(second).toBeNull();
    expect(okEntries.length).toBe(1);

    unsubBad();
    unsubOk();
  });

  test('guardCondition, assertCondition, and runWithErrorHandling enforce strict handling', async () => {
    expect(guardCondition(false, 'Guard', 'check', 'failed guard', { x: 1 }, { silentConsole: true })).toBe(false);
    expect(getErrorLogs({ scope: 'Guard' }).length).toBe(1);

    expect(() => assertCondition(false, 'Assert', 'mustHold', 'violated', {}, { silentConsole: true, persist: false })).toThrow('violated');
    expect(getErrorLogs({ scope: 'Assert' }).length).toBe(1);

    const syncFallback = runWithErrorHandling('Runner', 'sync', () => { throw new Error('sync fail'); }, { fallback: 'safe', persist: false });
    expect(syncFallback).toBe('safe');

    const asyncFallback = await runWithErrorHandling('Runner', 'async', async () => { throw new Error('async fail'); }, { fallback: 'async-safe', persist: false });
    expect(asyncFallback).toBe('async-safe');
    expect(getErrorLogs({ scope: 'Runner' }).length).toBe(2);
  });
});

describe('interactionScript dynamic empty-list hit-scan parser & linker', () => {
  test('tokenizes camelCase, snake_case, paths, extensions, and locale suffixes', () => {
    const parsed = parseIdentifier('motions/Tap_CatEar02_jp.motion3.json');
    expect(parsed.gestureTokens).toContain('tap');
    expect(parsed.subjectTokens).toContain('cat');
    expect(parsed.subjectTokens).toContain('ear');
    expect(parsed.postfixNumber).toBe('02');
    expect(parsed.isIdle).toBe(false);

    const idleParsed = parseIdentifier('idle_01.motion3.json');
    expect(idleParsed.isIdle).toBe(true);
    expect(idleParsed.postfixNumber).toBe('01');
  });

  test('parses Cubism models dynamically including non-hardcoded custom tokens and explicit links', () => {
    const fakeModel = {
      internalModel: {
        settings: {
          hitAreas: [
            { Id: 'HitAreaWing', Name: 'Wing', Motion: 'wing_flutter' },
            { Id: 'HitAreaSpecial', Name: 'Special' },
            { Id: 'HitAreaHead', Name: 'Head' },
          ],
          json: {},
        },
        hitAreas: {
          Wing: { id: 'HitAreaWing' },
          Special: { id: 'HitAreaSpecial' },
          Head: { id: 'HitAreaHead' },
        },
        motionManager: {
          definitions: {
            Idle: [{ file: 'motions/idle.motion3.json' }, { file: 'motions/idle_2.motion3.json' }],
            TapHead: [
              { file: 'motions/tap_head_1.motion3.json' },
              { file: 'motions/tap_head_2.motion3.json' },
            ],
            TapSpecial: [{ file: 'motions/touch_special.motion3.json' }],
            Custom: [
              { file: 'motions/wing_flutter.motion3.json' },
              { file: 'motions/pat_ahoge.motion3.json' },
              { file: 'motions/poke_ribbon.motion3.json' },
            ],
          },
        },
      },
    };

    const script = buildCubismInteractionScript(fakeModel, {
      partIds: ['Part0', 'Part_Ribbon', 'Part_Ahoge'],
      drawableIds: ['ArtMesh12', 'D_REF.RIBBON'],
      modelName: 'test_cubism',
    });

    expect(script.discoveredTokens).toContain('wing');
    expect(script.discoveredTokens).toContain('ribbon');
    expect(script.discoveredTokens).toContain('ahoge');
    expect(script.discoveredTokens).toContain('special');

    const wingRes = script.nextAnimationFor('Wing', 'authored-hit-area');
    expect(wingRes?.selected.name).toBe('motions/wing_flutter.motion3.json');
    expect(wingRes?.selected.score).toBe(100);
    expect(wingRes?.selected.matchReason).toBe('explicit-script-link');

    const ribbonRes = script.nextAnimationFor('Part_Ribbon', 'named-part');
    expect(ribbonRes?.selected.name).toBe('motions/poke_ribbon.motion3.json');

    expect(script.findAnimations('ArtMesh12')).toEqual([]);
    expect(script.findAnimations('Part0')).toEqual([]);

    const head1 = script.nextAnimationFor('Head', 'authored-hit-area');
    const head2 = script.nextAnimationFor('Head', 'authored-hit-area');
    expect(head1?.selected.name).not.toBe(head2?.selected.name);

    expect(script.findNextIdle('1')?.file).toBe('motions/idle_2.motion3.json');
    expect(script.findNextIdle(null)?.file).toBe('motions/idle.motion3.json');

    expect(script.zones.length).toBeGreaterThanOrEqual(3);
    expect(script.zones[0].start).toBe(0);
    expect(script.zones[script.zones.length - 1].end).toBe(1);
    expect(script.resolveZone(0.05)).not.toBeNull();
    expect(script.resolveZone(0.5)).not.toBeNull();
    expect(script.resolveZone(0.95)).not.toBeNull();
  });

  test('parses Spine skeletons across skins, bounding boxes, slots, and animations', () => {
    const fakeSkeletons = {
      '0': {
        skeleton: {
          slots: [
            { data: { name: 'tail_slot', index: 0 }, attachment: { name: 'fluffy_tail' } },
            { data: { name: 'slot0', index: 1 }, attachment: { name: 'attachment1' } },
          ],
          data: {
            skins: [
              {
                name: 'default',
                getAttachments: () => [
                  { slotIndex: 2, name: 'bb_ears', attachment: { name: 'HitArea_Ears', vertices: [0, 0, 10, 0, 10, 10], worldVerticesLength: 6 } },
                ],
              },
            ],
            animations: [
              { name: 'idle' },
              { name: 'touch_ears_01' },
              { name: 'pull_tail' },
              { name: 'tap_belly' },
            ],
            events: [{ name: 'event_belly' }],
          },
        },
      },
    };

    const script = buildSpineInteractionScript(fakeSkeletons, { modelName: 'test_spine' });
    expect(script.discoveredTokens).toContain('ears');
    expect(script.discoveredTokens).toContain('tail');
    expect(script.discoveredTokens).toContain('belly');

    expect(script.nextAnimationFor('HitArea_Ears', 'bounding-box')?.selected.value).toBe('touch_ears_01');
    expect(script.nextAnimationFor('fluffy_tail', 'named-attachment')?.selected.value).toBe('pull_tail');
    expect(script.nextAnimationFor('belly', 'dynamic-zone')?.selected.value).toBe('tap_belly');

    const snapshot = script.toJSON();
    expect(snapshot.rendererType).toBe('spine');
    expect(snapshot.bindings.length).toBeGreaterThan(0);
  });
});

describe('SpineRendererBase Face Sync + Multi-Animation (Grid & Overlay, Same Frame)', () => {
  function createMockSpineAndRenderer() {
    const glCalls = { viewports: [], scissors: [], scissorEnabled: false };
    const gl = {
      COLOR_BUFFER_BIT: 16384,
      SCISSOR_TEST: 3089,
      viewport: (...args) => glCalls.viewports.push(args),
      scissor: (...args) => glCalls.scissors.push(args),
      enable: (cap) => { if (cap === 3089) glCalls.scissorEnabled = true; },
      disable: (cap) => { if (cap === 3089) glCalls.scissorEnabled = false; },
      clearColor: () => {},
      clear: () => {},
    };

    class MockMatrix4 {
      constructor() { this.values = new Float32Array(16); }
      ortho2d(x, y, w, h) { this.lastOrtho = { x, y, w, h }; }
      set(v) { this.values = new Float32Array(v); }
      multiply() {}
    }
    class MockSkin {
      constructor(name) { this.name = name; this.skins = []; }
      addSkin(s) { this.skins.push(s); }
    }
    class MockSkeleton {
      constructor(data) {
        this.data = data;
        this.slots = [];
        this.bones = [];
        this.skin = data.defaultSkin;
        this.time = 0;
        this.worldUpdates = 0;
      }
      setSkin(s) { this.skin = s; }
      setToSetupPose() {}
      update(dt) { this.time += dt; }
      updateWorldTransform() { this.worldUpdates++; }
    }
    class MockAnimationStateData {
      constructor(data) { this.skeletonData = data; }
    }
    class MockAnimationState {
      constructor(stateData) {
        this.data = stateData;
        this.tracks = [];
      }
      clearTracks() { this.tracks = []; }
      setAnimation(trackIndex, animName, loop) {
        const anim = this.data.skeletonData.findAnimation(animName);
        const entry = { trackIndex, animation: anim, loop, trackTime: 0 };
        this.tracks[trackIndex] = entry;
        return entry;
      }
      update(dt) {
        for (const entry of this.tracks) {
          if (entry) entry.trackTime += dt;
        }
      }
      apply() {}
    }

    const animMap = new Map([
      ['idle', { name: 'idle', duration: 2.0 }],
      ['attack', { name: 'attack', duration: 1.5 }],
      ['jump', { name: 'jump', duration: 3.0 }],
      ['face_smile', { name: 'face_smile', duration: 1.0 }],
      ['face_blink', { name: 'face_blink', duration: 0.5 }],
    ]);

    const skeletonData = {
      name: 'hero',
      defaultSkin: new MockSkin('default'),
      skins: [new MockSkin('default')],
      animations: [...animMap.values()],
      findAnimation: (name) => animMap.get(name) || null,
      findSkin: (name) => name === 'default' ? skeletonData.defaultSkin : null,
    };

    const spineLib = {
      Matrix4: MockMatrix4,
      Skin: MockSkin,
      Skeleton: MockSkeleton,
      AnimationStateData: MockAnimationStateData,
      AnimationState: MockAnimationState,
      Shader: { SAMPLER: 'u_texture', MVP_MATRIX: 'u_projTrans' },
    };

    const canvas = { width: 1200, height: 800, style: {} };
    const renderer = new SpineRendererBase(canvas, spineLib, true);
    renderer._ctx = { gl };
    renderer._mvp = new MockMatrix4();
    renderer._cellMvp = new MockMatrix4();
    renderer._shader = { bind: () => {}, setUniformi: () => {}, setUniform4x4f: () => {} };
    renderer._batcher = { begin: () => {}, end: () => {} };
    const drawnSkeletons = [];
    renderer._skeletonRenderer = {
      premultipliedAlpha: true,
      draw: (_batcher, skel) => drawnSkeletons.push(skel),
    };
    renderer._fileNames = { name: 'hero', files: [], isMerged: false };
    const primarySkel = new MockSkeleton(skeletonData);
    const primaryState = new MockAnimationState(new MockAnimationStateData(skeletonData));
    renderer._skeletons = {
      '0': {
        skeleton: primarySkel,
        state: primaryState,
        bounds: { offset: { x: -100, y: -100 }, size: { x: 200, y: 200 } },
        name: 'hero',
      },
    };
    return { renderer, glCalls, drawnSkeletons };
  }

  test('Face Sync independently layers face tracks on top of base animation on the same skeleton', async () => {
    clearErrorLogs();
    const { renderer } = createMockSpineAndRenderer();

    await renderer.setAnimation('idle');
    await renderer.setFaceSyncAnimations(['face_smile', 'face_blink']);

    const tracks = renderer._skeletons['0'].state.tracks;
    expect(tracks.map((t) => t.animation.name)).toEqual(['idle', 'face_smile', 'face_blink']);

    await renderer.setAnimation('attack');
    expect(renderer._skeletons['0'].state.tracks.map((t) => t.animation.name)).toEqual(['attack', 'face_smile', 'face_blink']);

    await renderer.setFaceSyncAnimations([]);
    expect(renderer._skeletons['0'].state.tracks.map((t) => t.animation.name)).toEqual(['attack']);
  });

  test('Multi-Animation renders multiple independent skeleton instances in Grid & Overlay layouts on the exact same frame', async () => {
    clearErrorLogs();
    const { renderer, glCalls, drawnSkeletons } = createMockSpineAndRenderer();

    await renderer.setFaceSyncAnimations(['face_smile']);
    await renderer.setMultiAnimations(['idle', 'attack', 'jump'], { enabled: true, layout: 'grid' });

    expect(renderer._multiInstances.length).toBe(3);
    expect(renderer.getAnimationDuration()).toBe(3.0);

    for (const inst of renderer._multiInstances) {
      expect(inst.skeletons['0'].state.tracks[1].animation.name).toBe('face_smile');
    }

    renderer.render(0.25);
    renderer.render(0.25);

    expect(drawnSkeletons.length).toBe(6);
    for (const inst of renderer._multiInstances) {
      expect(inst.skeletons['0'].state.tracks[0].trackTime).toBeCloseTo(0.5, 5);
      expect(inst.skeletons['0'].state.tracks[1].trackTime).toBeCloseTo(0.5, 5);
    }
    expect(glCalls.scissors.length).toBe(6);
    expect(glCalls.scissorEnabled).toBe(false);

    glCalls.scissors.length = 0;
    drawnSkeletons.length = 0;
    renderer.setMultiAnimationLayout('overlay');
    renderer.render(0.1);
    expect(glCalls.scissors.length).toBe(0);
    expect(drawnSkeletons.length).toBe(3);
    for (const inst of renderer._multiInstances) {
      expect(inst.skeletons['0'].state.tracks[0].trackTime).toBeCloseTo(0.6, 5);
    }

    renderer.seekAnimation(0.5);
    for (const inst of renderer._multiInstances) {
      expect(inst.skeletons['0'].state.tracks[0].trackTime).toBeCloseTo(1.5, 5);
    }

    // Export sync state round-trips Face Sync & Multi-Animation settings
    const syncState = renderer.getSyncState();
    expect(syncState.faceSyncAnimations).toEqual(['face_smile']);
    expect(syncState.multiAnimationEnabled).toBe(true);
    expect(syncState.multiAnimations).toEqual(['idle', 'attack', 'jump']);
    expect(syncState.multiAnimationLayout).toBe('overlay');
  });

  test('strict validation records warnings through errorLogger for invalid animation names and layout modes', async () => {
    clearErrorLogs();
    const { renderer } = createMockSpineAndRenderer();
    const hookEvents = [];
    const unsub = registerErrorHook((e) => hookEvents.push(e));

    await renderer.setFaceSyncAnimations(['does_not_exist']);
    renderer.setMultiAnimationLayout('diagonal_invalid');
    await renderer.setMultiAnimations('not-an-array');

    unsub();
    expect(hookEvents.length).toBeGreaterThanOrEqual(3);
    expect(hookEvents.some((e) => e.scope === 'FaceSync')).toBe(true);
    expect(hookEvents.some((e) => e.scope === 'MultiAnimation')).toBe(true);
  });
});

describe('Core utilities and locale parity', () => {
  test('all locale files parse cleanly and share identical keys including Face Sync and Multi-Animation', () => {
    const locales = ['en', 'zh', 'ja', 'ko'];
    const parsed = Object.fromEntries(
      locales.map((code) => [
        code,
        JSON.parse(readFileSync(resolve(ROOT, `src/lib/locales/${code}.json`), 'utf8')),
      ])
    );
    const enKeys = Object.keys(parsed.en).sort();
    for (const requiredKey of ['faceSync', 'faceSyncHint', 'faceSyncOptions', 'multiAnimation', 'multiAnimationHint', 'multiAnimationOptions', 'multiAnimationLayout', 'layoutGrid', 'layoutOverlay']) {
      expect(enKeys).toContain(requiredKey);
    }
    for (const code of locales) {
      expect(Object.keys(parsed[code]).sort()).toEqual(enKeys);
    }
  });

  test('core helpers (findIdleAnimation, filterSceneIndices, formatFrames, sanitizeFilename) behave as expected', () => {
    const anims = [
      { name: 'attack.motion3.json', value: 'Tap,0' },
      { name: 'idle_01.motion3.json', value: 'Idle,0' },
    ];
    expect(findIdleAnimation(anims)?.value).toBe('Idle,0');
    expect(filterSceneIndices([{ name: 'Alpha' }, { name: 'Beta' }], 'bet')).toEqual([1]);
    expect(formatFrames(0.5, 2.0, 60)).toBe('30 / 120');
    expect(sanitizeFilename('a/b:c*d?e')).toBe('a_b_c_d_e');
  });
});
