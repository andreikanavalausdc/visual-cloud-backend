import type { JsonValue, Parameters } from '../contracts/workflow.types';
import type { GraphIssue } from '../exceptions/workflow.error';

function isObject(value: JsonValue | undefined): value is Parameters {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function childPath(path: string, key: string): string {
  return /^[a-zA-Z_][a-zA-Z_0-9]*$/.test(key) ? path + '.' + key : path + '[' + JSON.stringify(key) + ']';
}

export function validateParameters(value: JsonValue, schema: Parameters, path: string): GraphIssue[] {
  const invalid = (message: string, field = path): GraphIssue => ({ path: field, code: 'PARAMETER_INVALID', message });
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    return [invalid('Value is not one of the allowed options')];
  }

  switch (schema.type) {
    case 'object': {
      if (!isObject(value)) {
        return [invalid('Expected an object')];
      }
      const errors: GraphIssue[] = [];
      const properties = isObject(schema.properties) ? schema.properties : {};
      if (Array.isArray(schema.required)) {
        for (const key of schema.required) {
          if (typeof key === 'string' && !Object.hasOwn(value, key)) {
            errors.push(invalid('Required parameter is missing', childPath(path, key)));
          }
        }
      }
      for (const [key, item] of Object.entries(value)) {
        const rule = properties[key];
        if (Object.hasOwn(properties, key) && isObject(rule)) {
          errors.push(...validateParameters(item, rule, childPath(path, key)));
        } else if (schema.additionalProperties === false) {
          errors.push(invalid('Unknown parameter', childPath(path, key)));
        }
      }
      const distinct = schema['x-distinctProperties'];
      if (Array.isArray(distinct)) {
        const seen = new Set<JsonValue>();
        for (const key of distinct) {
          if (typeof key === 'string' && Object.hasOwn(value, key)) {
            const item = value[key];
            if (item !== undefined && seen.has(item)) {
              errors.push(invalid('Values must be distinct', childPath(path, key)));
            }
            if (item !== undefined) {
              seen.add(item);
            }
          }
        }
      }
      return errors;
    }
    case 'array': {
      const minItems = typeof schema.minItems === 'number' ? schema.minItems : 0;
      if (!Array.isArray(value) || value.length < minItems) {
        return [invalid('Expected an array with at least ' + minItems + ' item(s)')];
      }
      const items = schema.items;
      return isObject(items)
        ? value.flatMap((item, index) => validateParameters(item, items, path + '[' + index + ']'))
        : [];
    }
    case 'string':
      return typeof value === 'string' &&
        !value.includes('\0') &&
        !/\p{Surrogate}/u.test(value) &&
        (typeof schema.minLength !== 'number' || [...value].length >= schema.minLength)
        ? []
        : [invalid('Expected a string that meets the length requirement')];
    case 'integer':
    case 'number':
      return typeof value === 'number' &&
        Number.isFinite(value) &&
        (schema.type !== 'integer' || Number.isInteger(value)) &&
        (typeof schema.minimum !== 'number' || value >= schema.minimum) &&
        (typeof schema.maximum !== 'number' || value <= schema.maximum)
        ? []
        : [invalid('Expected a number that meets the operation requirements')];
    case 'boolean':
      return typeof value === 'boolean' ? [] : [invalid('Expected a boolean')];
    default:
      return [];
  }
}
