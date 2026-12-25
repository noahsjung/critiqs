import type { JsonSchema } from "@critiqs/core";
import { ProcessFailure } from "../runner.ts";

export function jsonObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function parseText(text: string): unknown {
  const trimmed = text.trim().replace(/^\uFEFF/, "");
  try {
    return JSON.parse(trimmed);
  } catch {
    const fences = [...trimmed.matchAll(/```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```/gi)];
    if (fences.length === 1) return JSON.parse(fences[0]![1]!);
    throw new ProcessFailure("parse");
  }
}

export function extractJsonPayload(raw: string, schema?: JsonSchema): unknown {
  const value = parseText(raw);
  const envelope = jsonObject(value);
  if (!envelope) return value;
  if (envelope.is_error === true || envelope.type === "result" && envelope.subtype === "error") {
    throw new ProcessFailure("exit", { stdout: raw });
  }
  const knownEnvelope = envelope.type === "result" ||
    Object.hasOwn(envelope, "conversation_id") && Object.hasOwn(envelope, "status") ||
    Object.hasOwn(envelope, "response") && Object.hasOwn(envelope, "stats");
  if (knownEnvelope && (envelope.status === "ERROR" || envelope.error)) {
    throw new ProcessFailure("exit", { stdout: raw });
  }
  if (!knownEnvelope && schema && validateAgainstSchema(value, schema)) return value;
  for (const key of ["structured_output", "result", "response"] as const) {
    const payload = envelope[key];
    if (payload === undefined || (key === "structured_output" && payload === null)) continue;
    return key !== "structured_output" && typeof payload === "string" ? parseText(payload) : payload;
  }
  if (jsonObject(envelope.error) && (Object.hasOwn(envelope, "stats") || Object.keys(envelope).length === 1)) {
    throw new ProcessFailure("exit", { stdout: raw });
  }
  return value;
}

function matchesType(value: unknown, type: unknown): boolean {
  switch (type) {
    case "object": return jsonObject(value) !== undefined;
    case "array": return Array.isArray(value);
    case "null": return value === null;
    case "integer": return Number.isInteger(value);
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "boolean":
    case "string": return typeof value === type;
    default: return false;
  }
}

function equalJson(a: unknown, b: unknown, depth: number): boolean {
  if (depth > 64) return false;
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, i) => equalJson(item, b[i], depth + 1));
  const left = jsonObject(a);
  const right = jsonObject(b);
  return Boolean(left && right && Object.keys(left).length === Object.keys(right).length &&
    Object.entries(left).every(([key, value]) => Object.hasOwn(right, key) && equalJson(value, right[key], depth + 1)));
}

function validate(value: unknown, schema: unknown, depth: number): boolean {
  if (depth > 64 || schema === false) return false;
  if (schema === true) return true;
  const rule = jsonObject(schema);
  if (!rule) return false;
  if (rule.type !== undefined && ![rule.type].flat().some((type) => matchesType(value, type))) return false;
  if (rule.enum !== undefined && (!Array.isArray(rule.enum) || !rule.enum.some((item) => equalJson(item, value, depth)))) return false;
  if (rule.anyOf !== undefined && (!Array.isArray(rule.anyOf) || !rule.anyOf.some((branch) => validate(value, branch, depth + 1)))) return false;
  if (Array.isArray(value) && rule.items !== undefined) return value.every((item) => validate(item, rule.items, depth + 1));
  const object = jsonObject(value);
  if (!object) return true;
  if (rule.required !== undefined && (!Array.isArray(rule.required) ||
    !rule.required.every((key) => typeof key === "string" && Object.hasOwn(object, key)))) return false;
  const properties = jsonObject(rule.properties);
  return Object.entries(object).every(([key, element]) => {
    if (properties && Object.hasOwn(properties, key)) return validate(element, properties[key], depth + 1);
    return rule.additionalProperties === undefined || validate(element, rule.additionalProperties, depth + 1);
  });
}

export function validateAgainstSchema(value: unknown, schema: JsonSchema): boolean {
  return validate(value, schema, 0);
}
