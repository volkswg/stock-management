'use client';

import {useCallback,useEffect,useId,useRef,useState} from 'react';
import {PictureOutlined} from '@ant-design/icons';
import {Alert,Button,Image,Input,Modal,Popconfirm,Select,Space,Tag,Typography} from 'antd';
import {searchCataloguePage} from '@/modules/products/browser';
import type {Product} from '@/modules/products/contracts';
import {movementAIMaxSeenProducts,type MovementAIResult,type MovementAISuggestion} from '../movement-ai-contracts';
import type {TransferCommand, TransferReview} from '../transfer-contracts';
import {drivePhotoPreview} from '@/shared/lib/drive-photo-preview';
import {ProductReferencePhoto} from './ProductReferencePhoto';
import {pendingTransfer,readTransfer,retryTransfer,saveTransfer,transferPath} from '../transfer-browser';
import styles from './movementProductPicker.module.css';

const message=(error:unknown)=>error instanceof Error?error.message:'Could not load stock transfer.';
const comparisonPhotoHeight='var(--movement-comparison-photo-height)';
type ProductOption={value:string;label:string;photo:string};
type ProductChoice=Pick<Product,'id'|'productCode'|'productName'|'variant'|'imageUrl'>;
type SearchSession={controller:AbortController;query:string;cursor:string|null;loaded:boolean;busy:boolean;failed:boolean};
type AISearch={key:string;result:MovementAIResult;suggestions:MovementAISuggestion[]};
const productLabel=(product:ProductChoice)=>[product.productCode,product.productName,product.variant].filter(Boolean).join(' · ');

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
  const [options,setOptions]=useState<Product[]>([]),[query,setQuery]=useState(''),[choice,setChoice]=useState<ProductChoice>();
  const [pending,setPending]=useState(false),[error,setError]=useState(''),[searchError,setSearchError]=useState(''),[note,setNote]=useState('');
  const [aiEnabled,setAIEnabled]=useState(false),[aiError,setAIError]=useState('');
  const [aiRequest,setAIRequest]=useState<{key:string;more:boolean}>();
  const [aiSearch,setAISearch]=useState<AISearch>();
  const [searchBusy,setSearchBusy]=useState(false);
  const search=useRef<SearchSession|null>(null);
  const aiFlight=useRef<AbortController|null>(null);
  const flight=useRef(false);
  const pickerId=useId();
  const path=transferPath(master,item);
  const loadProducts=useCallback(async (session:SearchSession,retry=false)=>{
    const {controller,query,cursor,loaded}=session;
    if(controller.signal.aborted||session.busy||(loaded&&cursor===null)||(session.failed&&!retry))return;
    session.busy=true;session.failed=false;setSearchBusy(true);setSearchError('');
    try {
      const page=await searchCataloguePage(query,cursor,{signal:controller.signal});
      if(controller.signal.aborted)return;
      session.cursor=page.nextCursor??null;session.loaded=true;
      setOptions(previous=>{
        const current=loaded?previous:[];
        const seen=new Set(current.map(product=>product.id));
        const next=page.products.filter(product=>{
          if(product.deletedAt||seen.has(product.id))return false;
          seen.add(product.id);return true;
        });
        return [...current,...next];
      });
    }catch(error){
      if(!controller.signal.aborted){session.failed=true;setSearchError(message(error));}
    }finally{
      session.busy=false;
      if(!controller.signal.aborted)setSearchBusy(false);
    }
  },[]);

  useEffect(()=>{
    if(!identifying||!open||pending)return;
    const session:SearchSession={controller:new AbortController(),query,cursor:null,loaded:false,busy:false,failed:false};
    search.current=session;
    const timer=setTimeout(()=>void loadProducts(session),query?220:0);
    return ()=>{clearTimeout(timer);session.controller.abort();search.current=null;};
  },[identifying,open,pending,query,loadProducts]);

  function changeSearch(value:string) {
    if(value===query)return;
    search.current?.controller.abort();
    setOptions([]);setSearchError('');setSearchBusy(false);setQuery(value);
  }

  function openReview() {
    setQuery('');setOptions([]);setSearchError('');setSearchBusy(false);
    setOpen(true);void load();
  }

  const aiPath=`/api/movements/${encodeURIComponent(master)}/items/${encodeURIComponent(item)}/product-suggestion`;
  const aiKey=JSON.stringify([aiPath,requestPhoto]);
  const activeSearch=aiSearch?.key===aiKey?aiSearch:undefined;
  const aiResult=activeSearch?.result;
  const aiSuggestions=activeSearch?.suggestions??[];
  const aiBusy=aiRequest?.key===aiKey?aiRequest:undefined;
  useEffect(()=>{
    if(!identifying||!open||!requestPhoto)return;
    const controller=new AbortController();
    void fetch(aiPath,{cache:'no-store',signal:controller.signal}).then(async res=>{
      const data=res.ok?await res.json():null;
      if(!controller.signal.aborted)setAIEnabled(data?.enabled===true);
    }).catch(()=>{if(!controller.signal.aborted)setAIEnabled(false);});
    return ()=>{controller.abort();aiFlight.current?.abort();aiFlight.current=null;};
  },[aiPath,identifying,item,master,open,requestPhoto]);

  async function suggest(more=false) {
    if(aiFlight.current||busy||!aiEnabled||!requestPhoto)return;
    const previous=more?aiSuggestions:[];
    if(more&&(!previous.length||previous.length>=movementAIMaxSeenProducts))return;
    const seen=new Set(previous.map(({id})=>id));
    const query=new URLSearchParams();
    for(const id of seen)query.append('seen',id);
    const controller=new AbortController();
    aiFlight.current=controller;
    setAIRequest({key:aiKey,more});setAIError('');
    if(!more)setAISearch(undefined);
    try {
      const response=await fetch(more?`${aiPath}?${query}`:aiPath,{method:'POST',cache:'no-store',signal:controller.signal});
      const data=await response.json();
      if(!response.ok||!Array.isArray(data.suggestions)||!data.usage){
        throw new Error(typeof data.error==='string'?data.error:'AI suggestions are unavailable. Search manually.');
      }
      if(!controller.signal.aborted){
        const result:MovementAIResult=data;
        const fresh=result.suggestions.filter(({id})=>!seen.has(id));
        setAISearch({key:aiKey,result:{...result,suggestions:fresh},suggestions:[...previous,...fresh]});
      }
    }catch(error){
      if(!controller.signal.aborted)setAIError(message(error));
    }finally{
      if(aiFlight.current===controller){aiFlight.current=null;setAIRequest(undefined);}
    }
  }

  async function load() {
    if(flight.current)return;
    aiFlight.current?.abort();aiFlight.current=null;setAIRequest(undefined);setAISearch(undefined);setAIError('');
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
        ...(mode==='link'?{productId:choice?.id}:mode==='reverse'?{note}:{}),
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
  const pickerOptions=[...aiSuggestions,...options.filter(product=>!aiSuggestions.some(match=>match.id===product.id))];
  const selected=choice;
  const expandedCompare=identifying&&!pending&&!!review&&!!selected;
  const buttonLabel=identifying?(linkedLabel?'Change product':'Identify product'):'Stock transfer';
  return <>
    <Button disabled={disabled} type={identifying&&!linkedLabel?'primary':'default'} onClick={openReview}>{buttonLabel}</Button>
    <Modal title={identifying?'Identify product':'Stock transfer'} open={open} width={expandedCompare?880:undefined}
      onCancel={()=>{if(!busy)setOpen(false);}} closable={!busy} footer={null}>
      <Space orientation="vertical" style={{width:'100%'}}>
        {error?<Alert type="error" showIcon title={error}/>:null}
        {pending?<Alert type="warning" showIcon title={identifying?'Previous save pending.':'A previous save needs confirmation. Retry its unchanged request.'}/>:null}
        {pending?<Button type="primary" loading={busy} disabled={disabled} onClick={()=>void command('retry')}>{identifying?'Retry save':'Retry saved transfer'}</Button>:null}
        {!pending&&review&&identifying?<>
          {!posted?<div className={styles.picker}>
            <label htmlFor={pickerId}>Product Master</label>
            <div className={styles.pickerControls}>
              <Select<string,ProductOption> id={pickerId} className={styles.pickerSelect} aria-label="Product Master"
                showSearch={{filterOption:false,onSearch:changeSearch}} value={choice?.id}
                labelRender={({label})=>choice?productLabel(choice):label}
                loading={searchBusy}
                onPopupScroll={({currentTarget})=>{
                  const {scrollHeight,scrollTop,clientHeight}=currentTarget;
                  if(search.current?.loaded&&scrollHeight-scrollTop-clientHeight<=48)void loadProducts(search.current);
                }}
                disabled={busy||disabled} placeholder="Search products"
                virtual={false} listHeight={240} popupMatchSelectWidth={false}
                classNames={{popup:{root:styles.pickerPopup}}}
                popupRender={menu=><>{menu}{searchError?<div className={styles.searchFailure}>
                  <Typography.Text type="danger" role="status">{searchError}</Typography.Text>
                  <Button size="small" onMouseDown={event=>event.preventDefault()}
                    onClick={()=>{if(search.current)void loadProducts(search.current,true);}}>Retry products</Button>
                </div>:null}</>}
                options={pickerOptions.map(product=>({value:product.id,label:productLabel(product),photo:drivePhotoPreview(product.imageUrl,96).preview}))}
                optionRender={({data})=><span className={styles.option}>
                  <ProductOptionPhoto key={data.photo} source={data.photo}/>
                  <span className={styles.label}>{data.label}</span>
                </span>}
                onChange={value=>setChoice(pickerOptions.find(product=>product.id===value))}/>
              {aiEnabled&&requestPhoto?<Button className={styles.pickerSuggest} onClick={()=>void suggest()}
                loading={!!aiBusy&&!aiBusy.more} disabled={busy||disabled||aiBusy?.more}>Suggest with AI</Button>:null}
            </div>
          </div>:null}
          {!posted?<>
            {aiEnabled&&requestPhoto&&(aiError||aiResult)?<div className={styles.aiSuggestions}>
              {aiError?<Alert showIcon type="warning" title={aiError}/>:null}
              {aiResult?<>
                {aiSuggestions.length ? <div className={styles.aiCandidates} aria-label="Suggested products">
                  {aiSuggestions.map(candidate=>{
                    const label=productLabel(candidate);
                    return <Button key={candidate.id} aria-pressed={choice?.id===candidate.id} disabled={busy||disabled}
                      onClick={()=>setChoice(candidate)}>
                      <ProductOptionPhoto source={drivePhotoPreview(candidate.imageUrl,96).preview}/>
                      <span>{label}</span>
                    </Button>;
                  })}
                </div>:null}
                {aiResult.suggestions.length===0?<Alert showIcon type="info"
                  title={aiSuggestions.length?'No more likely matches. Search manually.':'No match. Search manually.'}/>:null}
                {aiResult.suggestions.length>0&&aiSuggestions.length<movementAIMaxSeenProducts?
                  <Button aria-label="Check more" onClick={()=>void suggest(true)} loading={!!aiBusy?.more} disabled={busy||disabled||!!aiBusy}>
                    Check more
                  </Button>:null}
                {aiResult.unavailablePhotos ? <Typography.Text type="secondary">
                  Some Product Master photos could not be checked.
                </Typography.Text> : null}
                {aiResult.additionalMatchesUnavailable ? <Typography.Text type="secondary" aria-live="polite">
                  Saved photo match found. Additional suggestions are temporarily unavailable.
                </Typography.Text> : <Typography.Text type="secondary" className={styles.aiUsage} aria-live="polite">
                  {aiResult.reused?'Reused · no AI call':
                    aiResult.usage.calls===0&&aiResult.suggestions.length?'Matched saved photo · no AI call':
                      `${aiResult.usage.calls} AI ${aiResult.usage.calls===1?'call':'calls'}${aiResult.usage.inputTokens===null?'':` · ${aiResult.usage.inputTokens} in / ${aiResult.usage.outputTokens} out tokens`}`}
                </Typography.Text>}
              </>:null}
            </div>:null}
          </>:<Alert type="info" showIcon title="Reverse the transfer to change the product."/>}
          <div className={styles.comparison} data-expanded={expandedCompare} role="group" aria-label="Photo comparison">
            <div><Typography.Text strong>Request photo</Typography.Text>
              {requestPhoto?<Image width="100%" height={comparisonPhotoHeight} style={{objectFit:'contain'}} src={requestPhoto} alt="Staff request photo"/>:
                <div><Typography.Text type="secondary">No request photo</Typography.Text></div>}</div>
            <div><Typography.Text strong>Product photo</Typography.Text>
              {selected?.imageUrl?<ProductReferencePhoto key={selected.id+':'+selected.imageUrl} source={selected.imageUrl} height={comparisonPhotoHeight}/>:
                <div><Typography.Text type="secondary">{selected?'No product photo':review.productLabel??'Select a product'}</Typography.Text></div>}</div>
          </div>
          {!posted?<Button type="primary" loading={busy} disabled={!choice||choice.id===review.productId||disabled} onClick={()=>void command('link')}>Link product</Button>:null}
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
        <Button disabled={busy} onClick={()=>void load()}>{identifying?'Refresh':'Refresh details'}</Button>
      </Space>
    </Modal>
  </>;
}
