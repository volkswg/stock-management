import {withPersistence} from '@/composition/postgres/route';
import {createProductCatalogue,ProductError} from '@/modules/products/server';
export const runtime='nodejs';
async function get(request:Request){
 try{
  const params=new URL(request.url).searchParams,query=params.get('q')||'';
  const catalogue=createProductCatalogue();
  if(params.get('paged')==='1')return Response.json(await catalogue.searchPage(query,params.get('after')));
  return Response.json({products:await catalogue.search(query)});
 }
 catch(error){if(error instanceof ProductError)return Response.json({error:error.message,code:error.code},{status:error.status});throw error;}
}
export const GET=withPersistence(get);
