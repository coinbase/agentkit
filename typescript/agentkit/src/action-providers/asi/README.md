# .asi Names Action Provider

This directory contains the **AsiActionProvider** implementation, which lets agents resolve and register **.asi names**. These are onchain names on Ethereum mainnet that resolve to an address on every EVM chain.

## Directory Structure

```
asi/
├── asiActionProvider.ts         # Main provider
├── asiActionProvider.test.ts    # Tests
├── constants.ts                 # Contract addresses and ABIs
├── schemas.ts                   # Action schemas
├── index.ts                     # Main exports
└── README.md                    # This file
```

## Actions

- `resolve_asi_name`: Resolve a .asi name to its address on an EVM chain. By default this is the wallet's network.
- `get_asi_name`: Get the verified .asi primary name of an address. By default this is the wallet's own address.
- `check_asi_name`: Check availability and the price in ETH for 1 to 10 years.
- `register_asi_name`: Register a name to the wallet. It commits, waits about 60 seconds, then registers, and points the name at the wallet on every EVM chain. This requires Ethereum mainnet.
- `set_asi_primary_name`: Make a name the wallet's primary name on every EVM chain. This requires Ethereum mainnet.

## Network Support

Reads (resolve, get and check) work from any EVM network. They read Ethereum mainnet through the wallet when the wallet is on mainnet, and otherwise through a public RPC. You can set your own RPC with `asiActionProvider({ mainnetRpcUrl })`; it must be an `https://` URL, and redirects are refused. Writes (register and set primary) require the wallet to be on `ethereum-mainnet`.

## How Resolution Works

.asi uses an ENS v1-compatible registry with its own UniversalResolver, at `0x862F5eca96515B9F53768800f03509987bf0caCA`. Resolution uses viem's standard `getEnsAddress` and `getEnsName` with that resolver address:

- On Ethereum the coin type is 60. On other EVM chains it is ENSIP-11 (`0x80000000 | chainId`), and a name falls back to its all-EVM default address (ENSIP-19).
- There is no gateway and no CCIP-Read.

## Notes

- Registered names are ERC-721 tokens owned by the wallet. The owner can wrap a name into an ERC-1155 with onchain card art at [asinames.xyz](https://asinames.xyz).
- Primary names are user-chosen strings, so they are sanitized before being returned to the agent.
- Names with any other suffix (such as `.eth`) are refused, never converted.
- `.asi` is not an ICANN top-level domain.

For more information, see [asinames.xyz](https://asinames.xyz) and the [contracts and source](https://github.com/RWA-ID/asi-names).
