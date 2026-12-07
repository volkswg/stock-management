-- Only isolated staging or a disposable local test target. Caller owns the
-- surrounding transaction, target identity and non-fixture preservation check.
SELECT 1/(EXISTS(SELECT 1 FROM stock_operational.environment WHERE singleton AND purpose='isolated-staging'))::int;
SELECT 1/((NOT EXISTS(SELECT FROM stock_operational.movements WHERE id='UAT-TRANSFER-AI-DEMO-20261207'))
  AND (NOT EXISTS(SELECT FROM stock_operational.movement_details WHERE starts_with(id,'UAT-TRANSFER-AI-ITEM-20261207-')))
  AND (NOT EXISTS(SELECT FROM stock_operational.products WHERE starts_with("productCode",'UAT-TRANSFER-AI-')))
  AND (NOT EXISTS(SELECT FROM stock_operational.media WHERE starts_with("sourceUrl",'/assets/movement-ai-uat/'))))::int;
INSERT INTO stock_operational.media(provider,"sourceUrl","fileName","mimeType","createdBy")
 SELECT 'external_url','/assets/movement-ai-uat/'||file||'.png',file||'.png','image/png','synthetic-movement-ai-uat'
 FROM (VALUES ('chair-red'),('chair-blue'),('desk'),('red-label'),('unlisted'),('unclear')) files(file);
INSERT INTO stock_operational.products("productCode","productName",variant,"referenceImageMediaId","createdBy")
 SELECT 'UAT-TRANSFER-AI-'||x.code,x.name,x.variant,m.id,'synthetic-movement-ai-uat'
 FROM (VALUES ('CHAIR-RED','Folding chair','Red','chair-red'),
  ('CHAIR-BLUE','Folding chair','Blue','chair-blue'),('DESK','Wooden desk','Brown','desk')) x(code,name,variant,file)
 JOIN stock_operational.media m ON m."sourceUrl"='/assets/movement-ai-uat/'||x.file||'.png';
INSERT INTO stock_operational.movements(id,status,"packingDate","createdAt","updatedAt")
 VALUES('UAT-TRANSFER-AI-DEMO-20261207','created',now(),now(),now());
INSERT INTO stock_operational.movement_details(id,"movementMasterId","shopId","shopName","fromLocationId","fromLocation",
  "toLocationId","toLocation",quantity,remark,status,"productImageMediaId","createdAt","updatedAt")
 SELECT 'UAT-TRANSFER-AI-ITEM-20261207-'||x.slot,'UAT-TRANSFER-AI-DEMO-20261207',
        dest."shopId",dest.shop,src.id,src.name,dest.id,dest.name,1,x.note,'created',m.id,
        now()+x.legacy_seconds*interval '1 second',now()+x.legacy_seconds*interval '1 second'
 FROM (VALUES ('A',1,'Case A · Readable SKU','red-label'),('B',2,'Case B · Unlabeled variant','chair-blue'),
              ('C',3,'Case C · Unlisted product','unlisted'),('D',4,'Case D · Unclear photo','unclear')) x(slot,legacy_seconds,note,file)
 JOIN stock_operational.media m ON m."sourceUrl"='/assets/movement-ai-uat/'||x.file||'.png'
 CROSS JOIN (SELECT l.id,l.name FROM stock_operational.stock_locations l JOIN stock_operational.movement_location_settings s
  ON s."defaultSourceLocationId"=l.id AND s.singleton WHERE l.type='warehouse' AND l."deletedAt" IS NULL) src
 CROSS JOIN (SELECT l.id,l.name,l."shopId",s.name AS shop FROM stock_operational.stock_locations l
  JOIN stock_operational.shops s ON s.id=l."shopId" WHERE l.type='shop' AND l."deletedAt" IS NULL AND s."deletedAt" IS NULL AND s.active
  ORDER BY (s.id='UAT-DEST-SOURCE-20261204') DESC,l.id LIMIT 1) dest;
SELECT 1/((SELECT count(*)=4 FROM stock_operational.movement_details WHERE "movementMasterId"='UAT-TRANSFER-AI-DEMO-20261207'))::int;
