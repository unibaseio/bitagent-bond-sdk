import { bondContract, erc20Contract } from '../contracts';
import { CreateERC20TokenParams } from '../types/bond.types';
import { TokenHelperConstructorParams } from '../types/token.types';
import { CommonWriteParams } from '../types/transactions.types';
import { Token } from './TokenHelper';

export class ERC20 extends Token<'ERC20'> {
  constructor(params: Omit<TokenHelperConstructorParams, 'tokenType'>) {
    super({
      ...params,
      tokenType: 'ERC20',
    });
  }

  public async getAllowance(params: { owner: `0x${string}`; spender: `0x${string}` }) {
    await this.ensureAddressResolved();
    const { owner, spender } = params;
    return erc20Contract.network(this.chainId, this.version).read({
      tokenAddress: this.getTokenAddress(),
      functionName: 'allowance',
      args: [owner, spender],
    });
  }

  public async getBalanceOf(walletAddress: `0x${string}`) {
    await this.ensureAddressResolved();
    return erc20Contract.network(this.chainId, this.version).read({
      tokenAddress: this.getTokenAddress(),
      functionName: 'balanceOf',
      args: [walletAddress],
    });
  }

  public async getBondAddress() {
    await this.ensureAddressResolved();
    return erc20Contract.network(this.chainId, this.version).read({
      tokenAddress: this.getTokenAddress(),
      functionName: 'bond',
    });
  }

  public async getDecimals() {
    await this.ensureAddressResolved();
    return erc20Contract.network(this.chainId, this.version).read({
      tokenAddress: this.getTokenAddress(),
      functionName: 'decimals',
    });
  }

  public async getName() {
    await this.ensureAddressResolved();
    return erc20Contract.network(this.chainId, this.version).read({
      tokenAddress: this.getTokenAddress(),
      functionName: 'name',
    });
  }

  public async getSymbol() {
    await this.ensureAddressResolved();
    return erc20Contract.network(this.chainId, this.version).read({
      tokenAddress: this.getTokenAddress(),
      functionName: 'symbol',
    });
  }

  public async getTotalSupply() {
    await this.ensureAddressResolved();
    return erc20Contract.network(this.chainId, this.version).read({
      tokenAddress: this.getTokenAddress(),
      functionName: 'totalSupply',
    });
  }

  public async approve(params: { spender: `0x${string}`; amount: bigint } & CommonWriteParams) {
    await this.ensureAddressResolved();
    const { spender, amount } = params;
    return erc20Contract.network(this.chainId, this.version).write({
      ...params,
      tokenAddress: this.getTokenAddress(),
      functionName: 'approve',
      args: [spender, amount],
    });
  }

  public async create(params: CreateERC20TokenParams & Omit<CommonWriteParams, 'value'>) {
    try {
      const { args, fee } = await this.checkAndPrepareCreateArgs(params);
      return bondContract.network(this.chainId, this.version).write({
        ...params,
        functionName: 'createToken',
        args: [args.tokenParams, args.bondParams],
        value: fee,
      });
    } catch (e) {
      params.onError?.(e);
    }
  }
}
