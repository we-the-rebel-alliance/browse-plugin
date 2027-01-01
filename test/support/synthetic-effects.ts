// Independent effect and complete-state checks for the programmatic synthetic fixture tests.
import type { SyntheticEffectInput, SyntheticExpectedEffect } from "@we-the-rebel-alliance/plugin-contract/conformance"
import { canonicalJson } from "../conformance/synthetic-fixture-reference.js"

type Json = unknown

export const sameJson = (left: Json, right: Json): boolean => canonicalJson(left) === canonicalJson(right)

function atPath(root: Json, path: readonly string[]): { readonly present: boolean; readonly value: Json } {
  let current: Json = root
  for (const key of path) {
    if (typeof current !== "object" || current === null || Array.isArray(current) || !Object.hasOwn(current, key)) {
      return { present: false, value: undefined }
    }
    current = (current as Record<string, Json>)[key]
  }
  return { present: true, value: current }
}

function withoutPath(value: Json, path: readonly string[]): Json {
  if (path.length === 0) return null
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value
  const record = value as Record<string, Json>
  const [head, ...rest] = path
  if (head === undefined || !Object.hasOwn(record, head)) return value
  const copy: Record<string, Json> = { ...record }
  if (rest.length === 0) delete copy[head]
  else copy[head] = withoutPath(record[head], rest)
  return copy
}

export function applyExpectedTransition(before: Json, expected: SyntheticExpectedEffect): Json {
  const after = structuredClone(before)
  const { path } = expected.state
  if (path.length === 0) return expected.state.after
  let current = after as Record<string, Json>
  for (const key of path.slice(0, -1)) {
    if (typeof current[key] !== "object" || current[key] === null || Array.isArray(current[key])) current[key] = {}
    current = current[key] as Record<string, Json>
  }
  const last = path.at(-1)!
  if (Object.hasOwn(expected.state, "after")) current[last] = structuredClone(expected.state.after)
  else delete current[last]
  return after
}

function stateProblems(before: Json, after: Json, expected: SyntheticExpectedEffect | undefined): string[] {
  if (expected === undefined) return ["no expected effect was declared"]
  if (sameJson(before, after)) return ["complete state was unchanged"]
  const problems: string[] = []
  const transition = expected.state
  if (!sameJson(withoutPath(before, transition.path), withoutPath(after, transition.path))) {
    problems.push(`state changed outside ${JSON.stringify(transition.path)}`)
  }
  const beforeAt = atPath(before, transition.path)
  const afterAt = atPath(after, transition.path)
  const expectedBefore = Object.hasOwn(transition, "before")
  const expectedAfter = Object.hasOwn(transition, "after")
  if (beforeAt.present !== expectedBefore) {
    problems.push(`before state at ${JSON.stringify(transition.path)} ${beforeAt.present ? "was present" : "was absent"}`)
  } else if (expectedBefore && !sameJson(beforeAt.value, transition.before)) {
    problems.push("before state differs")
  }
  if (afterAt.present !== expectedAfter) {
    problems.push(`after state at ${JSON.stringify(transition.path)} ${afterAt.present ? "was present" : "was absent"}`)
  } else if (expectedAfter && !sameJson(afterAt.value, transition.after)) {
    problems.push("after state differs")
  }
  return problems
}

export function effectProblems(
  effects: readonly SyntheticEffectInput[],
  before: Json,
  after: Json,
  expected: SyntheticExpectedEffect | undefined,
): string[] {
  if (expected === undefined) return ["no expected effect was declared"]
  if (effects.length !== 1) return [`recorded ${effects.length} provider effects, not exactly one`]
  const actual = effects[0]!
  const problems: string[] = []
  if (actual.operation !== expected.operation) problems.push(`operation ${actual.operation} != ${expected.operation}`)
  if (actual.account !== expected.account) problems.push(`account ${String(actual.account)} != ${expected.account}`)
  if (actual.target !== expected.target) problems.push(`target ${actual.target} != ${expected.target}`)
  problems.push(...stateProblems(before, after, expected))
  return problems
}
