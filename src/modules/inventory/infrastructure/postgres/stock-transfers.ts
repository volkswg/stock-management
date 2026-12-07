import 'server-only';
import {currentTransaction, requireMutation} from '@/infrastructure/persistence/postgres/database';
import type {MovementIdentificationCount} from '../../contracts';
import type {MovementPacking, ProductInventory, ProductLinkedMovement, ProductLinkedMovements, TransferPosting, TransferReview} from '../../transfer-contracts';
import {positions, transfersInstalled} from './stock-position';

export class TransferError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

type MovementStock = Omit<TransferReview, 'last' | 'available'> & {
  itemId: string; fromId: string | null; toId: string | null; productActive: boolean;
};
const active = (last: TransferPosting | null) => last !== null && last.reversesId === null;
const stockId = (v: unknown): v is string =>
  typeof v === 'string' && /^[1-9][0-9]{0,18}$/.test(v) && BigInt(v) <= BigInt("9223372036854775807");
const journalProjection = `p.id::text,m."movementMasterId" AS "movementId",p."movementItemId" AS "itemId",p.quantity::text,
  f.name AS "from",t.name AS "to",p."reversesId"::text,p.note,p."createdAt",
  p."productId"::text,p."fromLocationId"::text AS "fromId",p."toLocationId"::text AS "toId"`;
const journalFrom = `FROM stock_operational.stock_transfer_postings p
 JOIN stock_operational.movement_details m ON m.id=p."movementItemId"
 JOIN stock_operational.stock_locations f ON f.id=p."fromLocationId"
 JOIN stock_operational.stock_locations t ON t.id=p."toLocationId"`;
type LedgerRow = TransferPosting & { productId: string; fromId: string; toId: string };
function publicTransfer(row: LedgerRow): TransferPosting {
  const {id,movementId,itemId,quantity,from,to,reversesId,note,createdAt}=row;
  return {id,movementId,itemId,quantity,from,to,reversesId,note,createdAt};
}
async function latest(itemId: string): Promise<LedgerRow | null> {
  const {rows}=await currentTransaction().query<LedgerRow>(
    `SELECT ${journalProjection} ${journalFrom} WHERE p."movementItemId"=$1 ORDER BY p.id DESC LIMIT 1`,[itemId]);
  return rows[0] ?? null;
}
async function load(master: string,item: string,lock=false): Promise<MovementStock> {
  const client=lock?requireMutation():currentTransaction();
  const {rows}=await client.query<MovementStock>(`
    SELECT m.id AS "itemId",m.revision::text,coalesce(trim_scale(m.quantity)::text,'') AS quantity, m."productId"::text,
      CASE WHEN p.id IS NULL THEN NULL ELSE concat_ws(' · ',nullif(p."productCode",''),p."productName",nullif(p.variant,'')) END AS "productLabel",
      p.id IS NOT NULL AND p."deletedAt" IS NULL AS "productActive",
      m."fromLocationId"::text AS "fromId",m."toLocationId"::text AS "toId",f.name AS "from",t.name AS "to",
      coalesce(f.id=s."defaultSourceLocationId" AND f.type='warehouse' AND f."deletedAt" IS NULL AND
        t.type='shop' AND t."deletedAt" IS NULL AND t."shopId"=m."shopId" AND q.active AND q."deletedAt" IS NULL,false) AS "eligibleRoute",
      m.status='delivered' AS delivered
    FROM stock_operational.movement_details m
    JOIN stock_operational.movements d ON d.id=m."movementMasterId" AND d."deletedAt" IS NULL
    LEFT JOIN stock_operational.products p ON p.id=m."productId"
    LEFT JOIN stock_operational.stock_locations f ON f.id=m."fromLocationId"
    LEFT JOIN stock_operational.stock_locations t ON t.id=m."toLocationId"
    LEFT JOIN stock_operational.shops q ON q.id=m."shopId"
    LEFT JOIN stock_operational.movement_location_settings s ON s.singleton
    WHERE upper(m."movementMasterId")=$1 AND upper(m.id)=$2 AND m."deletedAt" IS NULL${lock?' FOR UPDATE OF m':''}
  `,[master.toUpperCase(),item.toUpperCase()]);
  if(rows.length!==1)throw new TransferError('Movement item was not found.',404);
  return rows[0];
}
const balance = async (p:string,l:string) => BigInt((await positions([p])).find(x=>x.locationId===l)?.quantity ?? '0');
const pieceCount = (v:string) => {
  if(!/^[1-9][0-9]{0,15}$/.test(v)||BigInt(v)>BigInt("9007199254740991"))throw new TransferError('Save a positive whole-piece quantity before posting.');
  return BigInt(v);
};
async function installed() {
  if(!await transfersInstalled())throw new TransferError('Stock transfers are not installed on this target.',503);
}
async function review(master:string,item:string): Promise<TransferReview> {
  const m=await load(master,item), last=await latest(m.itemId);
  const {revision,productId,productLabel,quantity,from,to,delivered,eligibleRoute}=m;
  return {revision,productId,productLabel,quantity,from,to,delivered,eligibleRoute,
    available:productId&&m.fromId?(await balance(productId,m.fromId)).toString():null,last:last&&publicTransfer(last)};
}
export async function reviewTransfer(master:string,item:string) {
  await installed();return review(master,item);
}
async function uatProduct(productId:string){
  const mode=process.env.STOCK_UAT_HOSTED_BROWSER;
  const ai=mode==='reviewed-preview-movement-ai-uat-v1';
  if(!ai&&mode!=='reviewed-preview-product-uat-v1')return;
  const permitted=await currentTransaction().query(
    `SELECT id FROM stock_operational.products WHERE id=$1::bigint AND starts_with("productCode",$2)`,[productId,ai?'UAT-TRANSFER-AI-':'UAT-TRANSFER-']);
  if(permitted.rowCount!==1)throw new TransferError('Choose a synthetic UAT-TRANSFER Product Master record.',409);
}
export async function mutateTransfer(master:string,item:string,input:Record<string,unknown>) {
  await installed();
  const {mode,revision,expectedPostingId,note}=input;
  if (process.env.STOCK_UAT_HOSTED_BROWSER === 'reviewed-preview-movement-ai-uat-v1' && mode !== 'link') {
    throw new TransferError('This UAT preview only allows confirming a synthetic product link.',405);
  }
  if(typeof mode!=='string'||!['link','unlink','post','reverse'].includes(mode)||typeof revision!=='string'||!/^\d{1,19}$/.test(revision)
    || (expectedPostingId!==null&&!stockId(expectedPostingId)))throw new TransferError('Refresh and review the movement before continuing.');
  const m=await load(master,item,true), last=await latest(m.itemId);
  if(m.revision!==revision||(last?.id??null)!==expectedPostingId)throw new TransferError('This movement or its stock transfer changed. Refresh and review it.',409);
  const client=requireMutation();
  if(mode==='unlink'){
    if(!stockId(input.expectedProductId))throw new TransferError('Confirm which product to unlink.');
    if(m.productId!==input.expectedProductId)throw new TransferError('This item is no longer linked to this product. Refresh the list.',409);
    if(active(last))throw new TransferError('Reverse the posted transfer before unlinking this item.',409);
    await uatProduct(input.expectedProductId);
    await client.query('UPDATE stock_operational.movement_details SET "productId"=NULL,"updatedAt"=now() WHERE id=$1',[m.itemId]);
  }else if(mode==='link'){
    if(active(last))throw new TransferError('Reverse the posted transfer before changing the linked product.',409);
    if(!stockId(input.productId))throw new TransferError('Choose a Product Master record.');
    await uatProduct(input.productId);
    if(input.productId!==m.productId){
      const product=await client.query('SELECT id FROM stock_operational.products WHERE id=$1::bigint AND "deletedAt" IS NULL FOR SHARE',[input.productId]);
      if(product.rowCount!==1)throw new TransferError('Choose an active Product Master record.',409);
      await client.query('UPDATE stock_operational.movement_details SET "productId"=$2::bigint,"updatedAt"=now() WHERE id=$1',[m.itemId,input.productId]);
    }
  }else{
    let productId:string, from:string, to:string, quantity:bigint, reverses:string|null=null, reason='';
    if(mode==='reverse'){
      if(!last||!active(last))throw new TransferError('There is no active transfer to reverse.',409);
      if(typeof note!=='string'||!note.trim()||note.trim().length>1000)throw new TransferError('Enter a reversal reason up to 1,000 characters.');
      productId=last.productId;from=last.toId;to=last.fromId;quantity=BigInt(last.quantity);reverses=last.id;reason=note.trim();
    }else{
      if(active(last))throw new TransferError('This movement item is already posted.',409);
      if(!m.delivered)throw new TransferError('Mark the movement delivered before posting stock.',409);
      if(!m.eligibleRoute||!m.fromId||!m.toId)throw new TransferError('This item needs an active Home warehouse and shop location.',409);
      if(!m.productId||!m.productActive)throw new TransferError('Link an active Product Master record first.',409);
      productId=m.productId;from=m.fromId;to=m.toId;quantity=pieceCount(m.quantity);
    }
    await uatProduct(productId);
    // withPersistence holds the exclusive inventory writer lock until COMMIT.
    // Recheck against the current ledger inside that same transaction.
    if(await balance(productId,from)<quantity)throw new TransferError(
      mode==='reverse'?'The shop does not have enough stock to reverse this transfer.':'Home does not have enough stock to post this transfer.',409);
    await client.query(`
      INSERT INTO stock_operational.stock_transfer_postings("movementItemId","productId","fromLocationId","toLocationId",quantity,"reversesId",note)
      VALUES($1,$2::bigint,$3::bigint,$4::bigint,$5::bigint,$6::bigint,$7)
    `,[m.itemId,productId,from,to,quantity.toString(),reverses,reason]);
  }
  return review(master,item);
}
export async function assertTransferEditable(master:string,item:string) {
  if(!await transfersInstalled())return;
  const {rows}=await currentTransaction().query<{id:string}>(
    'SELECT id FROM stock_operational.movement_details WHERE upper("movementMasterId")=$1 AND upper(id)=$2 AND "deletedAt" IS NULL',
    [master.toUpperCase(),item.toUpperCase()]);
  if(rows[0]&&active(await latest(rows[0].id)))throw new TransferError('Reverse the posted stock transfer before editing or deleting this item.',409);
}
export async function readProductInventory(productId:string,before:string|null):Promise<ProductInventory|null> {
  if(!stockId(productId)||(before!==null&&!stockId(before)))throw new TransferError('Invalid product or history reference.');
  if(!await transfersInstalled())return null;
  const client=currentTransaction();
  const {rows}=await client.query<LedgerRow>(`SELECT ${journalProjection} ${journalFrom}
    WHERE p."productId"=$1::bigint AND ($2::bigint IS NULL OR p.id<$2::bigint) ORDER BY p.id DESC LIMIT 50`,[productId,before]);
  const balances=(await positions([productId])).map(({locationId,locationName,quantity})=>({locationId,locationName,quantity}));
  return {transfers:rows.map(publicTransfer),balances};
}

export async function readProductLinkedMovements(productId: string, before: string | null): Promise<ProductLinkedMovements | null> {
  if (!stockId(productId) || (before !== null && (!before.length || before.length > 256 || before.includes('\0')))) {
    throw new TransferError('Invalid product or movement history reference.');
  }
  if (!await transfersInstalled()) return null;
  const pageSize = 20;
  // On the first page, total the same linked rows before the page limit.
  // Older pages do not recompute the total or replace the displayed value.
  const totalColumn = before === null ? `, trim_scale(coalesce(sum(m.quantity) OVER (), 0))::text AS "totalQuantity"` : '';
  // Packing dates are retained text. Order by the typed creation timestamp and
  // stable item ID, without casting a legacy date or crossing product scopes.
  const {rows} = await currentTransaction().query<ProductLinkedMovement & {totalQuantity?: string}>(`
    WITH boundary AS (
      SELECT coalesce(d."createdAt", m."createdAt", '-infinity'::timestamptz) AS created, m.id
      FROM stock_operational.movement_details m
      JOIN stock_operational.movements d ON d.id=m."movementMasterId"
      WHERE m.id=$2::text AND m."productId"=$1::bigint
    ), page AS (
      SELECT m.id AS "itemId", d.id AS "movementId", d."packingDate",
        coalesce(nullif(m."shopId", ''), nullif(m."shopName", ''), 'Unknown') AS "shopKey",
        coalesce(m."fromLocation", '') AS "from",
        coalesce(nullif(m."toLocation", ''), m."shopName", '') AS "to",
        trim_scale(m.quantity)::text AS quantity, coalesce(m.status='delivered', false) AS delivered${totalColumn},
        m."productImageMediaId" AS media, coalesce(d."createdAt", m."createdAt", '-infinity'::timestamptz) AS created
      FROM stock_operational.movement_details m
      JOIN stock_operational.movements d ON d.id=m."movementMasterId" AND d."deletedAt" IS NULL
      WHERE m."productId"=$1::bigint AND m."deletedAt" IS NULL
        AND ($2::text IS NULL OR (coalesce(d."createdAt", m."createdAt", '-infinity'::timestamptz), m.id) < (SELECT created, id FROM boundary))
      ORDER BY created DESC, m.id DESC
      LIMIT $3
    )
    SELECT page.*, photo."sourceUrl" AS "imageUrl" FROM page
    LEFT JOIN stock_operational.media photo ON photo.id=page.media AND photo."deletedAt" IS NULL
    ORDER BY page.created DESC, page."itemId" DESC
  `, [productId, before, pageSize + 1]);
  const totalQuantity = before === null ? rows[0]?.totalQuantity ?? '0' : null;
  const records = rows.slice(0, pageSize).map(({itemId, movementId, shopKey, packingDate, from, to, quantity, delivered, imageUrl}) =>
    ({itemId, movementId, shopKey, packingDate, from, to, quantity, delivered, imageUrl}));
  return {records, nextBefore: rows.length > pageSize ? records[pageSize - 1].itemId : null, totalQuantity};
}

// Shared by the list badge and the detail's identification controls.
const packingSource = `FROM stock_operational.movement_details m
    JOIN stock_operational.movement_location_settings s ON s.singleton AND s."defaultSourceLocationId"=m."fromLocationId"
    LEFT JOIN stock_operational.products p ON p.id=m."productId"`;
const packingItem = `m."deletedAt" IS NULL AND m."toLocationId" IS NOT NULL`;
const activePackingProduct = `p.id IS NOT NULL AND p."deletedAt" IS NULL`;

export async function movementIdentificationCounts(masters: readonly string[]): Promise<Map<string, MovementIdentificationCount>> {
  if (!masters.length || !await transfersInstalled()) return new Map();
  const { rows } = await currentTransaction().query<MovementIdentificationCount & { id: string }>(`
    SELECT m."movementMasterId" AS id, count(*)::integer AS total,
      (count(*) FILTER (WHERE ${activePackingProduct}))::integer AS identified
    ${packingSource}
    WHERE m."movementMasterId"=ANY($1::text[]) AND ${packingItem}
    GROUP BY m."movementMasterId"
  `, [masters]);
  return new Map(rows.map(({ id, identified, total }) => [id, { identified, total }]));
}

export async function movementPackingProducts(master:string):Promise<MovementPacking> {
  if(!await transfersInstalled())return {};
  const {rows}=await currentTransaction().query<{itemId:string;id:string|null;label:string;imageUrl:string;active:boolean}>(`
    SELECT m.id AS "itemId",p.id::text,concat_ws(' · ',nullif(p."productCode",''),p."productName",nullif(p.variant,'')) AS label,
      coalesce(photo."sourceUrl",'') AS "imageUrl",${activePackingProduct} AS active
    ${packingSource}
    LEFT JOIN stock_operational.media photo ON photo.id=p."referenceImageMediaId"
    WHERE upper(m."movementMasterId")=$1 AND ${packingItem}
  `,[master.toUpperCase()]);
  return Object.fromEntries(rows.map(({itemId,id,label,imageUrl,active})=>[itemId,id?{id,label,imageUrl,active}:null]));
}
