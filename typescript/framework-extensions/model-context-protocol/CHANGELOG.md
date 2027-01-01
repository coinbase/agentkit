# AgentKit Model Context Protocol (MCP) Extension Changelog

## 0.3.1

### Patch Changes

- [#1675](https://github.com/coinbase/agentkit/pull/1675) [`0a5c2fe`](https://github.com/coinbase/agentkit/commit/0a5c2febd117ffdefa9aaa791ecd31aee1f4ab86) Thanks [@burrows99](https://github.com/burrows99)! - Fixed `getMcpTools` throwing "cannot be represented in JSON Schema" when an action schema uses a transform or a custom type (pyth, x402, CDP swap, erc8004, wow and others), by building tool input schemas from the input side of the schema

## 0.3.0

### Minor Changes

- [#1021](https://github.com/coinbase/agentkit/pull/1021) [`1da829e`](https://github.com/coinbase/agentkit/commit/1da829e006f8b7e7811e43490e6fe423b4650736) Thanks [@phdargen](https://github.com/phdargen)! - Upgraded to zod v4, langchain v1 and vercel ai sdk v6

## [0.2.0] - 2025-03-08

### Minor Changes

- Moved `@coinbase/agentkit` to peerDependencies

## [0.1.0] - 2025-02-28

### Added

- Initial Release of AgentKit Model Context Protocol Extension
