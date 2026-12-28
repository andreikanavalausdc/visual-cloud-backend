import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parse } from 'csv-parse/sync';

import limits from '../apps/uploads/src/domain/upload/constants/upload.constants.js';
import errors from '../apps/uploads/src/domain/upload/exceptions/upload.error.js';
import converter from '../apps/uploads/src/domain/upload/helpers/json-to-csv.helper.js';
import validator from '../apps/uploads/src/domain/upload/helpers/validate-csv.helper.js';

function convert(json: string): Buffer {
  const csv = converter.jsonToCsv(Buffer.from(json));
  validator.validateCsv(csv);
  return csv;
}

function rejected(json: string | Buffer, code = 'INVALID_JSON') {
  const bytes = typeof json === 'string' ? Buffer.from(json) : json;
  assert.throws(
    () => converter.jsonToCsv(bytes),
    (e: unknown) => e instanceof errors.UploadError && e.code === code,
  );
}

await test('preserves first-row key order, numeric names, record order and number spellings', () => {
  const json =
    '\uFEFF \t[\n' +
    '{"10": true, "2":9007199254740993, "amount" : 10.0100,"__proto__":"A"},\r\n' +
    '{"__proto__":"B", "amount":-1.0E+03,"2":-0,"10": false} ]\t\r\n';
  assert.equal(
    convert(json).toString(),
    '10,2,amount,__proto__\ntrue,9007199254740993,10.0100,A\nfalse,-0,-1.0E+03,B\n',
  );
});

await test('round trips escaped names, UTF-8, CSV delimiters, quotes, backslashes and multiline cells', () => {
  const names = ['\uFEFFitem', 'a,b', 'quote"', 'line\nbreak', 'name'];
  const values = ['Москва 🍎', '12,34', '""\\', '\n\r\n\r', ''];
  const json = JSON.stringify([Object.fromEntries(names.map((name, i) => [name, values[i]]))]);
  const csv = convert(json);
  assert.deepEqual(parse(csv, { record_delimiter: ['\r\n', '\n'], skip_empty_lines: true }), [names, values]);
  assert.equal(convert('[{"name":""},{"\\u006eame":"\\uD83C\\uDF4E"}]').toString(), 'name\n""\n🍎\n');
});

await test('rejects invalid UTF-8, double BOM, NUL, lone surrogates and malformed JSON strings', () => {
  rejected(Buffer.concat([Buffer.from('[{"x":"'), Buffer.from([0xc3, 0x28]), Buffer.from('"}]')]));
  for (const json of [
    '\uFEFF\uFEFF[{"a":1}]',
    '[{"x":"\\u0000"}]',
    '[{"\\u0000":1}]',
    '[{"x":"\\ud800"}]',
    '[{"\\udc00":1}]',
    '[{"a":"\\q"}]',
    '[{"a":"\\uZZZZ"}]',
    '[{"a":"a\nb"}]',
    '[{"a":"unfinished',
    '[{"a":"\\',
  ])
    rejected(json);
});

await test('requires a nonempty array of nonempty flat records with a consistent unique schema', () => {
  for (const json of [
    '',
    'null',
    '{}',
    '[]',
    '[{}]',
    '[1]',
    '[false]',
    '["text"]',
    '[null]',
    '[[]]',
    '[{"":1}]',
    '[{"a":null}]',
    '[{"a":[]}]',
    '[{"a":{}}]',
    '[{"a":1,"a":2}]',
    '[{"a":1,"\\u0061":2}]',
    '[{"a":1},{"a":2,"a":3}]',
    '[{"a":1},{"b":2}]',
    '[{"a":1},{"a":2,"b":3}]',
    '[{"a":1,"b":2},{"a":3}]',
    '[{"a":1,"b":2,"c":3},{"c":4,"a":5}]',
    '[{"a":1},{}]',
    '['.repeat(100_000),
  ])
    rejected(json);
});

await test('rejects invalid tokens, nonfinite numbers, extra separators and trailing content', () => {
  for (const token of ['NaN', 'Infinity', '-1e309', '+1', '.5', '01', '-01', '1.', '1e-', '1E', 'truex', 'FALSE']) {
    rejected('[{"a":' + token + '}]');
  }
  for (const json of [
    '[{"a"1}]',
    '[{a:1}]',
    '[{"a":1,}]',
    '[{"a":1},]',
    '[{"a":1}{}]',
    '[{"a":1}',
    '[{"a":1}][]',
    '[{"a":1}]//',
    '[{"a":1}]\u00A0',
    '[{"a":\u000b1}]',
  ])
    rejected(json);
});

await test('enforces the source byte limit and handles a quote-heavy field at exactly 10 MiB', () => {
  const overhead = Buffer.byteLength('[{"x":""}]');
  const count = (limits.maxUploadBytes - overhead) / 2;
  const source = Buffer.from('[{"x":"' + '\\"'.repeat(count) + '"}]');
  assert.equal(source.length, limits.maxUploadBytes);
  const csv = converter.jsonToCsv(source);
  assert.equal(csv.length, count * 2 + 5);
  assert.equal(csv.subarray(0, 5).toString(), 'x\n"""');
  assert.equal(csv.subarray(-3).toString(), '""\n');
  rejected(Buffer.concat([source, Buffer.from(' ')]), 'UPLOAD_TOO_LARGE');
});

await test('converts 100,000 rows without retaining an array of parsed objects', () => {
  const count = 100_000;
  const json = '[' + '{"item":"A","price":11},'.repeat(count - 1) + '{"price":12,"item":"B"}]';
  const csv = converter.jsonToCsv(Buffer.from(json));
  assert.equal(csv.length, 'item,price\n'.length + 5 * count);
  assert.equal(csv.subarray(-10).toString(), 'A,11\nB,12\n');
});
