'use client';

import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Input,Modal,Popconfirm,Select,Space,Tag,Typography} from 'antd';
import {searchCatalogue} from '@/modules/products/browser';
import type {Product} from '@/modules/products/contracts';
import type {TransferCommand, TransferReview} from '../transfer-contracts';
import {pendingTransfer,readTransfer,retryTransfer,saveTransfer,transferPath} from '../transfer-browser';

const message=(error:unknown)=>error instanceof Error?error.message:'Could not load stock transfer.';
export function MovementStockTransfer({master,item,disabled,onChanged}:{
  master:string;item:string;disabled:boolean;onChanged:()=>void;
}) {
  const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[review,setReview]=useState<TransferReview>();
  const [options,setOptions]=useState<Product[]>([]),[query,setQuery]=useState(''),[choice,setChoice]=useState<string>();
  const [pending,setPending]=useState(false),[error,setError]=useState(''),[searchError,setSearchError]=useState(''),[note,setNote]=useState('');
  const flight=useRef(false);
  const path=transferPath(master,item);
  useEffect(()=>{
    if(!open||pending)return;
    const controller=new AbortController();
    const timer=setTimeout(()=>{
      void searchCatalogue(query,{signal:controller.signal}).then(result=>{
        if(!controller.signal.aborted){setOptions(result.products.filter(p=>!p.deletedAt));setSearchError('');}
      }).catch(error=>{if(!controller.signal.aborted)setSearchError(message(error));});
    },query?220:0);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[open,pending,query]);

  async function load() {
    if(flight.current)return;
    flight.current=true;setBusy(true);setError('');setReview(undefined);setChoice(undefined);
    try{
      setPending(!!pendingTransfer(path));
      setReview((await readTransfer(path)).review);
    }catch(error){setError(message(error));}
    finally{flight.current=false;setBusy(false);}
  }
  async function command(mode:TransferCommand['mode']|'retry') {
    if(flight.current||disabled||(!review&&mode!=='retry'))return;
    flight.current=true;setBusy(true);setError('');
    try{
      const current=mode==='retry'?await retryTransfer(path):await saveTransfer(path,{
        mode,revision:review!.revision,expectedPostingId:review!.last?.id??null,
        ...(mode==='link'?{productId:choice}:mode==='reverse'?{note}:{}),
      });
      setReview(current.review);setChoice(undefined);setNote('');setPending(false);
      onChanged();
    }catch(error){
      setError(message(error));
      try{setPending(!!pendingTransfer(path));}catch{setPending(true);}
    }finally{flight.current=false;setBusy(false);}
  }
  const posted=review?.last&&review.last.reversesId===null;
  const validQty=!!review&&/^[1-9][0-9]{0,15}$/.test(review.quantity)&&BigInt(review.quantity)<=BigInt('9007199254740991');
  const enough=validQty&&review?.available!==null&&review?.available!==undefined&&BigInt(review.available)>=BigInt(review.quantity);
  const canPost=!disabled&&!busy&&!!review?.delivered&&review.eligibleRoute&&!!review.productId&&enough;
  return <>
    <Button disabled={disabled} onClick={()=>{setOpen(true);void load();}}>Stock transfer</Button>
    <Modal title="Stock transfer" open={open} onCancel={()=>{if(!busy)setOpen(false);}} closable={!busy} footer={null}>
      <Space orientation="vertical" style={{width:'100%'}}>
        {error?<Alert type="error" showIcon title={error}/>:null}
        {pending?<Alert type="warning" showIcon title="A previous save needs confirmation. Retry its unchanged request."/>:null}
        {pending?<Button type="primary" loading={busy} disabled={disabled} onClick={()=>void command('retry')}>Retry saved transfer</Button>:null}
        {!pending&&review?<>
          <Typography.Text strong>{review.from??'Unmapped source'} → {review.to??'Unmapped destination'}</Typography.Text>
          <Typography.Text>Saved quantity: {review.quantity||'Not entered'}</Typography.Text>
          {review.last?<Tag color={posted?'green':'default'}>{posted?'Stock posted':'Transfer reversed'}</Tag>:null}
          <Typography.Text>{review.productLabel??'No Product Master record linked'}</Typography.Text>
          {posted?<>
            <Typography.Text type="secondary">Reverse this transfer before changing the linked product or saved quantity.</Typography.Text>
            <label>Reversal reason<Input.TextArea aria-label="Reversal reason" disabled={busy||disabled} maxLength={1000} value={note} onChange={event=>setNote(event.target.value)}/></label>
            <Popconfirm title="Return this stock to Home?" okText="Reverse transfer" onConfirm={()=>command('reverse')}>
              <Button danger loading={busy} disabled={!note.trim()||disabled}>Reverse stock transfer</Button>
            </Popconfirm>
          </>:<>
            {searchError?<Alert type="error" showIcon title={searchError}/>:null}
            <label>Product Master<Select aria-label="Product Master" showSearch={{filterOption:false,onSearch:setQuery}} value={choice}
              disabled={busy||disabled} style={{width:'100%'}} placeholder="Search name, code or variant"
              options={options.map(product=>({value:product.id,label:[product.productCode,product.productName,product.variant].filter(Boolean).join(' · ')}))}
              onChange={setChoice}/></label>
            <Button loading={busy} disabled={!choice||choice===review.productId||disabled} onClick={()=>void command('link')}>Save product link</Button>
            <Typography.Text>Available at Home: {review.available??'Link a product to check'}</Typography.Text>
            {!review.delivered?<Typography.Text type="secondary">Mark the movement delivered before posting stock.</Typography.Text>:null}
            {!review.eligibleRoute?<Typography.Text type="secondary">This item needs mapped Home and shop locations.</Typography.Text>:null}
            {review.delivered&&review.eligibleRoute&&review.productId&&validQty&&!enough?
              <Typography.Text type="warning">Home doesn’t have enough tracked stock.</Typography.Text>:null}
            {!validQty?<Typography.Text type="secondary">Save a positive whole-piece quantity before posting.</Typography.Text>:null}
            <Popconfirm title="Post this stock transfer?" description={`Move ${review.quantity} pieces from ${review.from} to ${review.to}.`}
              okText="Post transfer" disabled={!canPost} onConfirm={()=>command('post')}>
              <Button type="primary" loading={busy} disabled={!canPost}>Post stock transfer</Button>
            </Popconfirm>
          </>}
        </>:null}
        <Button disabled={busy} onClick={()=>void load()}>Refresh transfer details</Button>
      </Space>
    </Modal>
  </>;
}
