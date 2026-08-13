# BitAgent Bond Contract SDK

The BitAgent SDK lets you interact with BitAgent's **Bond (bonding curve) contracts**: create tokens, buy, sell, and price trades.
Every token's price is determined by a **step price curve** fixed at creation time — no market maker needed, trades settle on-chain.

📖 Also available as a guide in the platform docs: **[BitAgent Docs — Bond SDK](https://unibaseio.gitbook.io/bitagent-docs/build/bond-sdk)**

---

## Table of Contents

- [Installation](#installation)
- [Getting Started: Initializing Clients](#getting-started-initializing-clients)
- [createToken: Creating a Token](#createtoken-creating-a-token)
  - [Core Concepts](#core-concepts)
  - [Example 1: Simplest linear-curve ERC20 via curveData](#example-1-simplest-linear-curve-erc20-via-curvedata)
  - [Example 2: Exponential curve + creator allocation + custom royalties](#example-2-exponential-curve--creator-allocation--custom-royalties)
  - [Example 3: Manual per-step pricing via stepData](#example-3-manual-per-step-pricing-via-stepdata)
  - [Example 4: Creating an ERC1155 NFT (with metadata)](#example-4-creating-an-erc1155-nft-with-metadata)
  - [Lifecycle Callbacks](#lifecycle-callbacks)
- [getAmountOut: Estimate output from a given input](#getamountout-estimate-output-from-a-given-input)
- [getAmountIn: Estimate input from a given output](#getamountin-estimate-input-from-a-given-output)
- [Trade: Buy / Sell](#trade-buy--sell)
- [Quote](#quote)

---

## Installation

Install directly from the GitHub repository (the compiled `dist/` is committed, so no build step is required):

```bash
# yarn
yarn add https://github.com/unibaseio/bitagent-bond-sdk

# npm
npm install https://github.com/unibaseio/bitagent-bond-sdk

# bun
bun add https://github.com/unibaseio/bitagent-bond-sdk
```

To pin a specific branch, tag, or commit, append `#<ref>`:

```bash
yarn add https://github.com/unibaseio/bitagent-bond-sdk#main
```

The SDK has a peer dependency on [`viem`](https://viem.sh), so make sure it is installed in your project:

```bash
yarn add viem
```

---

## Getting Started: Initializing Clients

The SDK works through a chained API: first inject viem's `walletClient` (for signing / write transactions) and/or `publicClient` (for reading the chain),
then select the chain and contract version with `.network(chainId, version)`, and finally get a token handle with `.token(symbolOrAddress, creator)`.

```js
import { createPublicClient, createWalletClient, http, custom } from 'viem';
import { bsc } from 'viem/chains';
import { bitagent } from '@bitagent/sdk';

// Read-only: on-chain pricing, querying token info
const publicClient = createPublicClient({
  chain: bsc,
  transport: http(),
});

// Read-write: create tokens, buy/sell (use window.ethereum in browsers; a private-key account on the backend)
const walletClient = createWalletClient({
  chain: bsc,
  transport: custom(window.ethereum),
});
```

> Notes:
> - `publicClient` is used for **read operations** such as `getDetail` / `getBuyEstimation`.
> - `walletClient` is used for **write operations** such as `create` / `buy` / `sell`; it determines the transaction sender (i.e. the `creator`).
> - The second argument to `.network()` is the contract version, defaulting to `'0.1.0'` — you usually don't need to pass it.

---

## createToken: Creating a Token

`createToken` is the entry point for creating a brand-new token and binding it to a Bond price curve in a single transaction.
In the SDK it is called via `.token(symbol, creator).create({...})` (for NFTs, use `.nft(...).create({...})`).

On creation, the SDK will:
1. Pre-compute the token address via **CREATE2** from `symbol + creator` (so you know the address before deploying);
2. Check whether that address already exists (throws `TokenAlreadyExistsError` if it does);
3. Convert your `curveData` or `stepData` into the on-chain `stepRanges` / `stepPrices`;
4. Read the on-chain `creationFee` and send it as the transaction `value`.

### Core Concepts

| Field | Meaning |
| --- | --- |
| `name` / `symbol` | Token name and symbol. `symbol` participates in the CREATE2 address calculation and **must be unique per creator**. |
| `agentHash` | A `bytes32` identifier of the Agent bound to this token (the hash of off-chain metadata). |
| `reserveToken` | The reserve token `{ address, decimals }` — i.e. what currency buyers use to buy your token (e.g. WBNB / USDT). |
| `buyRoyalty` / `sellRoyalty` | Buy/sell fee, as a **percent** (`1` = 1%, the BitAgent platform default). The SDK multiplies by `100` into the contract's basis-point field, so `1` becomes `100` bp = 1%. The parameter default is `0.03` (= 0.03%), so pass this explicitly. |
| `curveData` | Lets the SDK **auto-generate** the price curve (see below). Mutually exclusive with `stepData`. |
| `stepData` | **Manually specify** each price segment. Mutually exclusive with `curveData`. |

Fields of `curveData`:

| Field | Meaning |
| --- | --- |
| `curveType` | Curve shape: `'LINEAR'` \| `'EXPONENTIAL'` \| `'LOGARITHMIC'` \| `'FLAT'`. |
| `stepCount` | How many segments to discretize the curve into (more segments = smoother but higher gas). `FLAT` is fixed at 1 segment. |
| `maxSupply` | Maximum supply (no more can be minted once reached). |
| `initialMintingPrice` | Price of the first token (denominated in `reserveToken`). |
| `finalMintingPrice` | Price when `maxSupply` is reached. |
| `creatorAllocation` | Optional. Amount reserved for the creator, minted to them at price 0. Cannot exceed `maxSupply`. |

> ⚠️ You **must provide exactly one** of `curveData` and `stepData`. Passing both is rejected by the type system; passing neither throws `CreationError`.

---

### Example 1: Simplest linear-curve ERC20 via curveData

The most common usage: let the SDK auto-generate a curve that rises linearly from `initialMintingPrice` to `finalMintingPrice`.

```js
const creator = walletClient.account.address; // the token creator's address

await bitagent
  .withWalletClient(walletClient)
  .withPublicClient(publicClient)
  .network('bnbchain') // or pass a chainId, e.g. 56
  .token('ALICE', creator)
  .create({
    name: 'Alice Token',
    agentHash: '0x0000000000000000000000000000000000000000000000000000000000000000',
    reserveToken: {
      address: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c', // WBNB
      decimals: 18,
    },
    curveData: {
      curveType: 'LINEAR',
      stepCount: 10,        // split the curve into 10 segments
      maxSupply: 10_000,    // mint at most 10,000 tokens
      initialMintingPrice: 0.01, // first token costs 0.01 WBNB
      finalMintingPrice: 1,      // the 10,000th token costs 1 WBNB
    },
    onSuccess: (receipt) => console.log('Confirmed:', receipt.transactionHash),
    onError: (err) => console.error('Creation failed:', err),
  });
```

**Explanation:**

- `.token('ALICE', creator)` does not "read" an existing token — it pre-computes the future token address from `symbol + creator`. So you can obtain the address before creation.
- No `buyRoyalty` / `sellRoyalty` were passed, so both default to `0.03` (3%).
- Price rises linearly with supply: earlier buyers pay less, later buyers pay more — this is the core property of a bonding curve.
- Here `agentHash` is an all-zero placeholder; fill in the corresponding `bytes32` hash when wiring up a real Agent.

---

### Example 2: Exponential curve + creator allocation + custom royalties

If you want very low early prices with a steep later ramp-up, use `EXPONENTIAL`; you can also reserve a free allocation for yourself and customize the fees.

```js
await bitagent
  .withWalletClient(walletClient)
  .withPublicClient(publicClient)
  .network('bnbchain')
  .token('AGENT', creator)
  .create({
    name: 'Agent Coin',
    agentHash: '0xabc...def', // 32-byte hash of the Agent metadata
    reserveToken: {
      address: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c', // WBNB
      decimals: 18,
    },
    buyRoyalty: 0.01,  // 1% buy fee
    sellRoyalty: 0.02, // 2% sell fee
    curveData: {
      curveType: 'EXPONENTIAL',
      stepCount: 30,             // more segments → closer to a true exponential
      maxSupply: 1_000_000,
      initialMintingPrice: 0.0001,
      finalMintingPrice: 5,
      creatorAllocation: 50_000, // reserve 50,000 tokens for the creator (minted at 0 cost)
    },
    onSignatureRequest: () => console.log('Please confirm the signature in your wallet…'),
    onSuccess: (receipt) => console.log('Created:', receipt.transactionHash),
  });
```

**Explanation:**

- An `EXPONENTIAL` curve is extremely cheap early and ramps up steeply later — good for "early bird" incentives.
- `creatorAllocation: 50_000` reserves 50,000 tokens for the creator; this portion is placed in the **first segment at price 0**, so the creator gets it at essentially zero cost. The SDK validates that `creatorAllocation <= maxSupply`, otherwise it throws.
- `buyRoyalty` / `sellRoyalty` are expressed as decimal ratios; stored as integers on-chain, the SDK converts `0.01` to `1` (i.e. `×100`).
- A larger `stepCount` writes more steps on-chain and therefore costs more gas to create — you must trade off "smoothness" against "cost".

---

### Example 3: Manual per-step pricing via stepData

When you want full control over the price steps (e.g. tiered pricing), skip `curveData` and use `stepData` to specify, for each segment, the "supply it reaches" and "the price of that segment".

```js
await bitagent
  .withWalletClient(walletClient)
  .withPublicClient(publicClient)
  .network('bnbchain')
  .token('BOB', creator)
  .create({
    name: 'Bob Token',
    agentHash: '0x0000000000000000000000000000000000000000000000000000000000000000',
    reserveToken: {
      address: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c',
      decimals: 18,
    },
    stepData: [
      { rangeTo: 100,    price: 1 }, // supply 0    → 100   , unit price 1
      { rangeTo: 1_000,  price: 2 }, // supply 100  → 1000  , unit price 2
      { rangeTo: 10_000, price: 3 }, // supply 1000 → 10000 , unit price 3
    ],
    onSuccess: (receipt) => console.log('Created:', receipt.transactionHash),
  });
```

**Explanation:**

- `stepData` is an **ascending** array: `rangeTo` is the cumulative supply this segment extends to, and `price` is the unit price for that segment (denominated in `reserveToken`).
- The example means: the first 100 tokens cost 1 each, tokens 100–1000 cost 2 each, tokens 1000–10000 cost 3 each. `maxSupply` is automatically taken from the last segment's `rangeTo` (10000).
- The SDK merges adjacent segments with **equal prices** and validates the data (`rangeTo` and `price` cannot be negative or `NaN`); invalid data throws `CreationError`.
- When using `stepData`, do not also pass `curveData` — the two are mutually exclusive.

---

### Example 4: Creating an ERC1155 NFT (with metadata)

NFTs use `.nft(...)` instead of `.token(...)`, and must additionally provide a `metadataUrl` (IPFS or HTTP). The rest of the `curveData` / `stepData` usage is identical to ERC20.

```js
// 1) First upload the metadata to IPFS (optional — skip if you already have a URL)
const metadataUrl = await bitagent.ipfs.uploadMetadata({
  // your PINATA / IPFS API key and metadata fields
  // ...
});

// 2) Create the NFT
await bitagent
  .withWalletClient(walletClient)
  .withPublicClient(publicClient)
  .network('bnbchain')
  .nft('AGENTNFT', creator)
  .create({
    name: 'Agent NFT',
    agentHash: '0x0000000000000000000000000000000000000000000000000000000000000000',
    reserveToken: {
      address: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c',
      decimals: 18,
    },
    metadataUrl, // 'ipfs://...' or 'https://...', required for ERC1155
    curveData: {
      curveType: 'LINEAR',
      stepCount: 5,
      maxSupply: 1_000,
      initialMintingPrice: 0.1,
      finalMintingPrice: 1,
    },
    onSuccess: (receipt) => console.log('NFT created:', receipt.transactionHash),
  });
```

**Explanation:**

- ERC1155 is "multiple fungible copies of an NFT", so the bonding curve applies the same way: `maxSupply` is the maximum number of copies that can be minted of this NFT.
- `metadataUrl` is **required** for ERC1155; if it starts with `ipfs://`, the SDK validates the hash.
- Special case: when `maxSupply === 1` (a one-of-a-kind NFT), the SDK collapses the curve to a single price of `finalMintingPrice`.
- NFT supply is counted in whole units (decimals = 0), whereas ERC20 uses 18 decimals — the SDK handles this distinction automatically.

---

### Lifecycle Callbacks

`create` (as well as `buy` / `sell`) accept a set of optional callbacks to notify you at each stage of the transaction:

```js
.create({
  /* ...params... */
  debug: (simulationArgs) => console.log('Simulation args:', simulationArgs), // inputs to the pre-flight simulate
  onSignatureRequest: () => console.log('Waiting for the user to sign in their wallet'),
  onSigned: (txHash) => console.log('Signed, tx:', txHash),
  onSuccess: (receipt) => console.log('Success, block:', receipt.blockNumber),
  onError: (error) => console.error('Error:', error),
});
```

| Callback | When it fires |
| --- | --- |
| `debug` | During the simulate stage, giving you the `args` / `functionName` / `address` about to be sent — handy for debugging parameters. |
| `onSignatureRequest` | When the wallet pops up and waits for the user to sign. |
| `onSigned` | After the user signs and the transaction is broadcast; returns the transaction hash. |
| `onSuccess` | When the transaction is mined successfully; returns the `TransactionReceipt`. |
| `onError` | On error at any stage. Note: `create` already wraps everything in `try/catch`, so errors go to `onError` rather than being thrown. |

---

## getAmountOut: Estimate output from a given input

"If I spend X reserve tokens, how many tokens do I get?" or "If I sell X tokens, how many reserve tokens do I get back?"

```js
const getAmountOut = async (input: TradeArgs) => {
  const publicClient = createPublicClient({
    chain: extractChain({
      chains,
      id: input.chainId as SupportedChainIds,
    }),
    transport: http(),
  });
  const Token = bitagent
    .withPublicClient(publicClient)
    .network(
      input.chainId as SupportedChainIds,
      input.version as Version
    )
    .token(input.token, input.creator);
  const tokenData = await Token.getDetail();
  const multiFactor = parseEther('1');
  const amount =
    input.side === 'buy'
      ? binaryReverseMint({
          reserveAmount: wei(input.amount),
          bondSteps: tokenData.steps,
          currentSupply: tokenData.info.currentSupply,
          maxSupply: tokenData.info.maxSupply,
          multiFactor,
          mintRoyalty: tokenData.mintRoyalty,
          slippage: 0,
        })
      : (await Token.getSellEstimation(wei(input.amount)))[0];
  return amount;
};
```

**Explanation:**

- The input is the "amount spent/sold"; the output is the "amount received".
- `buy` direction: given the reserve amount you put in, `binaryReverseMint` binary-searches backwards to find how many tokens can be minted (since the price varies with supply, it can't be divided directly).
- `sell` direction: calls the on-chain `getSellEstimation` directly to get the reserve tokens you'd get back.
- `getDetail()` fetches the curve `steps`, current/max supply, fees, and everything else needed for pricing in one call.

---

## getAmountIn: Estimate input from a given output

The reverse: "I want to **buy** X tokens — how many reserve tokens do I need to spend?" or "I want to **get back** X reserve tokens — how many tokens do I need to sell?"

```js
const getAmountIn = async (input: TradeArgs) => {
  const publicClient = createPublicClient({
    chain: extractChain({
      chains,
      id: input.chainId as SupportedChainIds,
    }),
    transport: http(),
  });
  const Token = bitagent
    .withPublicClient(publicClient)
    .network(
      input.chainId as SupportedChainIds,
      input.version as Version
    )
    .token(input.token, input.creator);
  const tokenData = await Token.getDetail();
  const multiFactor = parseEther('1');
  const amount =
    input.side === 'buy'
      ? (await Token.getBuyEstimation(wei(input.amount)))[0]
      : binaryReverseBurn({
          reserveAmount: wei(input.amount),
          bondSteps: tokenData.steps,
          currentSupply: tokenData.info.currentSupply,
          multiFactor,
          burnRoyalty: tokenData.burnRoyalty,
          slippage: 0,
        });
  return amount;
};
```

**Explanation:**

- The opposite of `getAmountOut`: the input is the "target amount", the output is the "amount you must pay".
- `buy` direction: given the number of tokens you want, `getBuyEstimation` computes the required reserve tokens.
- `sell` direction: given the reserve amount you want back, `binaryReverseBurn` works backwards to find how many tokens you need to burn.
- Good for UI displays like "I want to buy 1000 tokens — tell me the total price".

---

## Trade: Buy / Sell

Actually submitting a buy/sell transaction (requires a `walletClient`).

```js
const Token = bitagent
    .withWalletClient(walletClient)
    .withPublicClient(publicClient)
    .network(
        network as SdkSupportedChainIds,
        input.version as Version
    )
    .token(input.token);
const tokenData = await Token.getDetail();

// binaryReverseMint: https://github.com/unibaseio/bitagent-bond-sdk/blob/main/src/utils/trade.ts#L97
const amount =
    input.side === 'buy' ? binaryReverseMint({
            reserveAmount: wei(input.amount),
            bondSteps: tokenData.steps,
            currentSupply: tokenData.info.currentSupply,
            maxSupply: tokenData.info.maxSupply,
            multiFactor: parseEther('1'),
            mintRoyalty: tokenData.mintRoyalty,
            slippage: 0,
          }) : wei(input.amount);
const tradeParams = {
    amount,
    slippage: 0,
    onError: (error: any) => {
        console.error(error);
    },
};
// Buy
await Token.buy(tradeParams);

// Sell
await Token.sell(tradeParams);
```

**Explanation:**

- For `buy`, `amount` is "the number of tokens to mint", so we first use `binaryReverseMint` to convert the reserve tokens spent into a token amount; for `sell`, `amount` is directly the number of tokens to sell.
- `slippage` is the slippage tolerance (a percentage); setting `0` means no price deviation is accepted — in production you typically leave some headroom (e.g. `0.5`) to avoid failed transactions.
- `buy` / `sell` automatically check and submit the `approve` to the Bond contract, so no manual approval is needed.

---

## Quote

A purely read-only two-way quote, commonly used to display the exchange ratio in real time on a frontend.

```js
// WBNB --buy--> XTOKEN
// binaryReverseMint: https://github.com/unibaseio/bitagent-bond-sdk/blob/main/src/utils/trade.ts#L97
const tokenData = await Token.getDetail();
const xtokenAmountOut = binaryReverseMint({
  reserveAmount: wei(input.wbnbAmount),
  bondSteps: tokenData.steps,
  currentSupply: tokenData.info.currentSupply,
  maxSupply: tokenData.info.maxSupply,
  multiFactor: parseEther('1'),
  mintRoyalty: tokenData.mintRoyalty,
  slippage: 0,
});

// XTOKEN --sell--> WBNB
const wbnbAmountOut = (await Token.getSellEstimation(wei(input.xtokenAmount)))[0];
```

**Explanation:**

- First part: buying XTOKEN with WBNB; `binaryReverseMint` works backwards to find how many XTOKEN you can buy.
- Second part: selling XTOKEN back to WBNB; `getSellEstimation` returns a tuple whose `[0]` item is the WBNB you'd get back after fees.
- Quotes only read on-chain data and send no transactions, so they can be called at high frequency.
