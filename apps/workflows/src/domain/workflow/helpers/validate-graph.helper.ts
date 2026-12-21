import { exportParameters, resizeParameters } from '../../../../../../libs/shared/src/contracts/image.contract';
import type { GraphInput, OperationVersion, Parameters } from '../contracts/workflow.types';
import type { GraphIssue } from '../exceptions/workflow.error';
import { GraphValidationError } from '../exceptions/workflow.error';
import { validateParameters } from './validate-parameters.helper';

export const maxGraphNodes = 30;

export function validateGraph(graph: GraphInput, operations: OperationVersion[]): void {
  if (graph.nodes.length === 0 || graph.nodes.length > maxGraphNodes) {
    const extra = graph.nodes[maxGraphNodes];
    throw new GraphValidationError('GRAPH_INVALID', [
      {
        path: extra === undefined ? 'graph.nodes' : 'graph.nodes[' + maxGraphNodes + ']',
        code: 'GRAPH_SIZE_INVALID',
        message: 'A workflow must contain between 1 and 30 blocks',
        nodeClientId: extra?.clientId,
      },
    ]);
  }

  const operationById = new Map(operations.map((operation) => [operation.id, operation]));
  const nodes = new Map<string, { index: number; operation?: OperationVersion }>();
  const issues: GraphIssue[] = [];
  const parameterIssues: GraphIssue[] = [];
  for (const [index, node] of graph.nodes.entries()) {
    const path = 'graph.nodes[' + index + ']';
    const operation = operationById.get(node.operationVersionId);
    if (nodes.has(node.clientId)) {
      issues.push({
        path: path + '.client_id',
        code: 'DUPLICATE_NODE',
        message: 'Block ID must be unique',
        nodeClientId: node.clientId,
      });
    }
    nodes.set(node.clientId, { index, operation });
    if (operation === undefined) {
      issues.push({
        path: path + '.operation_version_id',
        code: 'OPERATION_UNAVAILABLE',
        message: 'Operation version is unavailable',
        nodeClientId: node.clientId,
      });
    } else {
      if (
        operation.inputKind !== operation.outputKind ||
        (operation.inputKind !== 'CSV' &&
          !(
            operation.inputKind === 'IMAGE' &&
            operation.version === 1 &&
            ['resize', 'export'].includes(operation.code)
          ))
      ) {
        issues.push({
          path: path + '.operation_version_id',
          code: 'OPERATION_UNAVAILABLE',
          message: 'Unsupported operation version',
          nodeClientId: node.clientId,
        });
      }
      const parameterPath = path + '.parameters';
      const imageSchema =
        operation.inputKind === 'IMAGE' && operation.version === 1
          ? operation.code === 'resize'
            ? resizeParameters
            : operation.code === 'export'
              ? exportParameters
              : null
          : null;
      const result = imageSchema?.safeParse(node.parameters);
      const invalid = result
        ? (result.error?.issues.flatMap((issue) =>
            issue.code === 'unrecognized_keys'
              ? issue.keys.map((key) => ({
                  code: 'PARAMETER_INVALID',
                  message: issue.message,
                  path: parameterPath + '.' + key,
                }))
              : [{ code: 'PARAMETER_INVALID', message: issue.message, path: [parameterPath, ...issue.path].join('.') }],
          ) ?? [])
        : validateParameters(node.parameters, operation.parameterContract, parameterPath);
      for (const issue of invalid) parameterIssues.push({ ...issue, nodeClientId: node.clientId });
    }
  }

  // A sequential graph has at most one incoming and one outgoing edge per node.
  const next = new Map<string, string>();
  const incoming = new Set<string>();
  for (const [index, edge] of graph.edges.entries()) {
    const { sourceClientId: source, targetClientId: target } = edge;
    const sourceNode = nodes.get(source);
    const targetNode = nodes.get(target);
    const path = 'graph.edges[' + index + ']';
    if (sourceNode === undefined || targetNode === undefined) {
      issues.push({ path, code: 'EDGE_NODE_UNAVAILABLE', message: 'Connection references an unknown block', edge });
      continue;
    }
    if (
      sourceNode.operation &&
      targetNode.operation &&
      sourceNode.operation.outputKind !== targetNode.operation.inputKind
    ) {
      issues.push({ path, code: 'INCOMPATIBLE_CONNECTION', message: 'Block output and input types differ', edge });
    }
    if (next.has(source) || incoming.has(target)) {
      issues.push({
        path,
        code: 'NON_SEQUENTIAL_CONNECTION',
        message: 'Only one connection per input and output is allowed',
        edge,
      });
      continue;
    }
    let descendant: string | undefined = target;
    while (descendant !== undefined && descendant !== source) {
      descendant = next.get(descendant);
    }
    if (descendant === source) {
      issues.push({ path, code: 'CYCLE_DETECTED', message: 'Connection creates a cycle', edge });
      continue;
    }
    next.set(source, target);
    incoming.add(target);
  }

  if (issues.length === 0 && next.size !== nodes.size - 1) {
    const roots = [...nodes].filter(([clientId]) => !incoming.has(clientId));
    for (const [clientId, { index }] of roots) {
      issues.push({
        path: 'graph.nodes[' + index + ']',
        code: 'DISCONNECTED_GRAPH',
        message: 'All blocks must belong to one connected chain',
        nodeClientId: clientId,
      });
    }
  }
  if (issues.length > 0) {
    throw new GraphValidationError('GRAPH_INVALID', [...issues, ...parameterIssues]);
  }
  if (parameterIssues.length > 0) {
    throw new GraphValidationError('PARAMETERS_INVALID', parameterIssues);
  }
}

export function asParameters(value: GraphInput['nodes'][number]['parameters']): Parameters {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value;
  }
  throw new Error('Validated parameters must be an object');
}
