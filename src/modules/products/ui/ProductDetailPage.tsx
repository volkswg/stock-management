'use client';

import {useEffect,useState} from 'react';
import {ArrowLeftOutlined,ReloadOutlined} from '@ant-design/icons';
import {Alert,Button,Card,ConfigProvider,Descriptions,Image,Space,Spin,Typography} from 'antd';
import {drivePhotoPreview} from '@/shared/lib/drive-photo-preview';
import type {Product} from '../contracts';
import {CatalogueRequestError,readCatalogueProduct} from '../browser';
import {ProductReceiptStock} from '@/modules/inventory/ui/ProductReceiptStock';
import {ProductLinkedMovements} from '@/modules/inventory/ui/ProductLinkedMovements';
import styles from './productMaster.module.css';

const timestamp=(value:string)=>value?new Date(value).toLocaleString('en-GB',{timeZone:'Asia/Bangkok'}):'—';
export function ProductDetailPage({productId}:{productId:string}){
 const [result,setResult]=useState<{id:string;product?:Product;error?:string}>();
 const [refresh,setRefresh]=useState(0),[loading,setLoading]=useState(true);
 useEffect(()=>{
  let active=true;
  async function load(){
   try{
    const {product}=await readCatalogueProduct(productId);
    if(product.id!==productId)throw new Error('Could not confirm the selected product.');
    if(active)setResult({id:productId,product});
   }catch(e){if(active)setResult({id:productId,error:e instanceof CatalogueRequestError&&e.status===404?'Product not found.':e instanceof Error?e.message:'Could not load the product.'});}
   finally{if(active)setLoading(false);}
  }
  void load();return()=>{active=false;};
 },[productId,refresh]);
 const current=result?.id===productId?result:undefined;
 const product=current?.product;
 const photo=drivePhotoPreview(product?.imageUrl??'');
 const waiting=loading||!current;
 return <ConfigProvider theme={{token:{colorPrimary:'#157347',colorBgLayout:'#f3f5f4',colorBorderSecondary:'#e1e5e2',borderRadius:6,fontFamily:'Arial, Helvetica, sans-serif'},components:{Table:{headerBg:'#f7f8f7',headerColor:'#66716b'}}}}>
  <div className={styles.shell}><main className={styles.page}>
   <Button href="/products" type="text" icon={<ArrowLeftOutlined/>}>Product Master</Button>
   <div className={styles.header}><div><Typography.Text className={styles.eyebrow}>Stock</Typography.Text><Typography.Title level={1}>{product?.productName||'Product details'}</Typography.Title><Typography.Text type="secondary">Product information, linked movements and confirmed receiving history.</Typography.Text></div><Button icon={<ReloadOutlined/>} loading={waiting} onClick={()=>{setLoading(true);setRefresh(value=>value+1);}}>Refresh product</Button></div>
   <Space orientation="vertical" size="large" style={{width:'100%'}}>
    {current?.error?<Alert type="error" showIcon title={current.error} description="Return to Product Master or refresh to try again."/>:null}
    {waiting?<Spin tip="Loading product…"><div style={{minHeight:120}}/></Spin>:product?<>
     {product.deletedAt?<Alert type="info" showIcon title="This product is archived. Existing links and receipt history are kept."/>:null}
     <Card title="Product information"><Space align="start" wrap size="large">
      {photo.preview?<Image width={144} height={144} style={{objectFit:'cover'}} src={photo.preview}
        preview={{src:drivePhotoPreview(product.imageUrl,1600).preview}} alt={product.productName}/>:null}
      <Descriptions style={{maxWidth:'100%',overflowWrap:'anywhere'}} column={1} items={[
       {key:'id',label:'Product ID',children:product.id},
       {key:'code',label:'Product code',children:product.productCode||'—'},
       {key:'variant',label:'Variant',children:product.variant||'—'},
       ...(product.excludeFromMovementAI?[{key:'movement-ai',label:'Movement AI suggestions',children:'Excluded'}]:[]),
       {key:'created',label:'Created (Bangkok)',children:timestamp(product.createdAt)},
       {key:'updated',label:'Updated (Bangkok)',children:timestamp(product.updatedAt)},
      ]}/>
     </Space></Card>
     <Card title={<h2 className={styles.sectionTitle}>Linked movement items</h2>}>
      <ProductLinkedMovements key={`${product.id}:${refresh}`} productId={product.id}
        matchProduct={!product.deletedAt && photo.driveViewer ? {name:product.productName,imageUrl:product.imageUrl} : undefined}/>
     </Card>
     <Card title="Received stock"><ProductReceiptStock key={product.id+':'+refresh} productId={product.id}/></Card>
    </>:null}
   </Space>
  </main></div>
 </ConfigProvider>;
}
