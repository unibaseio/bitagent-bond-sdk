import MerkleTree from 'merkletreejs';
import { Address, Chain, isAddress, keccak256, maxUint256 } from 'viem';
import {
  ContractNames,
  SdkSupportedChainIds,
  TokenType,
  Version,
  getBitAgentContractAddress,
} from '../constants/contracts';
import { bondContract, erc1155Contract, erc20Contract, zapContract } from '../contracts';
import {
  AirdropContainsInvalidWalletError,
  SymbolNotDefinedError,
  TokenAlreadyExistsError,
  WalletNotConnectedError,
} from '../errors/sdk.errors';
import { WRAPPED_NATIVE_TOKENS, getChain } from '../exports';
import {
  ApproveBondParams,
  BondApprovedParams,
  BuySellCommonParams,
  CreateERC1155TokenParams,
  CreateERC20TokenParams,
  TransferCommonParams,
} from '../types/bond.types';
import { TokenCreateAirdropParams, TokenHelperConstructorParams } from '../types/token.types';
import { ApproveParams, CommonWriteParams, TradeType, WriteTransactionCallbacks } from '../types/transactions.types';
import { wei } from '../utils';
import {
  B20_ASSET_VARIANT,
  B20_FACTORY_ABI,
  B20_FACTORY_ADDRESS,
  computeB20Salt,
  computeCreate2Address,
  isB20Bond,
} from '../utils/addresses';
import { generateCreateArgs } from '../utils/bond';
import { Airdrop } from './AirdropHelper';
import { Client } from './ClientHelper';
import { Ipfs } from './IpfsHelper';
import { OneInch } from './OneInchHelper';
import { isFalse } from '../utils/logic';
import { bsc, bscTestnet } from 'viem/chains';

export class Token<T extends TokenType> {
  private tokenAddress: `0x${string}`;
  private creator?: Address;
  // True when constructed by symbol on a B20 version: the token address is a B20
  // precompile address resolved lazily on-chain (see ensureAddressResolved).
  private b20Pending = false;
  protected clientHelper: Client;
  protected airdropHelper: Airdrop;
  protected oneinch: OneInch;
  protected ipfsHelper: Ipfs;
  protected symbol?: string;
  protected tokenType: T;
  protected chain: Chain;
  protected version: Version;
  protected chainId: SdkSupportedChainIds;

  constructor(params: TokenHelperConstructorParams) {
    const { symbolOrAddress, chainId, tokenType, version, creator } = params;

    this.creator = creator;
    if (isAddress(symbolOrAddress)) {
      this.tokenAddress = symbolOrAddress;
    } else {
      this.symbol = symbolOrAddress;
      if (isB20Bond(chainId, version)) {
        // B20 token addresses are precompile-deterministic (not CREATE2 clones),
        // so they cannot be derived off-chain — resolved lazily on first async use.
        this.tokenAddress = '0x0000000000000000000000000000000000000000';
        this.b20Pending = true;
      } else {
        this.tokenAddress = computeCreate2Address(chainId, tokenType, symbolOrAddress, creator, version);
      }
    }

    this.chain = getChain(chainId);
    this.chainId = chainId;
    this.version = version;
    this.tokenType = tokenType as T;
    this.clientHelper = new Client();
    this.ipfsHelper = new Ipfs();
    this.oneinch = new OneInch(chainId === bscTestnet.id ? bsc.id : chainId, version);
    this.airdropHelper = new Airdrop(this.chainId, version);
  }

  protected async getConnectedWalletAddress() {
    const connectedAddress = await this.clientHelper.account();
    if (!connectedAddress) throw new WalletNotConnectedError();
    return connectedAddress;
  }

  protected async tokenToApprove(tradeType: TradeType) {
    return tradeType === 'buy' ? await this.getReserveTokenAddress() : this.getTokenAddress();
  }

  public async bondContractApproved(params: BondApprovedParams<T>) {
    await this.ensureAddressResolved();
    const { tradeType, walletAddress, isZap } = params;
    const tokenToApprove = await this.tokenToApprove(tradeType);

    if (this.tokenType === 'ERC1155' && tradeType === 'sell') {
      return erc1155Contract.network(this.chainId, this.version).read({
        tokenAddress: this.tokenAddress,
        functionName: 'isApprovedForAll',
        args: [walletAddress, getBitAgentContractAddress(isZap ? 'ZAP' : 'BOND', this.chainId, this.version)],
      });
    }

    let amountToSpend = maxUint256;
    if ('amountToSpend' in params && params?.amountToSpend !== undefined) {
      amountToSpend = params.amountToSpend;
    }

    const allowance = await erc20Contract.network(this.chainId, this.version).read({
      tokenAddress: tokenToApprove,
      functionName: 'allowance',
      args: [walletAddress, getBitAgentContractAddress(isZap ? 'ZAP' : 'BOND', this.chainId, this.version)],
    });

    return allowance >= amountToSpend;
  }

  private async contractIsApproved(params: ApproveParams<T>, contract: ContractNames) {
    const connectedAddress = await this.getConnectedWalletAddress();
    if (this.tokenType === 'ERC1155') {
      return erc1155Contract.network(this.chainId, this.version).read({
        ...params,
        tokenAddress: this.tokenAddress,
        functionName: 'isApprovedForAll',
        args: [connectedAddress, getBitAgentContractAddress(contract, this.chainId, this.version)],
      });
    } else {
      let amountToSpend = maxUint256;

      if ('allowanceAmount' in params && params?.allowanceAmount !== undefined) {
        amountToSpend = params.allowanceAmount;
      }

      const allowance = await erc20Contract.network(this.chainId, this.version).read({
        ...params,
        tokenAddress: this.tokenAddress,
        functionName: 'allowance',
        args: [connectedAddress, getBitAgentContractAddress(contract, this.chainId, this.version)],
      });

      return allowance >= amountToSpend;
    }
  }

  private approveContract(params: ApproveParams<T> & WriteTransactionCallbacks, contract: ContractNames) {
    if (this.tokenType === 'ERC1155') {
      return erc1155Contract.network(this.chainId, this.version).write({
        ...params,
        tokenAddress: this.tokenAddress,
        functionName: 'setApprovalForAll',
        args: [getBitAgentContractAddress(contract, this.chainId, this.version), true],
      });
    } else {
      let amountToSpend = maxUint256;

      if ('allowanceAmount' in params && params?.allowanceAmount !== undefined) {
        amountToSpend = params.allowanceAmount;
      }

      return erc20Contract.network(this.chainId, this.version).write({
        ...params,
        tokenAddress: this.tokenAddress,
        functionName: 'approve',
        args: [getBitAgentContractAddress(contract, this.chainId, this.version), amountToSpend],
      });
    }
  }

  private async approveBond(params: ApproveBondParams<T>) {
    const { isZap, tradeType, onAllowanceSignatureRequest, onAllowanceSigned, onAllowanceSuccess } = params;
    const tokenToCheck = await this.tokenToApprove(tradeType);

    if (this.tokenType === 'ERC1155' && tradeType === 'sell') {
      return erc1155Contract.network(this.chainId, this.version).write({
        ...params,
        onSignatureRequest: onAllowanceSignatureRequest,
        onSigned: onAllowanceSigned,
        onSuccess: onAllowanceSuccess,
        tokenAddress: this.tokenAddress,
        functionName: 'setApprovalForAll',
        args: [getBitAgentContractAddress(isZap ? 'ZAP' : 'BOND', this.chainId, this.version), true],
      });
    } else {
      let amountToSpend = maxUint256;

      if ('allowanceAmount' in params && params?.allowanceAmount !== undefined) {
        amountToSpend = params.allowanceAmount;
      }

      return erc20Contract.network(this.chainId, this.version).write({
        ...params,
        onSignatureRequest: onAllowanceSignatureRequest,
        onSigned: onAllowanceSigned,
        onSuccess: onAllowanceSuccess,
        tokenAddress: tokenToCheck,
        functionName: 'approve',
        args: [getBitAgentContractAddress(isZap ? 'ZAP' : 'BOND', this.chainId, this.version), amountToSpend],
      });
    }
  }

  protected getCreationFee() {
    return bondContract.network(this.chainId, this.version).read({
      functionName: 'creationFee',
    });
  }

  protected async zapAvailable() {
    const { reserveToken } = await this.getTokenBond();
    const reserveIsWrapped = WRAPPED_NATIVE_TOKENS[this.chainId].tokenAddress === reserveToken;
    return reserveIsWrapped;
  }

  public async exists() {
    await this.ensureAddressResolved();
    return bondContract.network(this.chainId, this.version).read({
      functionName: 'exists',
      args: [this.tokenAddress],
    });
  }

  public async getReserveToken() {
    const { reserveToken } = await this.getTokenBond();
    const [name, symbol, decimals] = await Promise.all([
      erc20Contract.network(this.chainId, this.version).read({ tokenAddress: reserveToken, functionName: 'name' }),
      erc20Contract.network(this.chainId, this.version).read({ tokenAddress: reserveToken, functionName: 'symbol' }),
      erc20Contract.network(this.chainId, this.version).read({ tokenAddress: reserveToken, functionName: 'decimals' }),
    ]);

    return {
      address: reserveToken,
      name,
      symbol,
      decimals,
    };
  }

  public async getReserveTokenAddress() {
    const { reserveToken } = await this.getTokenBond();
    return reserveToken;
  }

  public getTokenAddress() {
    return this.tokenAddress;
  }

  // Resolves the on-chain B20 token address for helpers constructed by symbol on
  // a B20 version. No-op (no RPC) for address-constructed helpers and non-B20
  // versions, so existing chains are completely unaffected.
  protected async ensureAddressResolved(): Promise<void> {
    if (!this.b20Pending) return;
    if (!this.symbol) throw new SymbolNotDefinedError();
    const salt = computeB20Salt(this.chainId, this.symbol, this.creator as Address);
    const bondAddress = getBitAgentContractAddress('BOND', this.chainId, this.version) as Address;
    const resolved = (await this.clientHelper._getPublicClient(this.chainId).readContract({
      address: B20_FACTORY_ADDRESS,
      abi: B20_FACTORY_ABI,
      functionName: 'getB20Address',
      args: [B20_ASSET_VARIANT, bondAddress, salt],
    })) as `0x${string}`;
    this.tokenAddress = resolved;
    this.b20Pending = false;
  }

  // Public accessor that guarantees the (B20) token address is resolved on-chain.
  // On non-B20 chains this returns the address synchronously-derived at construction.
  public async resolveTokenAddress(): Promise<`0x${string}`> {
    await this.ensureAddressResolved();
    return this.tokenAddress;
  }

  public async getUsdRate(amount = 1) {
    await this.ensureAddressResolved();
    const rateData = await this.oneinch.getUsdRate({
      tokenAddress: this.tokenAddress,
      tokenDecimals: this.tokenType === 'ERC20' ? 18 : 0,
    });

    if (isFalse(rateData)) return { usdRate: null, stableCoin: null };
    const { rate, stableCoin } = rateData;

    return { usdRate: rate * amount, stableCoin };
  }

  public async getDetail() {
    await this.ensureAddressResolved();
    return bondContract.network(this.chainId, this.version).read({
      functionName: 'getDetail',
      args: [this.tokenAddress],
    });
  }

  public async getTokenBond() {
    await this.ensureAddressResolved();
    const [creator, mintRoyalty, burnRoyalty, createdAt, reserveToken, reserveBalance] = await bondContract
      .network(this.chainId, this.version)
      .read({
        functionName: 'tokenBond',
        args: [this.tokenAddress],
      });

    return {
      creator,
      mintRoyalty,
      burnRoyalty,
      createdAt,
      reserveToken,
      reserveBalance,
    };
  }

  public async getSteps() {
    await this.ensureAddressResolved();
    return bondContract.network(this.chainId, this.version).read({
      functionName: 'getSteps',
      args: [this.tokenAddress],
    });
  }

  public async getMaxSupply() {
    await this.ensureAddressResolved();
    return bondContract.network(this.chainId, this.version).read({
      functionName: 'maxSupply',
      args: [this.tokenAddress],
    });
  }

  public async getPriceForNextMint() {
    await this.ensureAddressResolved();
    return bondContract.network(this.chainId, this.version).read({
      functionName: 'priceForNextMint',
      args: [this.tokenAddress],
    });
  }

  public async getSellEstimation(amount: bigint) {
    await this.ensureAddressResolved();
    return bondContract.network(this.chainId, this.version).read({
      functionName: 'getRefundForTokens',
      args: [this.tokenAddress, amount],
    });
  }

  public async getBuyEstimation(amount: bigint) {
    await this.ensureAddressResolved();
    return bondContract.network(this.chainId, this.version).read({
      functionName: 'getReserveForToken',
      args: [this.tokenAddress, amount],
    });
  }

  protected async checkAndPrepareCreateArgs(
    params: (CreateERC20TokenParams | CreateERC1155TokenParams) & Omit<CommonWriteParams, 'value'>,
  ) {
    if (!this.symbol) {
      throw new SymbolNotDefinedError();
    }

    const exists = await this.exists();

    if (exists) {
      throw new TokenAlreadyExistsError();
    }

    const args = generateCreateArgs({ ...params, tokenType: this.tokenType, symbol: this.symbol });
    const fee = await this.getCreationFee();

    return { args, fee };
  }

  public async buy(
    params: BuySellCommonParams & {
      allowanceAmount?: bigint;
    },
  ) {
    const { amount, slippage = 0, recipient, onError } = params;
    try {
      const connectedAddress = await this.getConnectedWalletAddress();
      const [estimatedOutcome] = await this.getBuyEstimation(amount);
      const maxReserveAmount = estimatedOutcome + (estimatedOutcome * BigInt(slippage * 100)) / 10_000n;

      const bondApproved = await this.bondContractApproved({
        walletAddress: connectedAddress,
        amountToSpend: maxReserveAmount,
        tradeType: 'buy',
      });

      if (!bondApproved) {
        this.approveBond({
          ...params,
          tradeType: 'buy',
          amountToSpend: maxReserveAmount,
        } as ApproveBondParams<T, 'buy'>);
      }

      return bondContract.network(this.chainId, this.version).write({
        ...params,
        functionName: 'mint',
        args: [this.tokenAddress, amount, maxReserveAmount, recipient || connectedAddress],
      });
    } catch (e) {
      onError?.(e);
    }
  }

  public async sell(
    params: BuySellCommonParams & {
      allowanceAmount?: T extends 'ERC20' ? bigint : never;
    },
  ) {
    const { amount, slippage = 0, recipient, onError } = params;

    try {
      const connectedAddress = await this.getConnectedWalletAddress();
      const [estimatedOutcome] = await this.getSellEstimation(amount);
      const minReserveAmount = estimatedOutcome - (estimatedOutcome * BigInt(slippage * 100)) / 10_000n;

      const bondApproved = await this.bondContractApproved({
        walletAddress: connectedAddress,
        amountToSpend: params?.allowanceAmount ?? amount,
        tradeType: 'sell',
      } as BondApprovedParams<T>);

      if (!bondApproved) {
        this.approveBond({
          ...params,
          tradeType: 'sell',
          amountToSpend: amount,
        } as ApproveBondParams<T, 'sell'>);
      }

      return bondContract.network(this.chainId, this.version).write({
        ...params,
        functionName: 'burn',
        args: [this.tokenAddress, amount, minReserveAmount, recipient || connectedAddress],
      });
    } catch (e) {
      onError?.(e);
    }
  }

  public async buyWithZap(params: BuySellCommonParams) {
    const { amount, slippage = 0, recipient, onError } = params;
    try {
      const connectedAddress = await this.getConnectedWalletAddress();
      const [estimatedOutcome] = await this.getBuyEstimation(amount);
      const maxReserveAmount = estimatedOutcome + (estimatedOutcome * BigInt(slippage * 100)) / 10_000n;

      return zapContract.network(this.chainId, this.version).write({
        ...params,
        functionName: 'mintWithEth',
        args: [this.tokenAddress, amount, recipient || connectedAddress],
        value: maxReserveAmount,
      });
    } catch (e) {
      onError?.(e);
    }
  }

  public async sellWithZap(
    params: BuySellCommonParams & {
      allowanceAmount?: T extends 'ERC20' ? bigint : never;
    },
  ) {
    const { amount, slippage = 0, recipient, onError } = params;
    try {
      const connectedAddress = await this.getConnectedWalletAddress();
      const [estimatedOutcome] = await this.getBuyEstimation(amount);
      const minReserveAmount = estimatedOutcome - (estimatedOutcome * BigInt(slippage * 100)) / 10_000n;

      const bondApproved = await this.bondContractApproved({
        walletAddress: connectedAddress,
        amountToSpend: params?.allowanceAmount ?? amount,
        tradeType: 'sell',
        isZap: true,
      } as BondApprovedParams<T>);

      if (!bondApproved) {
        return this.approveBond({
          ...params,
          tradeType: 'sell',
          amountToSpend: amount,
          isZap: true,
        } as ApproveBondParams<T, 'sell'>);
      }

      return zapContract.network(this.chainId, this.version).write({
        ...params,
        functionName: 'burnToEth',
        args: [this.tokenAddress, amount, minReserveAmount, recipient || connectedAddress],
      });
    } catch (e) {
      onError?.(e);
    }
  }

  public async transfer(params: TransferCommonParams) {
    const { amount, recipient, onError } = params;

    try {
      await this.ensureAddressResolved();
      if (this.tokenType === 'ERC20') {
        return erc20Contract.network(this.chainId, this.version).write({
          ...params,
          tokenAddress: this.getTokenAddress(),
          functionName: 'transfer',
          args: [recipient, amount],
        });
      } else {
        const connectedAddress = await this.getConnectedWalletAddress();
        return erc1155Contract.network(this.chainId, this.version).write({
          ...params,
          tokenAddress: this.getTokenAddress(),
          functionName: 'safeTransferFrom',
          args: [connectedAddress, recipient, 0n, amount, '0x'],
        });
      }
    } catch (e) {
      onError?.(e);
    }
  }

  public async createAirdrop(params: TokenCreateAirdropParams) {
    const { title, filebaseApiKey, wallets, amountPerClaim: _amountPerClaim, startTime, endTime } = params;

    if (wallets.some((address) => !isAddress(address))) {
      throw new AirdropContainsInvalidWalletError();
    }

    const isERC20 = this.tokenType === 'ERC20';
    const walletCount = wallets.length;
    let decimals = 0;

    if (this.tokenType === 'ERC20') {
      decimals = await erc20Contract.network(this.chainId, this.version).read({
        tokenAddress: this.getTokenAddress(),
        functionName: 'decimals',
      });
    }

    const amountPerClaim = wei(_amountPerClaim, decimals);

    const totalAmount = BigInt(amountPerClaim) * BigInt(walletCount);

    const approved = await this.contractIsApproved(
      {
        allowanceAmount: totalAmount,
        amountToSpend: totalAmount,
      },
      'MERKLE',
    );

    if (!approved) {
      return this.approveContract(
        {
          ...params,
          allowanceAmount: totalAmount,
          amountToSpend: totalAmount,
        },
        'MERKLE',
      );
    }

    const leaves = wallets.map((address) => keccak256(address));
    const tree = new MerkleTree(leaves, keccak256, {
      sortPairs: true,
    });
    const merkleRoot = `0x${tree.getRoot().toString('hex')}` as const;

    const json = JSON.stringify(wallets, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const ipfsCID = await this.ipfsHelper.add(filebaseApiKey, blob);

    return this.airdropHelper.createAirdrop({
      token: this.tokenAddress,
      isERC20,
      amountPerClaim,
      walletCount,
      startTime: startTime ? Math.floor(startTime.getTime() / 1000) : 0,
      endTime: Math.floor(endTime.getTime() / 1000),
      merkleRoot,
      title,
      ipfsCID,
    });
  }
}
