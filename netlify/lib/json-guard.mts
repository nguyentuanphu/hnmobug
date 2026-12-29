// Iterative JSON complexity and nesting-depth anti-DoS guard.
import { json } from './hub.mts';

export const DEFAULT_MAX_JSON_DEPTH = 16;
export const DEFAULT_MAX_JSON_KEYS = 200;
export const DEFAULT_MAX_JSON_NODES = 2000;

export interface JsonComplexityLimits {
  maxDepth?: number;
  maxKeysPerObject?: number;
  maxTotalNodes?: number;
}

export type JsonComplexityResult =
  | { ok: true; nodes: number; maxObservedDepth: number }
  | { ok: false; error: 'payload_too_complex'; reason: 'max_depth' | 'max_keys' | 'max_nodes' };

export type ParsedBoundedJson =
  | { ok: true; value: unknown; nodes: number; maxObservedDepth: number }
  | { ok: false; status: 400; error: 'invalid_json' | 'payload_too_complex'; response: Response };

/**
 * Iteratively checks parsed JSON complexity without recursion so deeply nested
 * payloads fail closed with `payload_too_complex` instead of overflowing the stack.
 */
export function validateJsonComplexity(
  value: unknown,
  limits: JsonComplexityLimits = {},
): JsonComplexityResult {
  const maxDepth = limits.maxDepth ?? DEFAULT_MAX_JSON_DEPTH;
  const maxKeys = limits.maxKeysPerObject ?? DEFAULT_MAX_JSON_KEYS;
  const maxNodes = limits.maxTotalNodes ?? DEFAULT_MAX_JSON_NODES;

  const stack: Array<{ node: unknown; depth: number }> = [{ node: value, depth: 0 }];
  let nodes = 0;
  let maxObservedDepth = 0;

  while (stack.length > 0) {
    const current = stack.pop()!;
    nodes += 1;
    if (nodes > maxNodes) {
      return { ok: false, error: 'payload_too_complex', reason: 'max_nodes' };
    }
    if (current.depth > maxObservedDepth) maxObservedDepth = current.depth;

    const item = current.node;
    if (item === null || typeof item !== 'object') continue;

    if (current.depth >= maxDepth) {
      return { ok: false, error: 'payload_too_complex', reason: 'max_depth' };
    }

    if (Array.isArray(item)) {
      for (let i = item.length - 1; i >= 0; i -= 1) {
        stack.push({ node: item[i], depth: current.depth + 1 });
      }
      continue;
    }

    const keys = Object.keys(item as Record<string, unknown>);
    if (keys.length > maxKeys) {
      return { ok: false, error: 'payload_too_complex', reason: 'max_keys' };
    }
    const record = item as Record<string, unknown>;
    for (let i = keys.length - 1; i >= 0; i -= 1) {
      stack.push({ node: record[keys[i]], depth: current.depth + 1 });
    }
  }

  return { ok: true, nodes, maxObservedDepth };
}

/** Parses a JSON string and enforces depth, object-key, and node-count bounds. */
export function parseBoundedJson(raw: string, limits: JsonComplexityLimits = {}): ParsedBoundedJson {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { ok: false, status: 400, error: 'invalid_json', response: json({ error: 'invalid_json' }, 400) };
  }
  const checked = validateJsonComplexity(value, limits);
  if (!checked.ok) {
    return {
      ok: false,
      status: 400,
      error: 'payload_too_complex',
      response: json({ error: 'payload_too_complex' }, 400),
    };
  }
  return { ok: true, value, nodes: checked.nodes, maxObservedDepth: checked.maxObservedDepth };
}
