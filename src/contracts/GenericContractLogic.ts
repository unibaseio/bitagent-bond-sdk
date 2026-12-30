import {
  Chain,
  ContractFunctionArgs,
  ContractFunctionName,
  EstimateContractGasParameters,
  PublicClient,
  ReadContractParameters,
  ReadContractReturnType,
  SimulateContractParameters,
  SimulateContractReturnType,
  TransactionReceipt,
  WriteContractParameters,
  createWalletClient,
  fallback,
  publicActions,
} from 'viem';
import { WalletNotConnectedError } from '../errors/sdk.errors';
import {
  ContractNames,
  DEFAULT_RANK_OPTIONS,
  SdkSupportedChainIds,
  Version,
  chainRPCFallbacks,
  getChain,
   getBitAgentContractAddress,
} from '../exports';
import { Client } from '../helpers/ClientHelper';
import { SupportedAbiType } from '../types/abi.types';
import { GenericWriteParams, TokenContractReadWriteArgs } from '../types/transactions.types';

// A mint that completes the curve also graduates the token, and the gas that
// takes can grow between the estimate and inclusion. Unused gas is refunded.
const GAS_MARGIN_PERCENT = 130n;

async function estimateGasWithMargin(
  client: Pick<PublicClient, 'estimateContractGas'>,
  args: unknown,
): Promise<bigint | undefined> {
  try {
    const gas = await client.estimateContractGas(args as EstimateContractGasParameters);
    return (gas * GAS_MARGIN_PERCENT) / 100n;
  } catch {
    // The simulation already passed, so leave the limit to the wallet.
    return undefined;
  }
}

type GenericLogicConstructorParams<
  A extends SupportedAbiType = SupportedAbiType,
  C extends ContractNames = ContractNames,
  V extends Version = Version,
> = {
  chainId: SdkSupportedChainIds;
  type: C;
  abi: A;
  version: V;
};

export class GenericContractLogic<
  A extends SupportedAbiType = SupportedAbiType,
  C extends ContractNames = ContractNames,
  V extends Version = Version,
> {
  private abi: A;
  private contractType: C;
  private chainId: SdkSupportedChainIds;
  private clientHelper: Client;
  private chain: Chain;
  private version: V;

  constructor(params: GenericLogicConstructorParams<A, C, V>) {
    const { chainId, type, abi, version } = params;

    this.contractType = type;
    this.abi = abi;
    this.chainId = chainId;
    this.chain = getChain(chainId);
    this.clientHelper = new Client();
    this.version = version;
  }

  public read<
    T extends ContractFunctionName<A, 'view' | 'pure'>,
    R extends ContractFunctionArgs<A, 'view' | 'pure', T>,
  >(params: TokenContractReadWriteArgs<A, T, R, C>): Promise<ReadContractReturnType<A, T, R>> {
    const { functionName } = params;

    const args = 'args' in params ? params.args : undefined;
    let address: `0x${string}`;

    if ('tokenAddress' in params) {
      address = params.tokenAddress;
    } else {
      address = getBitAgentContractAddress(this.contractType, this.chainId, this.version);
    }

    const publicClient = this.clientHelper._getPublicClient(this.chainId);

    return publicClient.readContract({
      abi: this.abi,
      address,
      functionName,
      args,
    } as unknown as ReadContractParameters<A, T, R>) as Promise<ReadContractReturnType<A, T, R>>;
  }

  public async write<
    T extends ContractFunctionName<A, 'payable' | 'nonpayable'>,
    R extends ContractFunctionArgs<A, 'payable' | 'nonpayable', T>,
  >(params: GenericWriteParams<A, T, R, C>) {
    const { functionName, value, debug, onError, onSignatureRequest: onSignatureRequest, onSigned, onSuccess } = params;

    let args, simulationArgs;
    args = 'args' in params ? params.args : undefined;

    let address: `0x${string}`;

    if ('tokenAddress' in params) {
      address = params.tokenAddress;
    } else {
      address = getBitAgentContractAddress(this.contractType, this.chainId, this.version);
    }

    try {
      const walletClient = this.clientHelper.getWalletClient();
      const isPrivateKey = this.clientHelper.isPrivateKey();

      if (isPrivateKey && !walletClient?.account) {
        throw new WalletNotConnectedError();
      } else if (!walletClient || !walletClient.account) {
        await this.clientHelper.connect();
        return;
      } else if (!isPrivateKey) {
        // await walletClient.addChain({ chain: this.chain });
        // await walletClient.switchChain({ id: this.chainId });
      }

      simulationArgs = {
        chain: this.chain,
        account: walletClient.account,
        abi: this.abi,
        address,
        functionName,
        args,
        ...(value !== undefined && { value }),
      } as unknown as SimulateContractParameters<A, T, R>;

      debug?.(simulationArgs);

      let tx: `0x${string}` | undefined;

      if (isPrivateKey) {
        const client = createWalletClient({
          chain: this.chain,
          account: walletClient.account,
          transport: fallback(chainRPCFallbacks(this.chain), DEFAULT_RANK_OPTIONS),
        }).extend(publicActions);
        const { request } = (await client.simulateContract(simulationArgs)) as SimulateContractReturnType<A, T, R>;
        const gas = await estimateGasWithMargin(client, simulationArgs);
        onSignatureRequest?.();
        tx = await client.writeContract({ ...request, gas } as WriteContractParameters<A, T, R>);
      } else {
        const publicClient = this.clientHelper._getPublicClient(this.chainId);
        const { request } = (await publicClient.simulateContract(simulationArgs)) as SimulateContractReturnType<
          A,
          T,
          R
        >;
        const gas = await estimateGasWithMargin(publicClient, simulationArgs);
        onSignatureRequest?.();
        tx = await walletClient.writeContract({ ...request, gas } as WriteContractParameters<A, T, R>);
      }

      onSigned?.(tx);

      const receipt = await this.clientHelper._getPublicClient(this.chainId).waitForTransactionReceipt({
        hash: tx,
      });

      onSuccess?.(receipt as TransactionReceipt);

      return receipt;
    } catch (e) {
      if (e) {
        Object.assign(e, { functionName, args, simulationArgs, value });
      }
      onError?.(e);
      return;
    }
  }
}
