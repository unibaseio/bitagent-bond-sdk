import { randomBytes } from 'crypto';
import { bytesToHex, getAddress, hexToBytes, hexToString, keccak256, numberToHex, stringToHex, Address } from 'viem';
import { getBitAgentContractAddress, SdkSupportedChainIds, TokenType, Version } from '../constants/contracts';

// our test code uses web3 library's soliditySha3 method
// below is our code to generate the same hash using "viem" library
// https://github.com/web3/web3.js/blob/f860b0481d7c1ef09ddaeb33098b2253ca694150/packages/web3-utils/src/hash.ts#L346C17-L346C17
//
// Salt formula (must match MCV2_Bond._clone) since v3.1.1-v4-chainid-salt:
//   keccak256(abi.encodePacked(creator, symbol, bondAddress, block.chainid))
// `block.chainid` is a uint256, so encodePacked emits 32 bytes big-endian.
export function computeCreate2Address(
  chainId: number,
  tokenType: TokenType,
  tokenSymbol: string,
  creator: Address,
  version: Version,
) {
  const bondAddress = getBitAgentContractAddress('BOND', chainId as SdkSupportedChainIds, version);
  const tokenImplementation = getBitAgentContractAddress(
    tokenType === 'ERC20' ? 'ERC20' : 'ERC1155',
    chainId as SdkSupportedChainIds,
    version,
  );
  const hexedSymbol = stringToHex(tokenSymbol);
  // uint256 chainId, packed as 32-byte big-endian to match abi.encodePacked(uint256).
  const hexedChainId = numberToHex(BigInt(chainId), { size: 32 });

  const packed: `0x${string}` = `0x${[creator, hexedSymbol, bondAddress, hexedChainId]
    .map((x) => x?.replace('0x', ''))
    .join('')
    .toLowerCase()}`;

  const salt = keccak256(packed);

  const creationCode = [
    '0x3d602d80600a3d3981f3363d3d373d3d3d363d73',
    tokenImplementation?.replace(/0x/, '').toLowerCase(),
    '5af43d82803e903d91602b57fd5bf3',
  ].join('') as `0x${string}`;

  const params: `0x${string}` = `0x${['ff', bondAddress, salt, keccak256(creationCode)]
    .map((x) => x?.replace(/0x/, ''))
    .join('')}`;

  const hexed = hexToBytes(params);
  const hash = keccak256(hexed);
  const address = getAddress(`0x${hash.slice(-40)}`);

  return address;
}

export function createRandomAddress() {
  const randBytes = randomBytes(20);
  return bytesToHex(randBytes);
}

// ---------------------------------------------------------------------------
// B20 (Base-native token standard) address support.
//
// B20 tokens are precompiles created via the B20Factory, NOT ERC-1167 CREATE2
// clones — their address cannot be derived off-chain like computeCreate2Address.
// The factory exposes `getB20Address(variant, sender, salt)` as a view function,
// which we read on-chain. `sender` is the account that calls createB20 (i.e. the
// Bond), and `salt` must match BitAgentB20Bond.createToken:
//   keccak256(abi.encodePacked(creator, symbol, block.chainid))   // no bond addr
// ---------------------------------------------------------------------------

export const B20_FACTORY_ADDRESS = '0xB20f000000000000000000000000000000000000' as const;

// B20Variant.ASSET == 0 (the variant BitAgentB20Bond launches).
export const B20_ASSET_VARIANT = 0 as const;

// Versions whose BOND is a B20 bond (token addresses resolved on-chain).
const B20_VERSIONS: ReadonlySet<Version> = new Set<Version>(['b20-1.0.0']);

export function isB20Version(version: Version): boolean {
  return B20_VERSIONS.has(version);
}

export const B20_FACTORY_ABI = [
  {
    type: 'function',
    name: 'getB20Address',
    stateMutability: 'view',
    inputs: [
      { name: 'variant', type: 'uint8' },
      { name: 'sender', type: 'address' },
      { name: 'salt', type: 'bytes32' },
    ],
    outputs: [{ name: '', type: 'address' }],
  },
] as const;

/// Salt matching BitAgentB20Bond.createToken: keccak256(abi.encodePacked(creator, symbol, chainId)).
export function computeB20Salt(chainId: number, tokenSymbol: string, creator: Address): `0x${string}` {
  const hexedSymbol = stringToHex(tokenSymbol);
  const hexedChainId = numberToHex(BigInt(chainId), { size: 32 });
  const packed: `0x${string}` = `0x${[creator, hexedSymbol, hexedChainId]
    .map((x) => x?.replace('0x', ''))
    .join('')
    .toLowerCase()}`;
  return keccak256(packed);
}
