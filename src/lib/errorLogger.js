import { invoke } from '@tauri-apps/api/core';

const MAX_LOG_ENTRIES = 250;
const DEDUPE_WINDOW_MS = 3000;

/**
 * @typedef {object} ErrorLogEntry
 * @property {number} id
 * @property {string} timestamp
 * @property {'error' | 'warn'} level
 * @property {string} scope
 * @property {string} action
 * @property {string} name
 * @property {string} message
 * @property {string} stack
 * @property {unknown} details
 */

/** @type {ErrorLogEntry[]} */
const entries = [];
/** @type {Set<(entry: ErrorLogEntry) => void>} */
const hooks = new Set();
/** @type {Map<string, number>} */
const recentFingerprints = new Map();

let entrySequence = 0;

function hasTauriInvoke() {
  return typeof window !== 'undefined' && (
    typeof window.__TAURI_INTERNALS__?.invoke === 'function' ||
    typeof window.__TAURI__?.core?.invoke === 'function'
  );
}

function serializeValue(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return typeof value === 'number' && !Number.isFinite(value) ? String(value) : value;
  }
  if (value instanceof Error) {
    return {
      name: value.name || 'Error',
      message: value.message || String(value),
      stack: value.stack || undefined,
    };
  }
  if (depth >= 2) return String(value);
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => serializeValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    const keys = Object.keys(value).slice(0, 20);
    for (const key of keys) {
      try {
        out[key] = serializeValue(value[key], depth + 1);
      } catch {
        out[key] = '[Unserializable]';
      }
    }
    return out;
  }
  return String(value);
}

function normalizeError(error) {
  if (error instanceof Error) {
    return {
      name: error.name || 'Error',
      message: error.message || error.name || 'Unknown error',
      stack: error.stack || '',
    };
  }
  if (typeof error === 'string') {
    return { name: 'Error', message: error, stack: '' };
  }
  if (error && typeof error === 'object') {
    return {
      name: typeof error.name === 'string' ? error.name : 'Error',
      message: typeof error.message === 'string' ? error.message : String(error),
      stack: typeof error.stack === 'string' ? error.stack : '',
    };
  }
  return { name: 'Error', message: String(error ?? 'Unknown error'), stack: '' };
}

function isDuplicate(fingerprint, dedupeMs) {
  if (!(dedupeMs > 0)) return false;
  const now = Date.now();
  const last = recentFingerprints.get(fingerprint);
  if (last !== undefined && now - last < dedupeMs) {
    return true;
  }
  recentFingerprints.set(fingerprint, now);
  if (recentFingerprints.size > 100) {
    for (const [key, time] of recentFingerprints) {
      if (now - time >= DEDUPE_WINDOW_MS * 4) recentFingerprints.delete(key);
    }
  }
  return false;
}

function persistErrorEntry(entry) {
  if (!hasTauriInvoke()) return;
  try {
    const line = JSON.stringify({
      timestamp: entry.timestamp,
      level: entry.level,
      scope: entry.scope,
      action: entry.action,
      name: entry.name,
      message: entry.message,
      details: entry.details,
    });
    Promise.resolve(invoke('append_error_log', { entry: line })).catch(() => {
      // Ignore backend log failures so error logging can never recurse or crash the app.
    });
  } catch {
    // Ignore serialization or IPC invocation errors.
  }
}

function dispatchHooks(entry) {
  for (const hook of hooks) {
    try {
      hook(entry);
    } catch (hookError) {
      console.warn('[Spive2D ErrorHook] Hook listener threw an error:', hookError);
    }
  }
}

/**
 * Record an error or warning through the centralized log hook.
 * @param {'error' | 'warn'} level
 * @param {string} scope
 * @param {string} action
 * @param {unknown} error
 * @param {Record<string, unknown>} [details]
 * @param {{ persist?: boolean, dedupeMs?: number, silentConsole?: boolean }} [options]
 */
export function recordError(level, scope, action, error, details = {}, options = {}) {
  /** @type {'error' | 'warn'} */
  const safeLevel = level === 'warn' ? 'warn' : 'error';
  const safeScope = String(scope || 'App');
  const safeAction = String(action || 'unknown');
  const normalized = normalizeError(error);
  const dedupeMs = options.dedupeMs ?? 0;
  const fingerprint = `${safeLevel}:${safeScope}:${safeAction}:${normalized.message}`;
  if (isDuplicate(fingerprint, dedupeMs)) {
    return null;
  }

  const entry = {
    id: ++entrySequence,
    timestamp: new Date().toISOString(),
    level: safeLevel,
    scope: safeScope,
    action: safeAction,
    name: normalized.name,
    message: normalized.message,
    stack: normalized.stack,
    details: serializeValue(details),
  };

  entries.push(entry);
  if (entries.length > MAX_LOG_ENTRIES) {
    entries.splice(0, entries.length - MAX_LOG_ENTRIES);
  }

  if (!options.silentConsole) {
    const prefix = `[Spive2D ${safeLevel.toUpperCase()}][${safeScope}.${safeAction}]`;
    if (safeLevel === 'warn') {
      console.warn(prefix, normalized.message, details, error instanceof Error ? error : '');
    } else {
      console.error(prefix, normalized.message, details, error instanceof Error ? error : '');
    }
  }

  dispatchHooks(entry);

  const shouldPersist = options.persist ?? (safeLevel === 'error');
  if (shouldPersist) {
    persistErrorEntry(entry);
  }

  return entry;
}

export function logError(scope, action, error, details = {}, options = {}) {
  return recordError('error', scope, action, error, details, options);
}

export function logWarn(scope, action, error, details = {}, options = {}) {
  return recordError('warn', scope, action, error, details, options);
}

/**
 * Register a callback hook that runs whenever an error or warning is recorded.
 * @param {(entry: ErrorLogEntry) => void} hookFn
 * @returns {() => void} unsubscribe function
 */
export function registerErrorHook(hookFn) {
  if (typeof hookFn !== 'function') {
    throw new TypeError('Error log hook must be a function');
  }
  hooks.add(hookFn);
  return () => {
    hooks.delete(hookFn);
  };
}

export function unregisterErrorHook(hookFn) {
  hooks.delete(hookFn);
}

/**
 * Retrieve recorded error log entries (most recent last).
 * @param {{ level?: 'error' | 'warn', scope?: string, limit?: number }} [filter]
 */
export function getErrorLogs(filter = {}) {
  let result = entries;
  if (filter.level) {
    result = result.filter((entry) => entry.level === filter.level);
  }
  if (filter.scope) {
    result = result.filter((entry) => entry.scope === filter.scope);
  }
  if (typeof filter.limit === 'number' && filter.limit > 0) {
    result = result.slice(-filter.limit);
  }
  return result.map((entry) => ({ ...entry }));
}

export function clearErrorLogs() {
  entries.length = 0;
  recentFingerprints.clear();
}

/**
 * Strictly guard a condition; records to the log hook and returns false if violated.
 */
export function guardCondition(condition, scope, action, message, details = {}, options = {}) {
  if (condition) return true;
  recordError(options.level || 'warn', scope, action, new Error(message), details, options);
  return false;
}

/**
 * Strictly assert a condition; records to the log hook and throws if violated.
 */
export function assertCondition(condition, scope, action, message, details = {}, options = {}) {
  if (condition) return;
  const err = new Error(message);
  recordError(options.level || 'error', scope, action, err, details, options);
  throw err;
}

/**
 * Execute a synchronous or asynchronous operation with strict error handling wired to the log hook.
 */
export function runWithErrorHandling(scope, action, fn, options = {}) {
  const {
    fallback = undefined,
    details = {},
    level = 'error',
    persist,
    dedupeMs = 0,
    rethrow = false,
    onError,
  } = options;

  const handleFailure = (err) => {
    const entry = recordError(level, scope, action, err, details, { persist, dedupeMs });
    if (typeof onError === 'function') {
      try {
        onError(err, entry);
      } catch (callbackErr) {
        console.warn('[Spive2D ErrorHook] onError handler failed:', callbackErr);
      }
    }
    if (rethrow) throw err;
    return typeof fallback === 'function' ? fallback(err, entry) : fallback;
  };

  try {
    const result = fn();
    if (result && typeof result.then === 'function') {
      return result.catch(handleFailure);
    }
    return result;
  } catch (err) {
    return handleFailure(err);
  }
}

export const errorLogger = {
  recordError,
  logError,
  logWarn,
  registerErrorHook,
  unregisterErrorHook,
  getErrorLogs,
  clearErrorLogs,
  guardCondition,
  assertCondition,
  runWithErrorHandling,
};

if (typeof window !== 'undefined') {
  window.__SPIVE2D_ERROR_LOG__ = errorLogger;
}
