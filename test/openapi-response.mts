import assert from 'node:assert/strict';

import { z } from 'zod';

const schema = z.looseObject({
  type: z.enum(['object', 'array', 'string', 'number', 'integer', 'boolean']).optional(),
  nullable: z.boolean().optional(),
  enum: z.unknown().array().optional(),
  oneOf: z.unknown().array().optional(),
  properties: z.record(z.string(), z.unknown()).optional(),
  required: z.string().array().optional(),
  additionalProperties: z.boolean().optional(),
  items: z.unknown().optional(),
});

export async function readOpenApi(origin: string) {
  const response = await fetch(new URL('/swagger/json', origin));
  assert.equal(response.status, 200);
  return z.object({ paths: z.record(z.string(), z.unknown()) }).parse(await response.json()).paths;
}

export function responseSchema(
  paths: Record<string, unknown>,
  path: string,
  method: 'get' | 'post',
  status: number,
): unknown {
  const response = z
    .record(
      z.string(),
      z.object({
        responses: z.record(
          z.string(),
          z
            .object({ content: z.record(z.string(), z.object({ schema: z.record(z.string(), z.unknown()) })) })
            .partial(),
        ),
      }),
    )
    .parse(paths[path])[method]?.responses[status];
  const documented = response?.content?.['application/json']?.schema;
  assert.ok(documented, 'Missing OpenAPI response ' + method + ' ' + path + ' ' + status);
  return documented;
}

export function assertResponse(contract: unknown, body: unknown, path = '$'): void {
  const rule = schema.parse(contract);
  if (rule.enum)
    assert.ok(
      rule.enum.some((item) => Object.is(item, body)),
      path + ' has an invalid enum value',
    );
  if (body === null && rule.nullable) return;
  if (rule.oneOf) {
    const matches = rule.oneOf.filter((item) => {
      try {
        assertResponse(item, body, path);
        return true;
      } catch {
        return false;
      }
    });
    assert.equal(matches.length, 1, path + ' must match one response variant');
  }
  switch (rule.type) {
    case 'object': {
      const obj = z.record(z.string(), z.unknown()).parse(body);
      for (const field of rule.required ?? []) assert.ok(Object.hasOwn(obj, field), path + '.' + field + ' is missing');
      for (const [field, value] of Object.entries(obj)) {
        const prop = rule.properties?.[field];
        if (prop) assertResponse(prop, value, path + '.' + field);
        else assert.notEqual(rule.additionalProperties, false, path + '.' + field + ' is undocumented');
      }
      break;
    }
    case 'array':
      assert.ok(Array.isArray(body), path + ' must be an array');
      for (const [index, value] of body.entries()) assertResponse(rule.items, value, path + '[' + index + ']');
      break;
    case 'integer':
      assert.ok(Number.isInteger(body), path + ' must be an integer');
      break;
    case 'string':
    case 'number':
    case 'boolean':
      assert.equal(typeof body, rule.type, path);
      break;
  }
}
