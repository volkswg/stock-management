import type {Metadata} from 'next';
import {ProductDetailPage} from '@/modules/products/ui/ProductDetailPage';
export const metadata:Metadata={title:'Product details',description:'Product information, received stock and receipt history.'};
export default async function ProductPage({params}:{params:Promise<{id:string}>}){
 const {id}=await params;
 return <ProductDetailPage key={id} productId={id}/>;
}
