-- Tests on a populated clone run separately from API tests that start empty.
INSERT INTO stock_operational.shops(id,name,active) VALUES ('CI-UPGRADE-SHOP','Synthetic upgrade shop',true);
INSERT INTO stock_operational.orders(id,status,seller,"totalPrice","createdAt")
VALUES ('CI-UPGRADE-ORDER','complete','Synthetic upgrade seller',12.34,'2026-11-01T00:00:00Z');
INSERT INTO stock_operational.products("productCode","productName")
VALUES ('CI-UPGRADE-PRODUCT','Synthetic upgrade product');
INSERT INTO stock_operational.order_items("orderId","productCode","quoteQuantity","deliveredQuantity","productId")
SELECT 'CI-UPGRADE-ORDER','CI-UPGRADE-PRODUCT',2,2,id
FROM stock_operational.products WHERE "productCode"='CI-UPGRADE-PRODUCT';
-- Reserve an unused ID so the round trip also tests sequence high-water state.
SELECT nextval('stock_operational.order_items_id_seq');
