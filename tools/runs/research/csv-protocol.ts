import type { Operation } from '../../../apps/runs/src/domain/run/contracts/operation.types';
import type { CsvFixture, Split } from './study-protocol';
import { sha256 } from './study-protocol';

export const operations: Operation[] = [
  { code: 'validate', version: 1, parameters: { required_columns: ['item', 'price', 'category'] } },
  { code: 'filter', version: 1, parameters: { column: 'price', operator: 'GT', value: 10 } },
  { code: 'transform', version: 1, parameters: { source: 'price', target: 'amount' } },
  { code: 'export', version: 1, parameters: { delimiter: ',' } },
];

type FixtureDefinition = Omit<CsvFixture, 'uploadId'>;
export function buildFixture(
  dataset: Split,
  volume: CsvFixture['volume'],
): {
  definition: FixtureDefinition;
  input: string;
  expected: string;
} {
  const rows = volume === 'SMALL' ? 1_000 : 100_000;
  const prefix = dataset === 'CALIBRATION' ? 'C' : 'E';
  const offset = dataset === 'CALIBRATION' ? 0 : 7;
  const header = 'item,price,category\n';
  const outputHeader = 'item,amount,category\n';
  const inputRows: string[] = [];
  const retained: string[] = [];
  for (let index = 0; index < rows; index++) {
    const price = (index * 17 + offset) % 40;
    const row = `${prefix}${String(index).padStart(6, '0')},${String(price).padStart(2, '0')}.00,category-${index % 8}\n`;
    inputRows.push(row);
    if (price > 10) {
      retained.push(row);
    }
  }
  const input = header + inputRows.join('');
  const selected = retained.join('');
  const expected = outputHeader + selected;
  return {
    definition: {
      id: dataset + '-' + volume,
      split: dataset,
      volume,
      rows,
      retainedRows: retained.length,
      inputSha256: sha256(input),
      expectedSha256: sha256(expected),
      inputBytes: [
        Buffer.byteLength(input),
        Buffer.byteLength(input),
        Buffer.byteLength(header + selected),
        Buffer.byteLength(expected),
      ],
    },
    input,
    expected,
  };
}
