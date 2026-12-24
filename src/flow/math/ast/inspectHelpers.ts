import * as util from 'util'
import { INSPECT_INDENT, inspectBracketColor } from '../../../utils'

export const MATH_NODE_DEFAULT_DEPTH = 4

export const MATH_INDENT = INSPECT_INDENT

const renderedFull = new WeakSet<object>()

export type MathNodeInspectFn = (depth?: number, options?: unknown) => string

export function hasRenderedFull(node: unknown): boolean {
  return renderedFull.has(node as object)
}

export function markRenderedFull(node: unknown) {
  renderedFull.add(node as object)
}

export function _resetRenderedFull() {
  (renderedFull as any).clear?.()
}

export interface MathInspectOptions {
  indent?: string
}

export function getIndent(options: unknown): string {
  if (options && typeof options === 'object' && 'indent' in options) {
    return ((options as { indent?: string }).indent) ?? ''
  }
  return ''
}

export function formatArgValue(v: unknown): string {
  if (v === undefined) return 'undefined'
  if (v === null) return 'null'
  if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') {
    return JSON.stringify(v)
  }
  if (typeof v === 'function') return '<function>'
  if (typeof v === 'object') {
    if (isPlainRecord(v)) {
      const parts = Object.entries(v).map(
        ([key, value]) => `${key}: ${formatArgValue(value)}`,
      )
      return `{${parts.join(', ')}}`
    }
    const fn = (v as { [util.inspect.custom]?: unknown })[util.inspect.custom]
    if (typeof fn === 'function') {
      try {
        const out = (fn as (depth?: number, options?: unknown) => string).call(v, 0)
        if (typeof out === 'string' && out.length > 0) return out
      } catch {
      }
    }
    const ctor = (v as { constructor?: { name?: string } }).constructor?.name ?? 'Object'
    const allKeys = Object.keys(v as object)
    const keyLimit = 5
    const shown = allKeys.length > keyLimit
      ? `${allKeys.slice(0, keyLimit).join(',')}, +${allKeys.length - keyLimit} more`
      : allKeys.join(',')
    return allKeys.length ? `<${ctor} {${shown}}>` : `<${ctor}>`
  }
  return String(v)
}

export function formatArgsText(
  entries: ReadonlyArray<[string, unknown]>,
): string {
  return entries.map(([k, v]) => `${k}=${formatArgValue(v)}`).join(', ')
}

export function formatCaseValue(value: unknown): string {
  if (typeof value === 'number') return JSON.stringify(value)
  if (value !== null && typeof value === 'object' && 'node' in value) return '<expr>'
  return formatArgValue(value)
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return (
    v !== null
    && typeof v === 'object'
    && !Array.isArray(v)
    && Object.getPrototypeOf(v) === Object.prototype
  )
}

export function formatMath(
  className: string,
  argsText: string | undefined,
  children: readonly unknown[],
  depth: number,
  indent: string,
  node?: unknown,
): string {
  const alreadyRendered = node !== undefined && hasRenderedFull(node)
  if (alreadyRendered) {
    return `${indent}${className}`
  }
  if (node !== undefined) markRenderedFull(node)
  const argsPart = argsText && argsText.length > 0 ? `(${argsText})` : ''
  if (children.length === 0) {
    return `${indent}${className}${argsPart}`
  }
  if (depth <= 0) {
    return `${indent}${className}${argsPart} <${children.length} children>`
  }
  const nextIndent = indent + MATH_INDENT
  const childOptions = { indent: nextIndent } as Parameters<typeof util.inspect>[1]
  const childBlocks = children.map((child) => {
    const out = util.inspect(child, childOptions)
    const lines = out.split('\n')
    lines[0] = `${nextIndent}${lines[0].replace(/^\s*/, '')}`
    return lines.join('\n')
  })
  // don't emit a trailing blank if the last child produced no content
  const bodyString = childBlocks.filter((s) => s.length > 0).join('\n')
  return `${indent}${className}${argsPart} ${util.styleText(inspectBracketColor(indent), '{')}\n${bodyString}\n${indent}${util.styleText(inspectBracketColor(indent), '}')}`
}

export function formatMathLeaf(
  className: string,
  argsEntries: ReadonlyArray<[string, unknown]>,
  indent: string,
  node?: unknown,
): string {
  if (node !== undefined && hasRenderedFull(node)) {
    return `${indent}${className}`
  }
  if (node !== undefined) markRenderedFull(node)
  return `${indent}${className}(${formatArgsText(argsEntries)})`
}
