import {withPersistence} from '@/composition/postgres/route';
import {mutateTransfer, reviewTransfer, TransferError} from '@/modules/inventory/infrastructure/postgres/stock-transfers';
export const runtime='nodejs';
async function transfer(request:Request,{params}:{params:Promise<{id:string;itemId:string}>}){
  try {
    const {id,itemId}=await params;
    if(!id.trim()||!itemId.trim()||id.length>200||itemId.length>200)throw new TransferError('Movement and item IDs are required.');
    if(request.method==='GET'||request.method==='HEAD')return Response.json({review:await reviewTransfer(id.trim(),itemId.trim())});
    const input:unknown=await request.json().catch(()=>null);
    if(!input||typeof input!=='object'||Array.isArray(input))throw new TransferError('Review the stock transfer details.');
    return Response.json({review:await mutateTransfer(id.trim(),itemId.trim(),input as Record<string,unknown>)});
  }catch(error){
    if(error instanceof TransferError)return Response.json({error:error.message,code:'transfer_validation'},{status:error.status});
    throw error;
  }
}
export const GET=withPersistence(transfer);
export const POST=withPersistence(transfer);
