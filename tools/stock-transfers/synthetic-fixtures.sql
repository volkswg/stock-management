-- Disposable/isolated-staging fixtures only. No update or delete of an existing row.
BEGIN;
SELECT 1/coalesce((SELECT purpose='isolated-staging' AND isolation_id::text=current_setting('stock.expected_isolation_id',true)
 FROM stock_operational.environment WHERE singleton),false)::int;
SELECT 1/(EXISTS(SELECT FROM stock_operational.movement_location_settings WHERE singleton))::int;
INSERT INTO stock_operational.shops(id,name,active) VALUES('UAT-TRANSFER-SHOP','UAT Transfer Shop',true);
INSERT INTO stock_operational.stock_locations(name,type,"shopId") VALUES('UAT Transfer Shop','shop','UAT-TRANSFER-SHOP');
INSERT INTO stock_operational.products("productCode","productName",variant)
 VALUES('UAT-TRANSFER-SMOKE','UAT Transfer Smoke Chair','Blue'),('UAT-TRANSFER-DEMO','UAT Transfer Demo Chair','Red');
INSERT INTO stock_operational.orders(id,status,seller)
 VALUES('UAT-TRANSFER-SMOKE-ORDER','complete','Synthetic UAT'),('UAT-TRANSFER-DEMO-ORDER','complete','Synthetic UAT');
INSERT INTO stock_operational.order_items("orderId","productId","deliveredQuantity")
 SELECT 'UAT-TRANSFER-'||x.name||'-ORDER',p.id,10
 FROM (VALUES ('SMOKE'),('DEMO')) x(name) JOIN stock_operational.products p ON p."productCode"='UAT-TRANSFER-'||x.name;
INSERT INTO stock_operational.movements(id,status)
 VALUES('UAT-TRANSFER-SMOKE','delivered'),('UAT-TRANSFER-DEMO','delivered'),('UAT-TRANSFER-DRAFT','created');
INSERT INTO stock_operational.movement_details
 (id,"movementMasterId","shopId","shopName","fromLocationId","toLocationId","fromLocation","toLocation",quantity,status)
 SELECT v.id,v.master,'UAT-TRANSFER-SHOP','UAT Transfer Shop',f.id,t.id,f.name,t.name,v.quantity,v.status
 FROM (VALUES
 ('UAT-TRANSFER-ITEM-3','UAT-TRANSFER-SMOKE',3,'delivered'),
 ('UAT-TRANSFER-ITEM-8A','UAT-TRANSFER-SMOKE',8,'delivered'),
 ('UAT-TRANSFER-ITEM-8B','UAT-TRANSFER-SMOKE',8,'delivered'),
 ('UAT-TRANSFER-ITEM-D','UAT-TRANSFER-DEMO',3,'delivered'),
 ('UAT-TRANSFER-ITEM-N','UAT-TRANSFER-DRAFT',3,'created')
 ) v(id,master,quantity,status)
 CROSS JOIN stock_operational.movement_location_settings s JOIN stock_operational.stock_locations f ON f.id=s."defaultSourceLocationId"
 CROSS JOIN stock_operational.stock_locations t WHERE t."shopId"='UAT-TRANSFER-SHOP';
COMMIT;
