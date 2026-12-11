import type {ProductInventory, ProductLinkedMovements, TransferCommand, TransferReview} from './transfer-contracts';
import type {ProductMovementSearch} from './movement-ai-contracts';

const prefix='stock-transfer-pending:v1:';
const headers={Accept:'application/json','x-stock-edit-protocol':'row-v1'};
type Pending={path:string;key:string;body:string};
const running=new Map<string,{body:string;promise:Promise<{review:TransferReview}>}>();
export class TransferRequestError extends Error {
  constructor(message:string, readonly uncertain=false) {super(message);}
}
export const transferPath=(master:string,item:string)=>'/api/movements/'+encodeURIComponent(master)+'/items/'+encodeURIComponent(item)+'/stock-transfer';
export function pendingTransfer(path:string): Pending|null {
  const raw=sessionStorage.getItem(prefix+path);
  if(raw===null)return null;
  try{
    const v=JSON.parse(raw);
    if(!v||v.path!==path||!/^transfer:[a-f0-9-]{36}$/.test(v.key)||typeof v.body!=='string'
       ||!/^\/api\/movements\/[^/]+\/items\/[^/]+\/stock-transfer$/.test(path))throw Error();
    return v;
  }catch{throw new TransferRequestError('A saved transfer needs review. Do not start another request.',true);}
}
async function read<T>(path:string, signal?:AbortSignal):Promise<T>{
  const response=await fetch(path,{headers,cache:'no-store',signal});
  const value=await response.json();
  if(!response.ok)throw new TransferRequestError(value?.error||'Could not load stock transfer details.');
  return value;
}
export const readTransfer=(path:string,signal?:AbortSignal)=>read<{review:TransferReview}>(path,signal);
export const readProductInventory=(id:string,before?:string,signal?:AbortSignal)=>
  read<{inventory:ProductInventory|null}>('/api/products/'+encodeURIComponent(id)+'/inventory'+(before?'?before='+encodeURIComponent(before):''),signal);
export function readProductLinkedMovements(id: string, before?: string, signal?: AbortSignal) {
  const query = new URLSearchParams({view: 'linked-movements'});
  if (before) query.set('before', before);
  return read<{linkedMovements: ProductLinkedMovements | null}>(`/api/products/${encodeURIComponent(id)}/inventory?${query}`, signal);
}
const movementSearchPath = (productId: string) => `/api/products/${encodeURIComponent(productId)}/movement-suggestions`;
export function readProductMovementSearchAvailability(productId: string, signal: AbortSignal) {
  return read<{enabled: boolean}>(movementSearchPath(productId), signal);
}
export async function searchProductMovements(productId: string, before: string | null, signal: AbortSignal): Promise<ProductMovementSearch> {
  const path = movementSearchPath(productId) + (before ? `?before=${encodeURIComponent(before)}` : '');
  const response = await fetch(path, {method:'POST', headers, cache:'no-store', signal});
  const result = await response.json();
  if (!response.ok) throw new TransferRequestError(result.error || 'Could not search movement photos.');
  return result;
}
async function send(path:string,body:string):Promise<{review:TransferReview}>{
  const existing=pendingTransfer(path);
  if(existing&&existing.body!==body)throw new TransferRequestError('Retry the saved request before changing its inputs.',true);
  const saved=existing??{path,body,key:'transfer:'+crypto.randomUUID()};
  try{
    const value=JSON.stringify(saved);
    sessionStorage.setItem(prefix+path,value);
    if(sessionStorage.getItem(prefix+path)!==value)throw Error();
  }catch{throw new TransferRequestError('Enable session storage before saving a transfer.',!!existing);}
  let response:Response,value;
  try{
    response=await fetch(path,{method:'POST',headers:{...headers,'Content-Type':'application/json','Idempotency-Key':saved.key},body});
    value=await response.json();
  }catch{throw new TransferRequestError('The transfer result is unknown. Retry the saved request.',true);}
  if(!response.ok){
    const uncertain=!!existing||response.status>=500||value?.code!=='transfer_validation';
    if(!uncertain)sessionStorage.removeItem(prefix+path);
    throw new TransferRequestError(value?.error||'Could not save the transfer.',uncertain);
  }
  if(typeof value?.review?.revision!=='string')throw new TransferRequestError('The transfer result is unknown. Retry the saved request.',true);
  try{sessionStorage.removeItem(prefix+path);}catch{throw new TransferRequestError('The saved transfer still needs confirmation.',true);}
  return value;
}
function execute(path:string,body:string){
  const inFlight=running.get(path);
  if(inFlight)return inFlight.body===body?inFlight.promise:Promise.reject(new TransferRequestError('A different transfer is already being saved.',true));
  const promise=send(path,body).finally(()=>{if(running.get(path)?.promise===promise)running.delete(path);});
  running.set(path,{body,promise});return promise;
}
export const saveTransfer=(path:string,command:TransferCommand)=>execute(path,JSON.stringify(command));
export function retryTransfer(path:string){
  const pending=pendingTransfer(path);
  if(!pending)return Promise.reject(new TransferRequestError('No saved transfer request.'));
  return execute(path,pending.body);
}
