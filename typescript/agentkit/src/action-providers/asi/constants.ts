import { parseAbi } from "viem";

/**
 * .asi Names contracts on Ethereum mainnet (an ENS v1 fork with its own root; `.asi` is locked to its
 * registrar). All verified on Etherscan and owned by a 2-of-3 Safe. Source: https://github.com/RWA-ID/asi-names
 */
export const ASI_UNIVERSAL_RESOLVER = "0x862F5eca96515B9F53768800f03509987bf0caCA";
export const ASI_REGISTRAR_CONTROLLER = "0xeFd488CaD139eAb30d63C7e16A286f6Afe2F26EB";
export const ASI_PUBLIC_RESOLVER = "0xf8583956Da77F2f69162056DE9c029D264dC761E";
export const ASI_DEFAULT_REVERSE_REGISTRAR = "0xBEa7cD170314A6a22FEda3547cE8FE9C57E15bf9";

/** Public mainnet RPC used for reads when the wallet is not on Ethereum mainnet. */
export const DEFAULT_MAINNET_RPC_URL = "https://ethereum-rpc.publicnode.com";

/** Timeout for each request to the mainnet RPC, in milliseconds. */
export const MAINNET_RPC_TIMEOUT_MS = 10_000;

/** ENSIP-19 all-EVM default coin type: one address record for every EVM chain. */
export const COIN_TYPE_DEFAULT_EVM = 0x80000000n;

export const SECONDS_PER_YEAR = 31_536_000n;

/** ETH sent above the quoted price to absorb oracle movement; the registrar refunds the excess. */
export const ETH_PRICE_BUFFER_PERCENT = 3n;

const registration =
  "(string label, address owner, uint256 duration, bytes32 secret, address resolver, bytes[] data, uint8 reverseRecord, bytes32 referrer)";

export const ASI_CONTROLLER_ABI = parseAbi([
  "function available(string label) view returns (bool)",
  "function rentPrice(string label, uint256 duration) view returns ((uint256 base, uint256 premium) price)",
  "function minCommitmentAge() view returns (uint256)",
  `function makeCommitment(${registration} registration) pure returns (bytes32)`,
  "function commit(bytes32 commitment)",
  `function register(${registration} registration) payable`,
]);

export const ASI_RESOLVER_ABI = parseAbi([
  "function setAddr(bytes32 node, uint256 coinType, bytes a)",
]);

export const ASI_REVERSE_REGISTRAR_ABI = parseAbi(["function setName(string name)"]);
