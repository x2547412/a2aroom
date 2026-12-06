import { BrowserProvider, type Eip1193Provider } from 'ethers';
import { signContractPayment } from '../shared/work-wallet';
import { ui } from './language';

export async function walletSigner(chain: number) {
  const injected = (window as Window & {ethereum?:Eip1193Provider}).ethereum;
  if (!injected) throw new Error(ui('ブラウザーのウォレット拡張機能か、ウォレットアプリのブラウザーで開いてください。','Open this page with a browser wallet or in your wallet app.'));
  await injected.request({method:'eth_requestAccounts'});
  const chainId = '0x' + chain.toString(16);
  if (Number(await injected.request({method:'eth_chainId'})) !== chain)
    await injected.request({method:'wallet_switchEthereumChain',params:[{chainId}]});
  return new BrowserProvider(injected).getSigner();
}
export { signContractPayment };
