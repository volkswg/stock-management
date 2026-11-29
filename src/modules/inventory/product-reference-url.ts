// This is intentionally scoped to Product Master reference previews, not staff photos.
const driveHost='drive.google.com';
const token=/^[A-Za-z0-9_-]{1,200}$/;
const queryIdPaths=new Set(['/open','/uc','/thumbnail']);

export function productReferenceUrls(source: string): { preview: string; driveViewer?: string } {
  let url:URL;
  try { url=new URL(source); } catch { return {preview:source}; }
  if(url.protocol!=='https:'||url.hostname!==driveHost||url.port||url.username||url.password) {
    return {preview:source};
  }

  const filePath=url.pathname.match(/^\/file\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]+)(?:\/view|\/preview)?\/?$/);
  const id=filePath?.[1] ?? (queryIdPaths.has(url.pathname)?url.searchParams.get('id'):null);
  if(!id||!token.test(id))return {preview:source};

  const preview=new URL('https://drive.google.com/thumbnail');
  preview.searchParams.set('id',id);
  preview.searchParams.set('sz','w600');
  const viewer=new URL(`https://drive.google.com/file/d/${id}/view`);
  const key=url.searchParams.get('resourcekey');
  if(key&&token.test(key)) {
    preview.searchParams.set('resourcekey',key);
    viewer.searchParams.set('resourcekey',key);
  }
  return {preview:preview.href,driveViewer:viewer.href};
}
