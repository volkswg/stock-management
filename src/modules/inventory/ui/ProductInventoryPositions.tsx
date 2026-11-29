'use client';

import {useEffect,useState} from 'react';
import {Alert,Button,Space,Table,Typography} from 'antd';
import type {ProductInventory,TransferPosting} from '../transfer-contracts';
import {readProductInventory} from '../transfer-browser';
export function ProductInventoryPositions({productId}:{productId:string}) {
  const [inventory,setInventory]=useState<ProductInventory|null>(null);
  const [busy,setBusy]=useState(true),[error,setError]=useState(''),[hasOlder,setHasOlder]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    void readProductInventory(productId,undefined,controller.signal).then(({inventory})=>{
      if(!controller.signal.aborted){setInventory(inventory);setHasOlder(inventory?.transfers.length===50);}
    }).catch(error=>{if(!controller.signal.aborted)setError(error instanceof Error?error.message:'Could not load tracked stock.');})
      .finally(()=>{if(!controller.signal.aborted)setBusy(false);});
    return ()=>controller.abort();
  },[productId]);
  async function reload(older=false) {
    if(busy)return;
    setBusy(true);setError('');
    try{
      const result=(await readProductInventory(productId,older?inventory?.transfers.at(-1)?.id:undefined)).inventory;
      setHasOlder(result?.transfers.length===50);
      setInventory(prev=>result&&older&&prev?{...result,transfers:[...prev.transfers,...result.transfers]}:result);
    }catch(error){setError(error instanceof Error?error.message:'Could not load tracked stock.');}
    finally{setBusy(false);}
  }
  if(error&&!inventory)return <Alert type="error" showIcon title={error}/>;
  if(!inventory)return null;
  return <Space orientation="vertical" style={{width:'100%'}}>
    <Typography.Title level={4}>Tracked stock by location</Typography.Title>
    <Typography.Text type="secondary">Confirmed receipts plus posted transfers. Opening stock, sales and unposted movements are not included.</Typography.Text>
    {error?<Alert type="error" showIcon title={error}/>:null}
    <Button loading={busy} onClick={()=>void reload()}>Refresh tracked stock</Button>
    <Table rowKey="locationId" size="small" dataSource={inventory.balances} loading={busy} pagination={false}
      columns={[{title:'Location',dataIndex:'locationName'},{title:'Tracked quantity',dataIndex:'quantity'}]}/>
    <Typography.Title level={4}>Stock transfer history</Typography.Title>
    <Table<TransferPosting> rowKey="id" size="small" scroll={{x:720}} dataSource={inventory.transfers} loading={busy} pagination={{pageSize:10}} columns={[
      {title:'Movement',dataIndex:'movementId',render:value=><a href={'/movements/'+encodeURIComponent(value)}>{value}</a>},
      {title:'From',dataIndex:'from'},{title:'To',dataIndex:'to'},{title:'Quantity',dataIndex:'quantity'},
      {title:'Action',dataIndex:'reversesId',render:value=>value?'Reversal':'Transfer'},{title:'Note',dataIndex:'note'},
      {title:'Posted (Bangkok)',dataIndex:'createdAt',render:value=>new Date(value).toLocaleString('en-GB',{timeZone:'Asia/Bangkok'})},
    ]}/>
    {hasOlder?<Button loading={busy} onClick={()=>void reload(true)}>Load older transfers</Button>:null}
  </Space>;
}
