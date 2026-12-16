export function formatCost(nano: bigint): string {
  const scale = 1_000_000_000n;
  return (nano / scale).toString() + '.' + (nano % scale).toString().padStart(9, '0');
}
