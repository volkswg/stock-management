'use client';

import {useState} from 'react';
import {Image,Typography} from 'antd';
import {productReferenceUrls} from '../product-reference-url';

export function ProductReferencePhoto({source}: {source: string}) {
  const [failed,setFailed]=useState(false);
  const {preview,driveViewer}=productReferenceUrls(source);

  return <>
    {failed?<div><Typography.Text type="secondary" role="status">Reference photo preview unavailable.</Typography.Text></div>:
      <Image width="100%" height={150} style={{objectFit:'contain'}} src={preview}
        alt="Product Master reference photo" onError={()=>setFailed(true)} />}
    {driveViewer?<div><a href={driveViewer} target="_blank" rel="noopener noreferrer">Open in Drive</a></div>:null}
  </>;
}
