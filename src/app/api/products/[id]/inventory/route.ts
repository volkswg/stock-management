import {withPersistence} from '@/composition/postgres/route';
import {readProductInventory, TransferError} from '@/modules/inventory/infrastructure/postgres/stock-transfers';
export const runtime='nodejs';
async function get(request:Request,{params}:{params:Promise<{id:string}>}){
  try{
    const {id}=await params;
    return Response.json({inventory:await readProductInventory(id,new URL(request.url).searchParams.get('before'))});
  }catch(error){
    if(error instanceof TransferError)return Response.json({error:error.message,code:'transfer_validation'},{status:error.status});
    throw error;
  }
}
export const GET=withPersistence(get);
