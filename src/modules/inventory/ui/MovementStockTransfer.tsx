'use client';

import {useEffect,useId,useRef,useState} from 'react';
import {PictureOutlined} from '@ant-design/icons';
import {Alert,Button,Image,Input,Modal,Popconfirm,Select,Space,Tag,Typography} from 'antd';
import {searchCatalogue} from '@/modules/products/browser';
import type {Product} from '@/modules/products/contracts';
import type {MovementAIResult} from '../movement-ai-contracts';
import type {TransferCommand, TransferReview} from '../transfer-contracts';
import {drivePhotoPreview} from '@/shared/lib/drive-photo-preview';
import {ProductReferencePhoto} from './ProductReferencePhoto';
import {pendingTransfer,readTransfer,retryTransfer,saveTransfer,transferPath} from '../transfer-browser';
import styles from './movementProductPicker.module.css';

const message=(error:unknown)=>error instanceof Error?error.message:'Could not load stock transfer.';
const comparisonPhotoHeight='var(--movement-comparison-photo-height)';
type ProductOption={value:string;label:string;photo:string};

function ProductOptionPhoto({source}:{source:string}) {
  const [failed,setFailed]=useState(false);
  return <span className={styles.thumbnail} aria-hidden="true">
    {source&&!failed?
      // Use a small Drive thumbnail, not the original or the Drive viewer.
      // eslint-disable-next-line @next/next/no-img-element
      <img src={source} alt="" width={40} height={40} loading="lazy" decoding="async" onError={()=>setFailed(true)}/>:
      <PictureOutlined/>}
  </span>;
}

export function MovementStockTransfer({master,item,disabled,onChanged,purpose,requestPhoto,linkedLabel}:{
  master:string;item:string;disabled:boolean;onChanged:(productChanged:boolean)=>void;
  purpose:'identify'|'stock';requestPhoto?:string;linkedLabel?:string;
}) {
  const identifying=purpose==='identify';
  const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[review,setReview]=useState<TransferReview>();
  const [options,setOptions]=useState<Product[]>([]),[query,setQuery]=useState(''),[choice,setChoice]=useState<string>();
  const [pending,setPending]=useState(false),[error,setError]=useState(''),[searchError,setSearchError]=useState(''),[note,setNote]=useState('');
  const [aiEnabled,setAIEnabled]=useState(false),[aiBusy,setAIBusy]=useState(false),[aiError,setAIError]=useState('');
  const [aiResult,setAIResult]=useState<MovementAIResult>();
  const aiFlight=useRef<AbortController|null>(null);
  const flight=useRef(false);
  const pickerId=useId();
  const path=transferPath(master,item);
  useEffect(()=>{
    if(!identifying||!open||pending)return;
    const controller=new AbortController();
    const timer=setTimeout(()=>{
      void searchCatalogue(query,{signal:controller.signal}).then(result=>{
        if(!controller.signal.aborted){setOptions(result.products.filter(p=>!p.deletedAt));setSearchError('');}
      }).catch(error=>{if(!controller.signal.aborted)setSearchError(message(error));});
    },query?220:0);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[identifying,open,pending,query]);

  const aiPath=`/api/movements/${encodeURIComponent(master)}/items/${encodeURIComponent(item)}/product-suggestion`;
  useEffect(()=>{
    if(!identifying||!open||!requestPhoto)return;
    const controller=new AbortController();
    void fetch(aiPath,{cache:'no-store',signal:controller.signal}).then(async res=>{
      const data=res.ok?await res.json():null;
      if(!controller.signal.aborted)setAIEnabled(data?.enabled===true);
    }).catch(()=>{if(!controller.signal.aborted)setAIEnabled(false);});
    return ()=>{controller.abort();aiFlight.current?.abort();aiFlight.current=null;};
  },[aiPath,identifying,item,master,open,requestPhoto]);

  async function suggest() {
    if(aiFlight.current||busy||!aiEnabled||!requestPhoto)return;
    const controller=new AbortController();
    aiFlight.current=controller;
    setAIBusy(true);setAIError('');setAIResult(undefined);
    try {
      const response=await fetch(aiPath,{method:'POST',cache:'no-store',signal:controller.signal});
      const data=await response.json();
      if(!response.ok||!Array.isArray(data.suggestions)||!data.usage){
        throw new Error(typeof data.error==='string'?data.error:'AI suggestions are unavailable. Search manually.');
      }
      if(!controller.signal.aborted)setAIResult(data);
    }catch(error){
      if(!controller.signal.aborted)setAIError(message(error));
    }finally{
      if(aiFlight.current===controller){aiFlight.current=null;setAIBusy(false);}
    }
  }

  async function load() {
    if(flight.current)return;
    aiFlight.current?.abort();aiFlight.current=null;setAIBusy(false);setAIResult(undefined);setAIError('');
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
      onChanged(identifying);
      if(identifying&&(mode==='link'||mode==='retry'))setOpen(false);
    }catch(error){
      setError(message(error));
      try{setPending(!!pendingTransfer(path));}catch{setPending(true);}
    }finally{flight.current=false;setBusy(false);}
  }
  const posted=review?.last&&review.last.reversesId===null;
  const validQty=!!review&&/^[1-9][0-9]{0,15}$/.test(review.quantity)&&BigInt(review.quantity)<=BigInt('9007199254740991');
  const enough=validQty&&review?.available!==null&&review?.available!==undefined&&BigInt(review.available)>=BigInt(review.quantity);
  const canPost=!disabled&&!busy&&!!review?.delivered&&review.eligibleRoute&&!!review.productId&&enough;
  const pickerOptions=[...(aiResult?.suggestions??[]),...options.filter(product=>!aiResult?.suggestions.some(match=>match.id===product.id))];
  const selected=pickerOptions.find(product=>product.id===choice);
  const expandedCompare=identifying&&!pending&&!!review&&!!selected;
  const buttonLabel=identifying?(linkedLabel?'Change product':'Identify product'):'Stock transfer';
  return <>
    <Button disabled={disabled} type={identifying&&!linkedLabel?'primary':'default'} onClick={()=>{setOpen(true);void load();}}>{buttonLabel}</Button>
    <Modal title={identifying?'Identify restock product':'Stock transfer'} open={open} width={expandedCompare?880:undefined}
      onCancel={()=>{if(!busy)setOpen(false);}} closable={!busy} footer={null}>
      <Space orientation="vertical" style={{width:'100%'}}>
        {error?<Alert type="error" showIcon title={error}/>:null}
        {pending?<Alert type="warning" showIcon title="A previous save needs confirmation. Retry its unchanged request."/>:null}
        {pending?<Button type="primary" loading={busy} disabled={disabled} onClick={()=>void command('retry')}>Retry saved transfer</Button>:null}
        {!pending&&review&&identifying?<>
          {!posted?<div className={styles.picker}>
            <label htmlFor={pickerId}>Product Master</label>
            <div className={styles.pickerControls}>
              <Select<string,ProductOption> id={pickerId} className={styles.pickerSelect} aria-label="Product Master"
                showSearch={{filterOption:false,onSearch:setQuery}} value={choice}
                disabled={busy||disabled} placeholder="Search products"
                virtual={false} listHeight={240} popupMatchSelectWidth={false}
                classNames={{popup:{root:styles.pickerPopup}}}
                options={pickerOptions.map(product=>({value:product.id,label:[product.productCode,product.productName,product.variant].filter(Boolean).join(' · '),photo:drivePhotoPreview(product.imageUrl,96).preview}))}
                optionRender={({data})=><span className={styles.option}>
                  <ProductOptionPhoto key={data.photo} source={data.photo}/>
                  <span className={styles.label}>{data.label}</span>
                </span>}
                onChange={setChoice}/>
              {aiEnabled&&requestPhoto?<Button className={styles.pickerSuggest} onClick={()=>void suggest()}
                loading={aiBusy} disabled={busy||disabled}>Suggest with AI</Button>:null}
            </div>
          </div>:null}
          <Typography.Text type="secondary">Use the staff request photo to identify the matching Product Master record. Saving a match does not move stock.</Typography.Text>
          {!posted?<>
            {aiEnabled&&requestPhoto&&(aiError||aiResult)?<div className={styles.aiSuggestions}>
              {aiError?<Alert showIcon type="warning" title={aiError}/>:null}
              {aiResult?<>
                {aiResult.suggestions.length ? <div className={styles.aiCandidates} aria-label="Possible Product Master matches">
                  {aiResult.suggestions.map(candidate=>{
                    const label=[candidate.productCode,candidate.productName,candidate.variant].filter(Boolean).join(' · ');
                    return <Button key={candidate.id} aria-pressed={choice===candidate.id} disabled={busy||disabled}
                      onClick={()=>setChoice(candidate.id)}>
                      <ProductOptionPhoto source={drivePhotoPreview(candidate.imageUrl,96).preview}/>
                      <span>{label}</span>
                    </Button>;
                  })}
                </div>:<Alert showIcon type="info" title="No clear match. Search Product Master manually."/>}
                <Typography.Text type="secondary" className={styles.aiUsage} aria-live="polite">
                  {aiResult.reused?'Reused this suggestion. No new model call.':
                    `${aiResult.usage.calls} AI ${aiResult.usage.calls===1?'call':'calls'}${aiResult.usage.inputTokens===null?' · token usage unavailable':` · ${aiResult.usage.inputTokens} input / ${aiResult.usage.outputTokens} output tokens`}`}
                </Typography.Text>
              </>:null}
            </div>:null}
            {searchError?<Alert type="error" showIcon title={searchError}/>:null}
          </>:<Alert type="info" showIcon title="Reverse the posted transfer before changing the product."/>}
          <div className={styles.comparison} data-expanded={expandedCompare} role="group" aria-label="Photo comparison">
            <div><Typography.Text strong>Staff request photo</Typography.Text>
              {requestPhoto?<Image width="100%" height={comparisonPhotoHeight} style={{objectFit:'contain'}} src={requestPhoto} alt="Staff request photo"/>:
                <div><Typography.Text type="secondary">No request photo</Typography.Text></div>}</div>
            <div><Typography.Text strong>Product Master reference</Typography.Text>
              {selected?.imageUrl?<ProductReferencePhoto key={selected.id+':'+selected.imageUrl} source={selected.imageUrl} height={comparisonPhotoHeight}/>:
                <div><Typography.Text type="secondary">{selected?'This product has no reference photo.':review.productLabel??'Choose a product to compare.'}</Typography.Text></div>}</div>
          </div>
          {!posted?<Button type="primary" loading={busy} disabled={!choice||choice===review.productId||disabled} onClick={()=>void command('link')}>Confirm product</Button>:null}
        </>:null}
        {!pending&&review&&!identifying?<>
          <Typography.Text strong>{review.from??'Unmapped source'} → {review.to??'Unmapped destination'}</Typography.Text>
          <Typography.Text>Saved quantity: {review.quantity||'Not entered'}</Typography.Text>
          {review.last?<Tag color={posted?'green':'default'}>{posted?'Stock posted':'Transfer reversed'}</Tag>:null}
          <Typography.Text>{review.productLabel??'Identify the Product Master record on the movement first.'}</Typography.Text>
          {posted?<>
            <Typography.Text type="secondary">Reverse this transfer before changing the linked product or saved quantity.</Typography.Text>
            <label>Reversal reason<Input.TextArea aria-label="Reversal reason" disabled={busy||disabled} maxLength={1000} value={note} onChange={event=>setNote(event.target.value)}/></label>
            <Popconfirm title="Return this stock to Home?" okText="Reverse transfer" onConfirm={()=>command('reverse')}>
              <Button danger loading={busy} disabled={!note.trim()||disabled}>Reverse stock transfer</Button>
            </Popconfirm>
          </>:<>
            <Typography.Text>Available at Home: {review.available??'Identify the product to check'}</Typography.Text>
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
        <Button disabled={busy} onClick={()=>void load()}>Refresh details</Button>
      </Space>
    </Modal>
  </>;
}
