/**
 * Type-only entry point (`@tasks/rpc/types`): the wire types and the derived
 * per-verb contract, with no runtime exports, so a browser bundle can
 * `import type` from it without pulling in the verb table or any server code.
 */
export type { HelloResult, ContractVersions, RpcErrorCode, RpcRequest, RpcResponse, RpcWireError } from './protocol.js';
export type { RpcOutcome, FanoutEntry, FanoutResult, FanoutSkip, Wire, VerbMethod, FanoutMethod, VerbMode, VerbParams, VerbResult, VerbContract } from './verbs.js';
