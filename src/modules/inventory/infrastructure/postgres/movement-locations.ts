import 'server-only';
import {currentTransaction,requireMutation,PersistenceFailure} from '@/infrastructure/persistence/postgres/database';
const id=(value:string)=>/^[1-9][0-9]{0,18}$/.test(value)&&BigInt(value)<=BigInt('9223372036854775807');
export async function readMovementSource(locationId?:string){
 if(locationId!==undefined&&!id(locationId))return undefined;
 const {rows}=await currentTransaction().query<{id:string;name:string}>(`SELECT l.id::text,l.name FROM stock_operational.stock_locations l WHERE l.id=coalesce($1::bigint,(SELECT "defaultSourceLocationId" FROM stock_operational.movement_location_settings WHERE singleton)) AND l.kind='warehouse' AND l."shopId" IS NULL AND l."deletedAt" IS NULL`,[locationId??null]);
 return rows[0];
}
export async function readMovementDestination(shopId:string,locationId?:string){
 if(locationId!==undefined&&!id(locationId))return undefined;
 return (await currentTransaction().query<{id:string;name:string}>(`SELECT l.id::text,l.name FROM stock_operational.stock_locations l JOIN stock_operational.shops s ON s.id=l."shopId" WHERE l."shopId"=$1 AND ($2::bigint IS NULL OR l.id=$2::bigint) AND l.kind='shop' AND l."deletedAt" IS NULL AND s."deletedAt" IS NULL AND (s.active OR $2::bigint IS NOT NULL)`,[shopId,locationId??null])).rows[0];
}
export async function lockMovementLocations(from:string,to:string,shop:string){
 if(!id(from)||!id(to)||from===to)throw new PersistenceFailure(409,'Review the movement locations before saving.');
 const result=await requireMutation().query(`SELECT l.id::text FROM stock_operational.stock_locations l WHERE l."deletedAt" IS NULL AND ((l.id=$1::bigint AND l.kind='warehouse' AND l."shopId" IS NULL) OR (l.id=$2::bigint AND l.kind='shop' AND l."shopId"=$3)) ORDER BY l.id FOR SHARE`,[from,to,shop]);
 if(result.rowCount!==2)throw new PersistenceFailure(409,'The movement locations changed. Ask the operator to review this movement.');
 const active=await requireMutation().query('SELECT id FROM stock_operational.shops WHERE id=$1 AND "deletedAt" IS NULL FOR SHARE',[shop]);
 if(active.rowCount!==1)throw new PersistenceFailure(409,'The movement destination is unavailable.');
}

