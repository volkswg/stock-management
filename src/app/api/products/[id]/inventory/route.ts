import {withPersistence} from '@/composition/postgres/route';
import {readProductInventory, readProductLinkedMovements, TransferError} from '@/modules/inventory/infrastructure/postgres/stock-transfers';
export const runtime='nodejs';
async function get(request:Request,{params}:{params:Promise<{id:string}>}){
  try{
    const {id}=await params;
    const paramsQuery = new URL(request.url).searchParams;
    const before = paramsQuery.get('before');
    if (paramsQuery.get('view') === 'linked-movements') {
      return Response.json({linkedMovements: await readProductLinkedMovements(id, before)});
    }
    return Response.json({inventory:await readProductInventory(id,before)});
  }catch(error){
    if(error instanceof TransferError)return Response.json({error:error.message,code:'transfer_validation'},{status:error.status});
    throw error;
  }
}
export const GET=withPersistence(get);
