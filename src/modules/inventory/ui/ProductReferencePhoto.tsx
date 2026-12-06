'use client';

import {useState} from 'react';
import {Image,Typography} from 'antd';
import {drivePhotoPreview} from '@/shared/lib/drive-photo-preview';

export function ProductReferencePhoto({source,height=150}: {source: string;height?: string | number}) {
  const [failed,setFailed]=useState(false);
  const {preview,driveViewer}=drivePhotoPreview(source);

  return <>
    {failed||!preview?<div><Typography.Text type="secondary" role="status">Reference photo preview unavailable.</Typography.Text></div>:
      <Image width="100%" height={height} style={{objectFit:'contain'}} src={preview}
        alt="Product Master reference photo" onError={()=>setFailed(true)} />}
    {driveViewer?<div><a href={driveViewer} target="_blank" rel="noopener noreferrer">Open in Drive</a></div>:null}
  </>;
}
